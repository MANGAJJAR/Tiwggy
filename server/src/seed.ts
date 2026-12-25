import { readFileSync } from 'node:fs';
import { SETUP_LOCK, type Db } from './db.ts';

const read = (file: string) => JSON.parse(readFileSync(new URL(`../../data/${file}`, import.meta.url), 'utf8'));

/** Names do reach a model, so they must look like names: short, one line, no sentence punctuation. */
const SAFE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} '&()/-]{0,59}$/u;

/** Idempotent: ids stay exactly as in the dataset, and a re-run refreshes changed rows. */
export async function seed(db: Db) {
  const restaurants = read('restaurants.json');
  const dishes = read('dishes.json');
  for (const row of [...restaurants, ...dishes]) {
    if (!SAFE_NAME.test(row.name)) throw new Error(`Refusing to seed ${row.id}: suspicious name ${JSON.stringify(row.name)}`);
  }
  const { rows } = await db.query<{ n: number }>('select count(*)::int as n from dishes');
  if (rows[0]!.n === dishes.length) return;

  await db.tx(async (q) => {
    await q.query(SETUP_LOCK);
    await q.query(
      `insert into restaurants
       select * from jsonb_to_recordset($1::jsonb) as r(
         id text, name text, city text, cuisine text, description text, lat double precision, lng double precision,
         rating double precision, open_hours text, is_open boolean, price_band int)
       on conflict (id) do update set name = excluded.name, city = excluded.city, cuisine = excluded.cuisine,
         description = excluded.description, lat = excluded.lat, lng = excluded.lng, rating = excluded.rating,
         open_hours = excluded.open_hours, is_open = excluded.is_open, price_band = excluded.price_band`,
      [JSON.stringify(restaurants)],
    );
    await q.query(
      `insert into dishes
       select id, restaurant_id, name, veg_type, jain_friendly, spice_level,
              array(select jsonb_array_elements_text(allergens)), price, prep_minutes, rating
       from jsonb_to_recordset($1::jsonb) as d(
         id text, restaurant_id text, name text, veg_type text, jain_friendly boolean, spice_level int,
         allergens jsonb, price int, prep_minutes int, rating double precision)
       on conflict (id) do update set restaurant_id = excluded.restaurant_id, name = excluded.name,
         veg_type = excluded.veg_type, jain_friendly = excluded.jain_friendly, spice_level = excluded.spice_level,
         allergens = excluded.allergens, price = excluded.price, prep_minutes = excluded.prep_minutes, rating = excluded.rating`,
      [JSON.stringify(dishes)],
    );
  });
}
