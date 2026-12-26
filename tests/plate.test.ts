import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { DRAWN, kindOf } from '../web/src/Food.tsx';
import { plateFor } from '../web/src/Thali.tsx';
import { boot, type App } from './helpers.ts';

const dishes: { name: string; restaurant_id: string; veg_type: string; jain_friendly: boolean; allergens: string[] }[] = JSON.parse(readFileSync('data/dishes.json', 'utf8'));
let app: App;
beforeAll(async () => { app = await boot(); }, 60_000);
afterAll(() => app.stop());
const fit = async (query: string) => { const res = await fetch(`${app.url}/api/fit?${query}`); return { status: res.status, body: (await res.json()) as any }; };

it('has a drawing for every kind of dish on the menu', () => {
  expect([...new Set(dishes.map((d) => kindOf(d.name)))].filter((k) => !DRAWN.includes(k))).toEqual([]);
});

it('counts only what fits, and puts nothing else on the sign-in plate', async () => {
  const all = (await fit('city=Bengaluru&diet=nonveg')).body;
  expect(all.fit).toBe(all.total);
  const jain = (await fit('city=Bengaluru&diet=jain&allergens=peanut,dairy')).body;
  expect(jain.fit).toBeGreaterThan(0);
  expect(jain.fit).toBeLessThan(all.fit);
  const plate = plateFor(jain.kinds).filter(Boolean);
  expect(plate.length).toBeGreaterThan(1);
  expect(new Set(plate).size).toBe(plate.length);
  for (const kind of plate) expect(dishes.some((d) => kindOf(d.name) === kind && d.jain_friendly && !d.allergens.includes('peanut') && !d.allergens.includes('dairy'))).toBe(true);
});

it('refuses a city, diet or allergen it does not know', async () => {
  for (const query of ['city=Paris&diet=veg', 'city=Pune&diet=keto', 'city=Pune&diet=veg&allergens=moonlight', 'diet=veg']) expect((await fit(query)).status).toBe(400);
});
