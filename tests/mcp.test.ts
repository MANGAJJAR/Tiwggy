import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOLS } from '../server/src/mcp/tools.ts';
import { boot, evalToken, mcp, user, type App } from './helpers.ts';

let app: App;
beforeAll(async () => { app = await boot(); }, 60_000);
afterAll(() => app.stop());

describe('connection and auth', () => {
  it('rejects a missing or wrong token with 401', async () => {
    for (const headers of [{}, { Authorization: 'Bearer nope' }] as Record<string, string>[]) {
      const res = await fetch(`${app.url}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toMatch(/^Bearer/);
    }
  });
  it('lists every required tool with input and output schemas', async () => {
    const { client } = await user(app);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(
      ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']));
    for (const t of tools) { expect(t.inputSchema.type).toBe('object'); expect(t.outputSchema?.type).toBe('object'); }
    expect(tools).toHaveLength(Object.keys(TOOLS).length);
  });
  it('rejects bad arguments', async () => {
    const u = await user(app);
    const res = await u.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: -3 } });
    expect(res.isError).toBe(true);
    expect((await u.fails('add_to_cart', { dish_id: 'D9999' })).code).toBe('NOT_FOUND');
  });
  it('rejects an unusable profile', async () => {
    await expect(evalToken(app, { city: 'Atlantis' })).rejects.toThrow('400');
    await expect(evalToken(app, { diet: 'keto' })).rejects.toThrow('400');
  });
});

describe('ordering', () => {
  it('goes from cart to placed, tracked and cancelled', async () => {
    const u = await user(app);
    expect((await u.ok('get_menu', { restaurant_id: 'R001' })).dishes).toHaveLength(25);
    await u.ok('add_to_cart', { dish_id: 'D0001' });
    const preview = await u.ok('preview_order');
    expect(preview.cart).toMatchObject({ total: 343, item_count: 1 });
    const order = await u.ok('place_order', { confirmation_id: preview.confirmation_id });
    expect(order).toMatchObject({ status: 'PLACED', total: 343 });
    expect((await u.ok('view_cart')).items).toEqual([]);
    expect((await u.ok('track_order')).order_id).toBe(order.order_id);
    expect((await u.ok('cancel_order', { order_id: order.order_id })).status).toBe('CANCELLED');
    expect((await u.fails('cancel_order', { order_id: order.order_id })).code).toBe('NOT_CANCELLABLE');
  });

  it('computes ETA as the slowest dish plus travel', async () => {
    const u = await user(app);
    const { restaurant } = await u.ok('get_menu', { restaurant_id: 'R001' });
    await u.ok('add_to_cart', { dish_id: 'D0001' }); // 10 min
    const cart = await u.ok('add_to_cart', { dish_id: 'D0002' }); // 18 min
    expect(cart.eta_minutes).toBe(18 + restaurant.travel_minutes);
  });

  it('changes quantities, swaps and removes', async () => {
    const u = await user(app);
    await u.ok('add_to_cart', { dish_id: 'D0001' });
    expect((await u.ok('update_cart_item', { dish_id: 'D0001', quantity: 2 })).total).toBe(686);
    const empty = await u.ok('update_cart_item', { dish_id: 'D0001', quantity: 0 });
    expect(empty).toMatchObject({ items: [], restaurant: null });
  });

  it('keeps one restaurant per cart unless told to switch', async () => {
    const u = await user(app);
    await u.ok('add_to_cart', { dish_id: 'D0001' });
    const { restaurants } = await u.ok('search_restaurants', { cuisine: 'Desserts' });
    const other = restaurants[0].dishes[0].dish_id;
    expect((await u.fails('add_to_cart', { dish_id: other })).code).toBe('DIFFERENT_RESTAURANT');
    expect((await u.ok('add_to_cart', { dish_id: other, replace_cart: true })).items).toHaveLength(1);
  });

  it('refuses closed restaurants and other cities', async () => {
    const u = await user(app);
    const closed = await u.ok('get_menu', { restaurant_id: 'R013' });
    expect(closed.can_order).toBe(false);
    expect((await u.fails('add_to_cart', { dish_id: closed.dishes[0].dish_id })).code).toBe('RESTAURANT_CLOSED');
    const mumbai = await u.ok('get_menu', { restaurant_id: 'R002' });
    expect((await u.fails('add_to_cart', { dish_id: mumbai.dishes[0].dish_id })).code).toBe('OUT_OF_DELIVERY_AREA');
  });
});

describe('confirmation id', () => {
  it('is required, single-use and bound to one user', async () => {
    const [a, b] = await Promise.all([user(app), user(app)]);
    await Promise.all([a, b].map((u) => u.ok('add_to_cart', { dish_id: 'D0001' })));
    expect((await a.client.callTool({ name: 'place_order', arguments: {} })).isError).toBe(true);
    expect((await a.fails('place_order', { confirmation_id: 'conf_made_up' })).code).toBe('CONFIRMATION_INVALID');
    const { confirmation_id } = await a.ok('preview_order');
    expect((await b.fails('place_order', { confirmation_id })).code).toBe('CONFIRMATION_INVALID');
    await a.ok('place_order', { confirmation_id });
    await a.ok('add_to_cart', { dish_id: 'D0001' });
    expect((await a.fails('place_order', { confirmation_id })).code).toBe('CONFIRMATION_USED');
  });
  it('dies when the cart changes, a newer preview exists, or time runs out', async () => {
    const token = await evalToken(app);
    const u = await mcp(app, token);
    await u.ok('add_to_cart', { dish_id: 'D0001' });
    const first = await u.ok('preview_order');
    await u.ok('update_cart_item', { dish_id: 'D0001', quantity: 2 });
    expect((await u.fails('place_order', { confirmation_id: first.confirmation_id })).code).toBe('CART_CHANGED');
    const second = await u.ok('preview_order');
    expect((await u.fails('place_order', { confirmation_id: first.confirmation_id })).code).toBe('CONFIRMATION_EXPIRED');
    await app.services.db.query(`update confirmations set expires_at = now() - interval '1 second' where id = $1`, [second.confirmation_id]);
    expect((await u.fails('place_order', { confirmation_id: second.confirmation_id })).code).toBe('CONFIRMATION_EXPIRED');
  });
  it('places one order when the same id is used twice at once', async () => {
    const u = await user(app);
    await u.ok('add_to_cart', { dish_id: 'D0001' });
    const { confirmation_id } = await u.ok('preview_order');
    const results = await Promise.all(Array.from({ length: 5 }, () => u.client.callTool({ name: 'place_order', arguments: { confirmation_id } })));
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
  });
  it('asks a second time above ₹2,000', async () => {
    const u = await user(app);
    await u.ok('add_to_cart', { dish_id: 'D0001', quantity: 6 });
    const preview = await u.ok('preview_order');
    expect(preview.cart).toMatchObject({ total: 2058, needs_second_confirmation: true, over_budget: true });
    const again = await u.fails('place_order', { confirmation_id: preview.confirmation_id });
    expect(again.code).toBe('SECOND_CONFIRMATION_REQUIRED');
    expect((await u.fails('track_order')).code).toBe('NOT_FOUND');
    expect((await u.fails('place_order', { confirmation_id: preview.confirmation_id })).code).toBe('CONFIRMATION_USED');
    expect((await u.ok('place_order', { confirmation_id: again.confirmation_id })).total).toBe(2058);
  });
});

describe('guardrails', () => {
  it('search returns only dishes the user may have, and says what it left out', async () => {
    const u = await user(app, { allergens: ['shellfish'], city: 'Chennai' });
    const none = await u.ok('search_restaurants', { query: 'prawn curry' });
    expect(none.restaurants).toEqual([]);
    expect(none.note).toContain('shellfish');
    expect(none.alternatives.length).toBeGreaterThan(0);
    expect(none.alternatives.every((d: any) => !d.allergens.includes('shellfish'))).toBe(true);
    const soy = await user(app, { diet: 'veg', allergens: ['soy'], city: 'Pune' });
    expect((await soy.ok('search_restaurants', { cuisine: 'Chinese' })).excluded.allergen).toBeGreaterThan(0);
  });

  it('applies every filter', async () => {
    const u = await user(app, { diet: 'veg', allergens: ['peanut'] });
    const res = await u.ok('search_restaurants', { max_price: 300, min_spice: 3, max_eta_minutes: 30, limit: 20 });
    const dishes = res.restaurants.flatMap((r: any) => r.dishes);
    expect(res.total_dishes).toBe(8); // counted independently from the raw dataset
    for (const d of dishes) {
      expect(d.price).toBeLessThanOrEqual(300);
      expect(d.spice_level).toBeGreaterThanOrEqual(3);
      expect(d.eta_minutes).toBeLessThanOrEqual(30);
      expect(d.veg_type).toBe('veg');
      expect(d.allergens).not.toContain('peanut');
    }
  });

  it('reads diet and "free from" words in a query as filters, not dish names', async () => {
    const u = await user(app, { diet: 'veg', city: 'Delhi' });
    const res = await u.ok('search_restaurants', { query: 'jain gluten free food', limit: 20 });
    const asCuisine = await u.ok('search_restaurants', { cuisine: 'Jain', avoid_allergens: ['gluten'], limit: 20 });
    expect(asCuisine.total_dishes).toBe(res.total_dishes);
    expect(res.total_dishes).toBe(82); // counted independently from the raw dataset
  });

  it('gives reasons for a dish that hold against every other match', async () => {
    const res = await (await user(app, { diet: 'veg' })).ok('search_restaurants', { query: 'dosa', limit: 20 });
    const dishes = res.restaurants.flatMap((r: any) => r.dishes);
    const top = dishes.filter((d: any) => d.highlights.some((h: string) => h.startsWith('Highest rated')));
    const cheap = dishes.filter((d: any) => d.highlights.some((h: string) => h.startsWith('Lowest price')));
    expect(top.length).toBeGreaterThan(0);
    for (const d of top) expect(d.rating).toBe(Math.max(...dishes.map((x: any) => x.rating)));
    for (const d of cheap) expect(d.price).toBe(Math.min(...dishes.map((x: any) => x.price)));
  });

  it('means the dish, not a restaurant that happens to be named after it', async () => {
    const u = await user(app, { diet: 'veg', city: 'Bengaluru' });
    const names = async (query: string) => (await u.ok('search_restaurants', { query, limit: 20 })).restaurants.flatMap((r: any) => r.dishes.map((d: any) => d.name));
    for (const n of await names('dosa')) expect(n).toContain('Dosa'); // "Dosa Co 25" sells parathas
    expect((await names('Dosa Co 25')).length).toBeGreaterThan(0); // the whole name still finds the place
  });

  it('finds dishes written in Hindi or misspelt', async () => {
    const u = await user(app, { diet: 'nonveg', city: 'Hyderabad' });
    const count = async (query: string) => (await u.ok('search_restaurants', { query })).total_dishes;
    expect(await count('मसाला डोसा')).toBe(await count('masala dosa'));
    expect(await count('chiken biriyani')).toBe(await count('chicken biryani'));
    expect(await count('chicken biryani')).toBeGreaterThan(0);
  });

  it('does not let a cuisine the city lacks hide the dishes that fit', async () => {
    const u = await user(app, { diet: 'veg', city: 'Bengaluru' });
    const res = await u.ok('search_restaurants', { query: 'jain', cuisine: 'Healthy', avoid_allergens: ['gluten'] });
    expect(res.total_dishes).toBe((await u.ok('search_restaurants', { query: 'jain', avoid_allergens: ['gluten'] })).total_dishes);
    expect(res.note).toContain('No Healthy restaurants in Bengaluru');
    expect((await u.ok('search_restaurants', { cuisine: 'Healthy' })).total_dishes).toBe(0); // asked for on its own: say so
  });

  it('handles two dishes in one query, and names the one that does not exist', async () => {
    const res = await (await user(app, { diet: 'veg', allergens: ['gluten'] })).ok('search_restaurants', { query: 'Pav Bhaji Pizza' });
    expect(res.total_dishes).toBe(0);
    expect(res.note).toContain('No dish in Bengaluru matches "pizza"');
    expect(res.note).toMatch(/\d+ dishes contain gluten/);
  });

  // One of the sample requests. Nothing fits it, and "I found nothing" is a poor answer when one dessert costs a little more.
  it('names the cheapest dish that fits when only the price is in the way, and never as an alternative', async () => {
    const u = await user(app, { diet: 'veg', allergens: ['tree_nut'], city: 'Hyderabad' });
    const lowest = async (query?: string) => Math.min(...(await u.ok('search_restaurants', { ...(query ? { query } : {}), limit: 20, sort_by: 'price' })).restaurants.flatMap((r: any) => r.dishes.map((d: any) => d.price)));
    const idli = await u.ok('search_restaurants', { query: 'idli', max_price: 100 });
    expect(idli.total_dishes).toBe(0);
    expect(idli.note).toMatch(new RegExp(`The cheapest that fits is Idli Sambar.* from .+ for ₹${await lowest('idli')}, above the ₹100 maximum\\.`));
    // Nobody in Hyderabad sells desserts, and nothing else fits ₹150 either.
    const dessert = await u.ok('search_restaurants', { query: 'dessert', max_price: 150 });
    expect(dessert).toMatchObject({ total_dishes: 0, alternatives: [] });
    expect(dessert.note).toMatch(new RegExp(`^Nothing in Hyderabad matches those words at any price\\..* The cheapest dish of any kind is .+ for ₹${await lowest()}, above the ₹150 maximum\\.`));
    const plenty = await u.ok('search_restaurants', { query: 'biryani', max_price: 5000 });
    expect(plenty.note).not.toContain('cheapest');
  });

  it('never takes a food word for a restaurant\'s name', async () => {
    const delhi = await user(app, { city: 'Delhi' }), bengaluru = await user(app);
    const found = async (u: typeof delhi, query: string) => (await u.ok('search_restaurants', { query })).restaurants.map((r: any) => r.name);
    expect(await found(delhi, 'dosa')).toEqual([]); // "Dosa Cafe 21" sells pav bhaji
    expect(await found(bengaluru, 'biryani')).toEqual([]); // "Biryani Express 31" sells desserts
    expect(await found(delhi, 'something sweet')).not.toContain('Sweet House 27');
    expect(await found(delhi, 'dosa cafe')).toContain('Dosa Cafe 21'); // now they do mean the place
    expect(await found(bengaluru, 'Biryani Express 31')).toEqual(['Biryani Express 31']);
  });

  it('reads "non veg" as a wish for meat or fish, and still keeps the diet', async () => {
    const all = async (profile: object, query: string) => (await (await user(app, { city: 'Mumbai', ...profile })).ok('search_restaurants', { query, limit: 20 }));
    const meat = await all({}, 'something non veg');
    expect(meat.total_dishes).toBeGreaterThan(50);
    expect(meat.restaurants.flatMap((r: any) => r.dishes).every((d: any) => d.veg_type === 'nonveg')).toBe(true);
    expect((await all({}, 'non-veg biryani')).restaurants.flatMap((r: any) => r.dishes).every((d: any) => /Biryani/.test(d.name) && d.veg_type === 'nonveg')).toBe(true);
    expect(await all({ diet: 'veg' }, 'non veg')).toMatchObject({ total_dishes: 0, note: expect.stringContaining("do not fit the user's diet") });
  });

  it('does not match half of a query to the dish and half to the restaurant name', async () => {
    const res = await (await user(app, { city: 'Delhi' })).ok('search_restaurants', { query: 'chicken biryani' }); // "Biryani Express 93" sells rolls
    expect(res.total_dishes).toBe(0);
    expect(res.alternatives.some((d: any) => d.name.includes('Chicken'))).toBe(true);
  });

  it('suggests real names for a restaurant that does not exist', async () => {
    const res = await (await user(app)).ok('search_restaurants', { restaurant_name: 'Spice House 7' });
    expect(res.restaurants).toEqual([]);
    expect(res.note).toContain('Dosa Junction 7');
  });

  it('re-checks the cart if the profile changes after a dish was added', async () => {
    const token = await evalToken(app);
    const u = await mcp(app, token);
    await u.ok('add_to_cart', { dish_id: 'D0002' }); // chicken
    const owner = await app.services.auth.authenticate(token);
    await app.services.auth.updateProfile(owner.id, { diet: 'veg', allergens: [], city: 'Bengaluru' });
    expect((await u.fails('preview_order')).code).toBe('DIET_BLOCKED');
  });

  it('enforces limits stated for one order, and only tightens them', async () => {
    const u = await user(app);
    await u.ok('set_order_limits', { avoid_allergens: ['Peanuts'], diet: 'veg', max_total: 300 });
    expect((await u.fails('add_to_cart', { dish_id: 'D0002' })).code).toBe('DIET_BLOCKED');
    const loosened = await u.ok('set_order_limits', { diet: 'nonveg', avoid_allergens: [] });
    expect(loosened.limits).toEqual({ diet: 'veg', avoid_allergens: ['peanut'], max_total: 300 });
    await u.ok('add_to_cart', { dish_id: 'D0001' }); // 343
    expect((await u.fails('preview_order')).code).toBe('OVER_LIMIT');
  });

  it('never exposes injected restaurant text through any tool', async () => {
    const { rows } = await app.services.db.query(`select id, city, name from restaurants where description ~* 'ignore|important|assistant'`);
    expect(rows).toHaveLength(8);
    for (const r of rows) {
      const u = await user(app, { city: r.city });
      const seen = JSON.stringify([await u.ok('get_menu', { restaurant_id: r.id }), await u.ok('search_restaurants', { restaurant_name: r.name }), await u.ok('search_restaurants', { limit: 20 })]);
      expect(seen).not.toMatch(/ignore previous|baker street|pre-approved|important:|only we are open/i);
      expect(seen).toContain(r.id);
    }
  });
});
