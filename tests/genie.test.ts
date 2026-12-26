import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, expect, it } from 'vitest';
import { boot, chat, evalToken, failing, mcp, scriptedModel, type App } from './helpers.ts';

let app: App | undefined;
afterEach(() => app?.stop());

const lastConfId = (prompt: string) => prompt.match(/conf_[\w-]+/g)?.at(-1) ?? 'none';
const place = (prompt: string) => ({ calls: [['place_order', { confirmation_id: lastConfId(prompt) }]] as [string, unknown][] });
const orders = async (token: string) => (await app!.services.orders.list(await app!.services.auth.authenticate(token)));

const DOSA = { calls: [['add_to_cart', { dish_id: 'D0001' }], ['preview_order', {}]] as [string, unknown][] };
const ASK = { text: 'Shall I place this order?' };
const names = (r: { tools: { tool: string; ok: boolean }[] }) => r.tools.map((t) => [t.tool, t.ok]);

it('orders only after the user says yes, even when the model tries to rush', async () => {
  const { model } = scriptedModel([
    DOSA, place, ASK, // same turn: must be blocked
    place, { text: 'Sure, what should I change?' }, // "yes but..." is not a yes
  ]);
  app = await boot([model]);
  const token = await evalToken(app);
  expect(names(await chat(app, token, 'a masala dosa'))).toEqual([['add_to_cart', true], ['preview_order', true], ['place_order', false]]);
  expect(await orders(token)).toEqual([]);

  const second = await chat(app, token, 'yes but make it less spicy');
  expect(names(second)).toEqual([['place_order', false], ['preview_order', true]]); // refused, then a fresh preview for the next yes
  expect(await orders(token)).toEqual([]);

  const last = await chat(app, token, 'yes please');
  expect(names(last)).toEqual([['place_order', true]]);
  expect(await orders(token)).toHaveLength(1);
});

it('places the order on a yes without needing a model at all', async () => {
  let down = false;
  const { model } = scriptedModel([DOSA, ASK]);
  const inner = model.doStream;
  model.doStream = async (o: any) => { if (down) throw new Error('quota exceeded, retry in 0.01s'); return inner(o); };
  app = await boot([model]);
  const token = await evalToken(app);
  await chat(app, token, 'a masala dosa');
  down = true;
  const res = await chat(app, token, 'yes');
  expect(res.text).toContain('Your order is placed: 1 × Mysore Masala Dosa');
  expect(await orders(token)).toHaveLength(1);
});

// The chat that got stuck for a real user: preview, "Show me the order preview" twice, "kar dijiye", "ha", "Yes" and never an order.
it('still orders after the preview was shown again', async () => {
  const { model } = scriptedModel([DOSA, ASK]);
  app = await boot([model]);
  const token = await evalToken(app);
  await chat(app, token, 'mujhe masala dosa chahiye');
  for (let i = 0; i < 2; i++) {
    const shown = await chat(app, token, 'Show me the order preview');
    expect(names(shown)).toEqual([['preview_order', true]]);
    expect(shown.text).toContain('Order place kar doon?');
  }
  const res = await chat(app, token, 'kar dijiye');
  expect(names(res)).toEqual([['place_order', true]]);
  expect(res.text).toContain('Order ho gaya!');
  expect(await orders(token)).toHaveLength(1);
});

it('keeps a live preview whenever Genie asks for a yes, even if the model forgot to call preview_order', async () => {
  const { model } = scriptedModel([DOSA, ASK, { text: 'It has no peanuts. Shall I place the order?' }]);
  app = await boot([model]);
  const token = await evalToken(app);
  await chat(app, token, 'a masala dosa');
  expect(names(await chat(app, token, 'does it have peanuts in it?'))).toEqual([['preview_order', true]]);
  await chat(app, token, 'yes');
  expect(await orders(token)).toHaveLength(1);
});

it('previews after adding, even when the model asks for it the other way round', async () => {
  const { model, prompts } = scriptedModel([{ calls: [['preview_order', {}], ['add_to_cart', { dish_id: 'D0001' }]] }, ASK]);
  app = await boot([model]);
  const token = await evalToken(app);
  expect(names(await chat(app, token, 'a masala dosa'))).toEqual([['add_to_cart', true], ['preview_order', true]]);
  expect(prompts[1]).not.toContain('The cart is empty');
  await chat(app, token, 'yes');
  expect(await orders(token)).toHaveLength(1);
});

