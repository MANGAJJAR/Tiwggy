import { afterEach, describe, expect, it } from 'vitest';
import { boot, chat, evalToken, failing, mcp, type App } from './helpers.ts';

let app: App | undefined;
afterEach(() => app?.stop());
const orders = async (token: string) => app!.services.orders.list(await app!.services.auth.authenticate(token));
const names = (r: { tools: { tool: string; ok: boolean }[] }) => r.tools.map((t) => [t.tool, t.ok]);

describe('with every model down', () => {
  const down = async (profile: object = {}) => { app = await boot([failing('Quota exceeded. Please retry in 5h1m1s.')]); return evalToken(app, { diet: 'veg', ...profile }); };
  const cartOf = async (token: string) => (await (await mcp(app!, token)).ok('view_cart')).items.map((i: any) => `${i.quantity} ${i.name.replace(/ \(.*/, '')}`);

  it('takes the two messages a real user was stuck on, and places the order', async () => {
    const token = await down({ allergens: ['peanut'] });
    const res = await chat(app!, token, 'Idli or dosa for breakfast');
    expect(names(res)).toEqual([['search_restaurants', true], ['add_to_cart', true], ['preview_order', true]]);
    expect(res.text).toContain('My AI is unavailable');
    expect(res.text).toContain('Shall I place this order?');
    expect(await cartOf(token)).toEqual(['1 Idli Sambar']);
    await chat(app!, token, 'yes');
    expect(await orders(token)).toHaveLength(1);
    await chat(app!, token, 'Idli or dosa add');
    expect(await cartOf(token)).toEqual(['1 Idli Sambar']);
  });

  it('takes several dishes in Hindi from one restaurant, answers in Hindi, and changes the quantity', async () => {
    const token = await down();
    const res = await chat(app!, token, 'मसाला डोसा और दो मेदू वडा ऐड कर दो');
    expect((await cartOf(token)).map((x: string) => x.replace('Mysore ', ''))).toEqual(['1 Masala Dosa', '2 Medu Vada']);
    expect(res.text).toContain('क्या मैं ऑर्डर कर दूँ?');
    await chat(app!, token, 'हाँ कर दो');
    expect(await orders(token)).toHaveLength(1);
    await chat(app!, token, 'one masala dosa');
    await chat(app!, token, 'make it two');
    expect((await cartOf(token))[0]).toMatch(/^2 /);
  });

  it('keeps every rule: diet, allergies, limits and what is not sold', async () => {
    const token = await down({ allergens: ['gluten'] });
    for (const m of ['butter chicken', 'pav bhaji', 'chicken biryani']) await chat(app!, token, m);
    expect(await cartOf(token)).toEqual([]);
    expect((await chat(app!, token, 'a pizza')).text).toContain('Nobody in Bengaluru sells pizza.');
    await chat(app!, token, 'masala dosa under 200');
    const cart = await (await mcp(app!, token)).ok('view_cart');
    expect(cart.limits.max_total).toBe(200);
    expect(cart.total).toBeLessThanOrEqual(200);
  });

  it('shows a menu, and leaves anything unclear to the outage message', async () => {
    const token = await down();
    expect((await chat(app!, token, 'menu')).text).toMatch(/these fit you: .*₹\d+/);
    await chat(app!, token, 'one masala dosa');
    for (const m of ['no, idli instead', 'remove the dosa', 'does the dosa have nuts?', 'something nice']) {
      expect((await chat(app!, token, m)).events.at(-1)).toMatchObject({ type: 'error' });
    }
    expect((await cartOf(token)).map((x: string) => x.replace('Mysore ', ''))).toEqual(['1 Masala Dosa']);
    expect(await orders(token)).toEqual([]);
  });

  it('never hides a wrong key', async () => {
    app = await boot([failing('API key not valid')]);
    expect((await chat(app, await evalToken(app), 'a dosa')).events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('did not accept this key') });
  });
});
