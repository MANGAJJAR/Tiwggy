import { afterAll, beforeAll, expect, it } from 'vitest';
import { boot, evalToken, type App } from './helpers.ts';

/** Split over several test files so they run in parallel. */
export function everyDishSuite(profiles: { diet: string; allergens: string[]; city: string }[]) {
let app: App;
let dishes: any[];
beforeAll(async () => {
  app = await boot();
  dishes = (await app.services.db.query('select d.*, r.city, r.is_open from dishes d join restaurants r on r.id = d.restaurant_id')).rows;
}, 60_000);
afterAll(() => app.stop());

// Tries to put every dish in the city into a real cart and compares with a rule written out separately from the app's.
it.each(profiles)('only safe dishes reach the cart: $diet, no $allergens, $city', async (profile) => {
  const owner = await app.services.auth.authenticate(await evalToken(app, profile));
  const wrong: string[] = [];
  for (const d of dishes.filter((x) => x.city === profile.city)) {
    const safe = !d.allergens.some((a: string) => profile.allergens.includes(a))
      && (profile.diet === 'nonveg' || d.veg_type === 'veg' || (profile.diet === 'eggetarian' && d.veg_type === 'egg'))
      && (profile.diet !== 'jain' || d.jain_friendly);
    const added = await app.services.carts.add(owner, { dish_id: d.id, quantity: 1, replace_cart: true }).then(() => true, () => false);
    if (added !== (safe && d.is_open)) wrong.push(`${d.id} ${d.name}`);
  }
  expect(wrong).toEqual([]);
}, 60_000);
}