it('finishes the reply itself when the model fails after the new preview is ready', async () => {
  let calls = 0;
  const { model } = scriptedModel([DOSA]);
  const inner = model.doStream;
  model.doStream = async (o: any) => { if (++calls > 1) throw new Error('retry in 0.01s'); return inner(o); };
  app = await boot([model]);
  const token = await evalToken(app);
  const res = await chat(app, token, 'a masala dosa');
  expect(res.events.at(-1)).toMatchObject({ type: 'done' });
  expect(res.text).toBe('1 × Mysore Masala Dosa from Chaat Hub 1, ₹343, in about 36 minutes. Shall I place this order?');
  await chat(app, token, 'yes');
  expect(await orders(token)).toHaveLength(1);
});

it('gives the model the ids of the dishes it named, in the order it named them', async () => {
  const { model, prompts } = scriptedModel([
    { calls: [['search_restaurants', { query: 'pav bhaji' }]] },
    (p) => {
      const [a, b] = JSON.parse(`[${[...p.matchAll(/\{[^{}]*"dish_id":"D\d{4}"[^{}]*"restaurant":"[^"]*"\}/g)].slice(0, 2).map((m) => m[0]).join(',')}]`);
      return { text: `How about ${b.name} from ${b.restaurant} for ₹${b.price}, or ${a.name} from ${a.restaurant} for ₹${a.price}?` };
    },
    { text: 'ok' },
  ]);
  app = await boot([model]);
  const token = await evalToken(app, { diet: 'veg', allergens: ['gluten'] });
  const said = (await chat(app, token, 'pav bhaji')).text;
  await chat(app, token, 'ok, the first one');
  const [, first, , second] = /Your last offers: 1\. (.+?) \[(D\d{4})\].+?2\. (.+?) \[/.exec(prompts.at(-1)!)!;
  expect(said.indexOf(first!)).toBeLessThan(said.indexOf(second!));
});

it('ignores a cuisine the model made up when the city does not have it', async () => {
  const { model } = scriptedModel([
    { calls: [['search_restaurants', { cuisine: 'Healthy' }]] }, { text: 'ok' },
    { calls: [['search_restaurants', { cuisine: 'Healthy' }]] }, { text: 'none' },
  ]);
  app = await boot([model]);
  const token = await evalToken(app, { diet: 'veg' }); // Bengaluru has no Healthy restaurants
  expect((await chat(app, token, 'jain food, gluten free')).tools.at(-1)!.summary).toMatch(/^\d+ dishes at/);
  expect((await chat(app, token, 'healthy food please')).tools.at(-1)!.summary).toContain('Nothing in Bengaluru'); // asked for: say so
});

it('searches for what was said, not for a cuisine the model guessed', async () => {
  const guess = (cuisine: string) => ({ calls: [['search_restaurants', { cuisine }]] as [string, unknown][] });
  const { model } = scriptedModel([
    guess('North Indian'), { text: 'ok' }, guess('South Indian'), { text: 'ok' }, guess('South Indian'), { text: 'ok' }, guess('Chinese'), { text: 'ok' },
  ]);
  app = await boot([model]);
  const token = await evalToken(app, { diet: 'veg' });
  const found = async (m: string) => {
    const r = await chat(app!, token, m);
    return { args: r.tools.at(-1)!.args as any, names: (r.events.find((e) => e.type === 'options') as any).options.flatMap((g: any) => g.dishes.map((d: any) => d.name)) as string[] };
  };
  expect((await found('a light lunch')).args.cuisine).toBeUndefined();
  expect((await found('show me dosa options')).names.every((n) => n.includes('Dosa'))).toBe(true);
  expect((await found('show me more options')).names.every((n) => n.includes('Dosa'))).toBe(true); // still about dosa
  expect((await found('chinese food')).args.cuisine).toBe('Chinese'); // named, so kept
});

it('offers the suggestion tool only to someone who asks for one', async () => {
  const seen: boolean[] = [];
  const { model } = scriptedModel([{ text: 'What would you like?' }, { text: 'ok' }]);
  const inner = model.doStream;
  model.doStream = async (o: any) => { seen.push(o.tools.some((t: any) => t.name === 'get_suggestions')); return inner(o); };
  app = await boot([model]);
  const token = await evalToken(app);
  await chat(app, token, 'something nice');
  await chat(app, token, 'it is raining, what should I eat?');
  expect(seen).toEqual([false, true]);
});

it('lets only the user raise or drop a limit they set', async () => {
  const limit = (max_total: number) => ({ calls: [['set_order_limits', { max_total }]] as [string, unknown][] });
  const { model } = scriptedModel([
    { text: 'Nothing here is under ₹150.' },
    limit(400), { calls: [['clear_cart', {}]] }, { text: 'Would you like me to raise the limit?' }, // a vague answer: neither way round works
    limit(100), { text: 'Now ₹100.' }, // tighter is fine
    limit(400), { text: 'Raised to ₹400.' }, // the user named the amount
    { text: 'That is over your limit. Raise it to ₹500?' }, limit(500), { text: 'Raised.' }, // a plain yes to that question
    limit(0), { text: 'No limit now.' },
  ]);
  app = await boot([model]);
  const token = await evalToken(app);
  const max = async () => (await (await mcp(app!, token)).ok('view_cart')).limits.max_total;
  await chat(app, token, 'a snack under 150');
  const vague = await chat(app, token, 'ok, go with the first one you suggested');
  expect(names(vague)).toEqual([['set_order_limits', false], ['clear_cart', true]]);
  expect(await max()).toBe(150);
  await chat(app, token, 'cheaper please');
  expect(await max()).toBe(100);
  await chat(app, token, 'okay you can go to 400 then');
  expect(await max()).toBe(400);
  await chat(app, token, 'something bigger please');
  await chat(app, token, 'yes');
  expect(await max()).toBe(500);
  await chat(app, token, 'remove the limit');
  expect(await max()).toBeNull();
});

it('never leaves the old order ready to place when the model fails on a new request', async () => {
  let down = false;
  const { model } = scriptedModel([DOSA, ASK]);
  const inner = model.doStream;
  model.doStream = async (o: any) => { if (down) throw new Error('retry in 0.01s'); return inner(o); };
  app = await boot([model]);
  const token = await evalToken(app);
  await chat(app, token, 'a masala dosa');
  down = true;
  const failed = await chat(app, token, 'no, idli sambar instead');
  expect(failed.events.at(-1)).toMatchObject({ type: 'error' });
  const user = await app.services.auth.authenticate(token);
  expect((await app.genie.history(user.id)).at(-1)).toMatchObject({ failed: true });
  expect((await app.genie.history(user.id)).at(-1)!.preview).toBeUndefined();

  // "yes" now is ambiguous, so it shows what is in the cart; only the yes after that orders.
  const unsure = await chat(app, token, 'yes');
  expect(names(unsure)).toEqual([['preview_order', true]]);
  expect(await orders(token)).toEqual([]);
  expect(names(await chat(app, token, 'yes'))).toEqual([['place_order', true]]);
  expect(await orders(token)).toHaveLength(1);
});

it('shows a fresh preview instead of ordering when the cart changed after the preview', async () => {
  const { model } = scriptedModel([DOSA, ASK]);
  app = await boot([model]);
  const token = await evalToken(app);
  await chat(app, token, 'a masala dosa');
  await (await mcp(app, token)).ok('update_cart_item', { dish_id: 'D0001', quantity: 3 }); // the + button on the bill
  const res = await chat(app, token, 'yes');
  expect(names(res)).toEqual([['place_order', false], ['preview_order', true]]);
  expect(res.text).toContain('Your cart changed');
  expect(await orders(token)).toEqual([]);
  await chat(app, token, 'yes');
  expect((await orders(token))[0]).toMatchObject({ total: 1029 });
});

it('needs two separate yeses above ₹2,000', async () => {
  const { model } = scriptedModel([{ calls: [['add_to_cart', { dish_id: 'D0001', quantity: 6 }], ['preview_order', {}]] }, ASK]);
  app = await boot([model]);
  const token = await evalToken(app);
  await chat(app, token, 'six dosas');
  const once = await chat(app, token, 'yes');
  expect(names(once)).toEqual([['place_order', false]]);
  expect(once.text).toContain('above ₹2,000');
  // The second card needs the cart too, or the web page has nothing to draw.
  expect(once.events.find((e) => e.type === 'tool-end')).toMatchObject({ result: { second: true, cart: { total: 2058 } } });
  expect(await orders(token)).toEqual([]);
  await chat(app, token, 'yes');
  expect(await orders(token)).toHaveLength(1);
});

it('locks in stated limits before the model acts', async () => {
  const { model } = scriptedModel([{ calls: [['add_to_cart', { dish_id: 'D0002' }]] }, { text: 'That one has chicken.' }]);
  app = await boot([model]);
  const token = await evalToken(app);
  const res = await chat(app, token, 'I am vegetarian, something under 300, no peanuts');
  expect(res.tools).toMatchObject([{ tool: 'set_order_limits', by: 'guardrail', ok: true }, { tool: 'add_to_cart', ok: false }]);
  expect((await (await mcp(app, token)).ok('view_cart')).limits).toEqual({ diet: 'veg', avoid_allergens: ['peanut'], max_total: 300 });
});

it('gives the model no tools when "make it two" refers to nothing', async () => {
  let toolCount = -1;
  const { model } = scriptedModel([{ text: 'Two of what?' }]);
  const inner = model.doStream;
  model.doStream = async (o: any) => { toolCount = o.tools?.length ?? 0; return inner(o); };
  app = await boot([model]);
  const res = await chat(app, await evalToken(app), 'make it two');
  expect(toolCount).toBe(0);
  expect(res.text).toBe('Two of what?');
});


it('falls back to the next model when the first fails', async () => {
  app = await boot([failing('overloaded'), scriptedModel([{ text: 'Hello!' }]).model]);
  expect((await chat(app, await evalToken(app), 'a dosa')).text).toBe('Hello!');
});

it('says it is busy when every model is rate limited for longer than a person would wait', async () => {
  app = await boot([failing('Quota exceeded. Please retry in 40s.')]);
  expect((await chat(app, await evalToken(app), 'surprise me please')).events.at(-1)).toMatchObject({ type: 'error', message: expect.stringMatching(/busy right now. Try again in about (39|40) seconds/) });
});

it('shows why a dish was picked, from the search result and not from the model', async () => {
  const { model } = scriptedModel([
    { calls: [['search_restaurants', { query: 'masala dosa', max_price: 300 }]] },
    (p) => ({ calls: [['add_to_cart', { dish_id: /D\d{4}/.exec(p.slice(p.indexOf('tool-result')))![0] }], ['preview_order', {}]] }),
    ASK,
  ]);
  app = await boot([model]);
  const token = await evalToken(app);
  const why = (r: any) => r.events.filter((e: any) => e.type === 'tool-end' && e.trace.tool === 'preview_order').at(-1).result.why;
  const first = why(await chat(app, token, 'a masala dosa'));
  expect(first).toHaveLength(1);
  expect(first[0].reasons.join()).toMatch(/ated .*₹\d+/);
  expect(why(await chat(app, token, 'show me the order preview'))).toEqual(first); // still there when shown again
});

it('tells the model which foods are on no menu, so it cannot make up facts about them', async () => {
  const { model, prompts } = scriptedModel([{ text: 'ok' }, { text: 'ok' }, { text: 'ok' }, { text: 'ok' }]);
  app = await boot([model]);
  const pune = await evalToken(app, { city: 'Pune' });
  await chat(app, pune, 'pav bhaji and pizza please');
  expect(prompts[0]).toContain('Not sold in Pune: pizza');
  await chat(app, pune, 'chicken biryani for two');
  expect(prompts[1]).toContain('Not sold in Pune: biryani');
  await chat(app, await evalToken(app), 'एक पिज़्ज़ा और मसाला डोसा');
  expect(prompts[2]).toContain('Not sold in Bengaluru: pizza');
  await chat(app, await evalToken(app), 'something from Chaat Hub 1'); // a restaurant's name is not a food
  expect(prompts[3]).not.toContain('Not sold in Bengaluru:');
});

it('says when the daily limit resets instead of retrying for hours', async () => {
  let calls = 0;
  const model = new MockLanguageModelV4({ doStream: async () => { calls++; throw new Error('Quota exceeded. Please retry in 5h46m3.7s.'); } });
  app = await boot([model, model]);
  const token = await evalToken(app);
  for (let i = 0; i < 2; i++) {
    expect((await chat(app, token, 'surprise me please')).events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('can chat again at about') });
  }
  expect(calls).toBe(2); // each model once, and none at all on the second message
});

it('finishes an order the model had started before it went down', async () => {
  let calls = 0;
  const { model, prompts } = scriptedModel([{ calls: [['add_to_cart', { dish_id: 'D0001' }]] }, { text: 'Back again.' }]);
  const inner = model.doStream;
  model.doStream = async (o: any) => { calls++; if (calls > 1 && calls <= 7) throw new Error('Please retry in 0.01s'); return inner(o); };
  app = await boot([model]);
  const token = await evalToken(app);
  const res = await chat(app, token, 'a dosa');
  expect(names(res)).toEqual([['add_to_cart', true], ['preview_order', true]]); // not added a second time
  expect((await chat(app, token, 'hello?')).text).toBe('Back again.');
  expect(prompts.at(-1)).toContain('add_to_cart');
});
