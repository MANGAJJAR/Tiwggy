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
  // Things a model likes to offer although no restaurant here has them.
  'laddu', 'ladoo', 'laddoo', 'barfi', 'burfi', 'halwa', 'kheer', 'payasam', 'rabri', 'falooda', 'cheesecake', 'cookie', 'muffin', 'smoothie', 'buttermilk', 'chaas', 'coke', 'pepsi', 'soda',
  'palak', 'kofta', 'bhindi', 'gobi', 'korma', 'vindaloo', 'nihari', 'haleem', 'raita', 'papad', 'poha', 'pongal', 'appam', 'dhokla', 'thepla', 'pakora', 'pakoda', 'kulcha', 'tandoori', 'spring roll', 'omelette',
  'paneer', 'dal', 'naan', 'paratha', 'kebab', 'tikka', 'thali', 'khichdi', 'chole bhature', 'rajma', 'butter chicken', 'chicken', 'mutton', 'fish', 'prawn', 'crab',
].map((name) => ({ name, tokens: searchTokens(name) }));

/** Which foods in the message are on no menu in this city. Checked on the menus, so Genie never has to guess about them. */
export function foodFacts(db: Db) {
  let menus: Promise<Map<string, Set<string>[]>> | undefined; // menus do not change while the server runs
  let known: Promise<{ places: string[]; cuisines: string[] }> | undefined;
  /** A failed read is not kept: one lost connection must not break every later chat. */
  const load = () => (menus ??= read().catch((err) => { menus = undefined; throw err; }));
  const read = async () => {
    const { rows } = await db.query<{ city: string; name: string; cuisine: string }>('select distinct r.city, d.name, r.cuisine from dishes d join restaurants r on r.id = d.restaurant_id');
    const byCity = new Map<string, Set<string>[]>();
    for (const r of rows) byCity.set(r.city, [...(byCity.get(r.city) ?? []), new Set(searchTokens(`${r.name.replace(/ \(.*/, '')} ${r.cuisine}`))]);
    return byCity;
  };
  /** Every word that appears in a dish or cuisine name in this city. */
  const words = async (city: string) => new Set(((await load()).get(city) ?? []).flatMap((d) => [...d]));
  /** Restaurants in lower case and without the number at the end, which people and models leave out, and all cuisines. */
  const names = () => (known ??= db.query<{ name: string; cuisine: string }>('select name, cuisine from restaurants').then(({ rows }) => ({
    places: [...new Set(rows.map((r) => r.name.toLowerCase().replace(/\s+\d+$/, '')))], cuisines: [...new Set(rows.map((r) => r.cuisine))],
  })).catch((err) => { known = undefined; throw err; }));
  const notSold = async (message: string, city: string): Promise<string[]> => {
    // "Chaat Hub 1" is a restaurant, not a wish for chaat.
    const text = (await names()).places.reduce((t, place) => t.replaceAll(place, ' '), message.toLowerCase());
    const said = new Set(searchTokens(text));
    const asked = FOODS.filter((f) => f.tokens.every((t) => said.has(t)));
    if (!asked.length) return [];
    const dishes = (await load()).get(city) ?? [];
    return asked.filter((f) => !dishes.some((d) => f.tokens.every((t) => d.has(t)))).map((f) => f.name);
  };
  return { notSold, words, names };
}
export type FoodFacts = ReturnType<typeof foodFacts>;
