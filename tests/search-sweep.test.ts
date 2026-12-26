import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { searchTokens } from '../server/src/services/catalog.ts';
import { boot, user, type App } from './helpers.ts';

const read = (f: string) => JSON.parse(readFileSync(`data/${f}`, 'utf8')) as any[];
const dishes = read('dishes.json');
const restaurants = new Map(read('restaurants.json').map((r) => [r.id, r]));
const WORDS = ['chicken', 'mutton', 'fish', 'prawn', 'crab', 'egg', 'paneer', 'rice', 'noodles', 'dosa', 'idli', 'biryani', 'chaat', 'thali', 'salad', 'brownie', 'gulab jamun', 'sweets', 'mithai', 'roti', 'paratha',
  'dal', 'pav bhaji', 'vada', 'seafood', 'fried rice', 'kebab', 'soup', 'healthy food', 'street food', 'grill', 'spice', 'masala'];

let app: App;
beforeAll(async () => { app = await boot(); }, 60_000);
afterAll(() => app.stop());

// "Dosa Cafe 21" sells pav bhaji. Searching "dosa" in Delhi used to find it, and no single test had asked.
it('finds exactly the dishes the raw data has, for every cuisine and everyday word in every city', async () => {
  const wrong: string[] = [];
  const cuisines = [...new Set([...restaurants.values()].map((r) => r.cuisine as string))];
  for (const city of new Set([...restaurants.values()].map((r) => r.city as string))) {
    const u = await user(app, { diet: 'nonveg', allergens: [], city });
    for (const query of [...cuisines, ...WORDS]) {
      const found = (await u.ok('search_restaurants', { query })).total_dishes;
      const real = dishes.filter((d) => {
        const r = restaurants.get(d.restaurant_id);
        const words = new Set(searchTokens(`${d.name} ${r.cuisine}`));
        return r.city === city && r.is_open && searchTokens(query).every((t) => words.has(t));
      }).length;
      if (found !== real) wrong.push(`"${query}" in ${city}: found ${found}, there are ${real}`);
    }
  }
  expect(wrong).toEqual([]);
}, 60_000);
