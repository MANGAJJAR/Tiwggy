import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { violations } from '../server/src/domain/food.ts';
import { cityWeather } from '../server/src/services/weather.ts';
import { boot, chat, evalToken, failing, mcp, type App } from './helpers.ts';

let app: App;
beforeAll(async () => { app = await boot([failing('Quota exceeded. Please retry in 5h1m1s.')]); }, 60_000);
afterAll(() => app.stop());
afterEach(() => { process.env.TWIGGY_WEATHER = 'off'; vi.unstubAllGlobals(); });
const at = (ist: string) => new Date(`2026-12-25T${ist}:00+05:30`);
const user = async (profile: object = {}) => app.services.auth.authenticate(await evalToken(app, { diet: 'veg', budget: null, ...profile }));
const base = (s: string) => s.replace(/ \(.*/, '');

describe('suggestions', () => {
  it.each([
    ['raining,24', '18:00', 'Raining evening in Mumbai, 24°', /Pav Bhaji|Vada Pav|Manchurian|Chilli Paneer|Medu Vada|Masala Dosa|Pani Puri/],
    ['clear,38', '14:00', 'Clear afternoon in Mumbai, 38°', /Lemon Rice|Custard|Sprouts|Salad|Idli|Bhel|Dabeli/],
    ['clear,15', '22:00', 'Clear night in Mumbai, 15°', /Dal Makhani|Paratha|Paneer|Biryani|Khichdi|Dosa/],
  ])('fits %s at %s', async (weather, time, headline, dish) => {
    process.env.TWIGGY_WEATHER = weather;
    const s = await app.services.suggest(await user({ city: 'Mumbai' }), at(time));
    expect(s.headline).toBe(headline);
    expect(s.ideas[0]).toMatchObject({ kind: 'weather' });
    expect(s.ideas[0]!.name).toMatch(dish);
    expect(new Set(s.ideas.map((i) => base(i.name))).size).toBe(s.ideas.length);
  });

  it('follows the clock', async () => {
    const u = await user();
    const names = async (time: string) => (await app.services.suggest(u, at(time))).ideas.find((i) => i.kind === 'meal')!.name;
    expect(await names('08:00')).toMatch(/Idli|Dosa|Vada|Upma|Paratha|Sprouts/);
    expect(await names('17:00')).toMatch(/Bhel|Pani|Dabeli|Vada|Pav|Sprouts/);
  });

  it('only ever suggests what the user may have and can afford, in every city', async () => {
    const dishes = new Map((await app.services.db.query<any>('select d.*, r.is_open, r.city from dishes d join restaurants r on r.id = d.restaurant_id')).rows.map((d) => [d.id, d]));
    for (const city of ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']) {
      for (const profile of [{ diet: 'jain', allergens: ['dairy'], budget: 300 }, { diet: 'veg', allergens: ['gluten', 'peanut'], budget: 250 }, { diet: 'nonveg', allergens: ['shellfish'], budget: 400 }]) {
        for (const weather of ['raining,25', 'clear,38', 'clear,14']) {
          process.env.TWIGGY_WEATHER = weather;
          const { ideas } = await app.services.suggest(await user({ city, ...profile }), at('13:00'));
          expect(ideas.length).toBeGreaterThanOrEqual(3);
          for (const i of ideas) {
            const d = dishes.get(i.dish_id)!;
            expect(violations(d, profile as any)).toEqual([]);
            expect([d.city, d.is_open, d.price <= profile.budget]).toEqual([city, true, true]);
          }
        }
      }
    }
  });

  it('remembers the usual', async () => {
    const token = await evalToken(app, { diet: 'veg' });
    const u = await mcp(app, token);
    for (let i = 0; i < 2; i++) {
      await u.ok('add_to_cart', { dish_id: 'D0001' });
      await u.ok('place_order', { confirmation_id: (await u.ok('preview_order')).confirmation_id });
    }
    expect((await u.ok('get_suggestions')).ideas).toContainEqual(expect.objectContaining({ kind: 'usual', dish_id: 'D0001', reason: 'You ordered it 2 times' }));
  });

  it('works without the weather service, and asks it only about the city', async () => {
    delete process.env.TWIGGY_WEATHER;
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => { asked.push(String(url)); throw new Error('offline'); });
    expect(await cityWeather('Chennai')).toBeNull();
    expect(await cityWeather('Chennai')).toBeNull();
    expect(asked).toEqual([expect.stringContaining('latitude=13.0827&longitude=80.2707')]); // once: a failure is remembered for a minute
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ current: { temperature_2m: 26.4, apparent_temperature: 30, weather_code: 63 } })));
    expect(await cityWeather('Pune')).toEqual({ sky: 'rain', temperature: 26, words: 'raining' });
  });

  it('answers "what should I eat" even with every model down', async () => {
    const token = await evalToken(app, { diet: 'veg' });
    const res = await chat(app, token, 'suggest something for this weather');
    expect(res.tools).toMatchObject([{ tool: 'get_suggestions', ok: true }]);
    expect(res.text).toMatch(/from .+, ₹\d+/);
    expect((await chat(app, token, 'mausam ke hisaab se kuch batao')).tools).toMatchObject([{ tool: 'get_suggestions' }]);
  });
});
