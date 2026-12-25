import type { Db } from '../db.ts';
import { searchTokens } from '../services/catalog.ts';

/**
 * Foods people often ask for. A word counts as "not sold" only after checking the real menus,
 * so this list decides what to look up, never what the answer is.
 */
const FOODS = [
  'pizza', 'burger', 'pasta', 'sandwich', 'sushi', 'ramen', 'taco', 'burrito', 'shawarma', 'falafel', 'hummus', 'steak', 'fries', 'nugget', 'donut', 'waffle', 'pancake',
  'cake', 'brownie', 'pastry', 'ice cream', 'kulfi', 'milkshake', 'lassi', 'coffee', 'tea', 'chai', 'juice', 'soup', 'salad', 'maggi', 'samosa', 'kachori', 'jalebi', 'rasgulla', 'gulab jamun',
  'biryani', 'pulao', 'dosa', 'idli', 'vada', 'upma', 'uttapam', 'pav bhaji', 'vada pav', 'pani puri', 'bhel puri', 'dabeli', 'chaat', 'momo', 'noodle', 'fried rice', 'manchurian',
  'paneer', 'dal', 'naan', 'paratha', 'kebab', 'tikka', 'thali', 'khichdi', 'chole bhature', 'rajma', 'butter chicken', 'chicken', 'mutton', 'fish', 'prawn', 'crab',
].map((name) => ({ name, tokens: searchTokens(name) }));

/** Which foods in the message are on no menu in this city. Checked on the menus, so Genie never has to guess about them. */
export function foodFacts(db: Db) {
  let menus: Promise<Map<string, Set<string>[]>> | undefined; // menus do not change while the server runs
  const load = async () => {
    const { rows } = await db.query<{ city: string; name: string; cuisine: string }>('select distinct r.city, d.name, r.cuisine from dishes d join restaurants r on r.id = d.restaurant_id');
    const byCity = new Map<string, Set<string>[]>();
    for (const r of rows) byCity.set(r.city, [...(byCity.get(r.city) ?? []), new Set(searchTokens(`${r.name.replace(/ \(.*/, '')} ${r.cuisine}`))]);
    return byCity;
  };
  /** Every word that appears in a dish or cuisine name in this city. */
  const words = async (city: string) => new Set(((await (menus ??= load())).get(city) ?? []).flatMap((d) => [...d]));
  const notSold = async (message: string, city: string): Promise<string[]> => {
    const said = new Set(searchTokens(message));
    const asked = FOODS.filter((f) => f.tokens.every((t) => said.has(t)));
    if (!asked.length) return [];
    const dishes = (await (menus ??= load())).get(city) ?? [];
    return asked.filter((f) => !dishes.some((d) => f.tokens.every((t) => d.has(t)))).map((f) => f.name);
  };
  return { notSold, words };
}
