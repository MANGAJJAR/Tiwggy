import { afterEach, describe, expect, it } from 'vitest';
import { violations } from '../server/src/domain/food.ts';
import { boot, chat, evalToken, failing, mcp, scriptedModel, type App } from './helpers.ts';

let app: App | undefined;
afterEach(() => app?.stop());
const cart = async (token: string) => (await mcp(app!, token)).ok('view_cart');
const optionsOf = (r: { events: any[] }) => r.events.find((e) => e.type === 'options')?.options as any[] | undefined;
const post = (path: string, body: unknown, token: string) => fetch(app!.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

describe('choosing for yourself', () => {
  it('shows options and adds nothing, even when the model tries to', async () => {
    const { model, prompts } = scriptedModel([
      { calls: [['search_restaurants', { query: 'dosa' }]] },
      { calls: [['add_to_cart', { dish_id: 'D0001' }], ['preview_order', {}]] },
      { text: 'Here are some dosas. Add what you like.' },
    ]);
    app = await boot([model]);
    const token = await evalToken(app, { diet: 'veg' });
    const res = await chat(app, token, 'show me dosa options');
    expect(res.tools.map((t) => [t.tool, t.ok])).toEqual([['search_restaurants', true], ['add_to_cart', false], ['preview_order', false]]);
    expect(prompts[0]).toContain('The user wants to look and choose');
    expect((await cart(token)).items).toEqual([]);
    const groups = optionsOf(res)!;
    expect(groups.length).toBeGreaterThan(1);
    for (const g of groups) for (const d of g.dishes) expect([g.by, g.title]).toEqual(['restaurant', d.restaurant]);
    expect((await app.genie.history((await app.services.auth.authenticate(token)).id)).at(-1)!.options).toEqual(groups); // still there after a reload
  });

  it('still picks one when the user simply orders, and offers the rest', async () => {
    const { model, prompts } = scriptedModel([
      { calls: [['search_restaurants', { query: 'dosa' }]] }, { calls: [['add_to_cart', { dish_id: 'D0001' }], ['preview_order', {}]] }, { text: 'Shall I place this order?' },
    ]);
    app = await boot([model]);
    const token = await evalToken(app, { diet: 'veg' });
    const res = await chat(app, token, 'one masala dosa');
    expect(prompts[0]).not.toContain('look and choose');
    expect((await cart(token)).item_count).toBe(1);
    const groups = optionsOf(res)!;
    expect(groups.flatMap((g) => g.dishes.map((d: any) => d.dish_id))).not.toContain('D0001'); // it is already in the cart
    expect(groups[0].title).toBe('Chaat Hub 1'); // same restaurant first, so another dish can join the order
  });
});

describe('the whole list', () => {
  it.each(['what kind of dish you have', 'aapke paas kya kya hai', 'आपके पास क्या है'])('answers "%s" from the menus, without a model', async (question) => {
    app = await boot([failing('Quota exceeded. Please retry in 5h1m1s.')]);
    const profile = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' };
    const token = await evalToken(app, profile);
    const res = await chat(app, token, question);
    const dishes = optionsOf(res)!.flatMap((g) => g.dishes);

    // Counted again from the raw tables: every kind this user may have, no more and no less.
    const rows = (await app.services.db.query<any>(`select d.*, r.cuisine from dishes d join restaurants r on r.id = d.restaurant_id where r.city = 'Bengaluru' and r.is_open`)).rows;
    const kind = (n: string) => n.replace(/ \(.*/, '');
    const want = [...new Set(rows.filter((d) => !violations(d, profile as any).length).map((d) => kind(d.name)))].sort();
    expect(dishes.map((d) => kind(d.name)).sort()).toEqual(want);
    expect(res.text).toContain(String(want.length));
    for (const d of dishes) expect(d.price).toBe(rows.find((r) => r.id === d.dish_id).price);
    expect(res.events.at(-1)).toMatchObject({ type: 'done', stats: { modelCalls: 0 } });
    expect((await cart(token)).items).toEqual([]);
  });

  it('shows what else the restaurant in the cart has, without a model', async () => {
    app = await boot([failing('Quota exceeded. Please retry in 5h1m1s.')]);
    const token = await evalToken(app, { diet: 'veg' });
    await (await mcp(app, token)).ok('add_to_cart', { dish_id: 'D0001' });
    for (const m of ['Show me more from here', 'menu']) {
      const groups = optionsOf(await chat(app, token, m))!;
      expect(groups.map((g) => g.title)).toEqual(['Chaat Hub 1']);
      expect(groups[0].dishes.length).toBeGreaterThan(5);
      expect(groups[0].dishes.map((d: any) => d.dish_id)).not.toContain('D0001');
    }
  });

  it('keeps to a cuisine when one is named', async () => {
    app = await boot([]);
    const u = await mcp(app, await evalToken(app, { diet: 'veg', city: 'Bengaluru' }));
    const res = await u.ok('list_dishes', { query: 'south indian' });
    expect(new Set(res.dishes.map((d: any) => d.cuisine))).toEqual(new Set(['South Indian']));
  });
});

it('orders straight from the cart: preview, confirm, and twice above ₹2,000', async () => {
  app = await boot([]);
  const token = await evalToken(app, { diet: 'veg', budget: 5000 });
  const add = (dish_id: string, quantity: number, replace_cart = false) => post('/api/cart/items', { dish_id, quantity, replace_cart }, token);
  await add('D0001', 6);
  const other = (await app.services.db.query<any>(`select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.city = 'Bengaluru' and r.is_open and r.id <> 'R001' and d.veg_type = 'veg' limit 1`)).rows[0].id;
  const clash: any = await (await add(other, 1)).json();
  expect(clash.error.code).toBe('DIFFERENT_RESTAURANT');
  expect((await cart(token)).item_count).toBe(6); // the cart is untouched until the user decides

  const preview: any = await (await post('/api/orders/preview', {}, token)).json();
  const first: any = await (await post('/api/orders', { confirmation_id: preview.confirmation_id }, token)).json();
  expect(first.error.code).toBe('SECOND_CONFIRMATION_REQUIRED');
  const placed: any = await (await post('/api/orders', { confirmation_id: first.error.confirmation_id }, token)).json();
  expect(placed).toMatchObject({ status: 'PLACED', total: 2058 });
  expect((await add(other, 1, true)).status).toBe(200);
});
