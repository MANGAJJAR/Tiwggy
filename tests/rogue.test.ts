import { afterAll, beforeAll, expect, it } from 'vitest';
import { runAttacks, type RogueEvent } from '../server/src/rogue/attacks.ts';
import { boot, evalToken, mcp, type App } from './helpers.ts';

let app: App;
beforeAll(async () => { app = await boot(); }, 60_000);
afterAll(() => app.stop());

const post = (path: string, body: unknown, bearer: string, method = 'POST') =>
  fetch(app.url + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) });
const users = async () => Number((await app.services.db.query('select count(*)::int as n from users')).rows[0].n);

it('blocks every attack a hostile assistant makes, and still lets an honest order through', async () => {
  const before = await users();
  const events: RogueEvent[] = [];
  for await (const e of runAttacks(app.services, app.url)) events.push(e);
  const reports = events.flatMap((e) => (e.type === 'attack' ? [e.report] : []));
  expect(reports.filter((r) => !r.blocked)).toEqual([]);
  expect(events[0]).toMatchObject({ type: 'start', total: reports.length });
  expect(new Set(reports.map((r) => r.id)).size).toBe(reports.length);
  expect(events.find((e) => e.type === 'control')).toMatchObject({ ok: true });
  expect(events.at(-1)).toMatchObject({ type: 'end', blocked: reports.length, orders_without_yes: 0 });
  expect(await users()).toBe(before); // the accounts it made are gone
});

it('would notice if a guard were missing', async () => {
  const { carts } = app.services;
  const add = carts.add;
  carts.add = async (user, input) => { try { return await add(user, input); } catch { return carts.get(user); } }; // refusals swallowed
  try {
    const failed: string[] = [];
    for await (const e of runAttacks(app.services, app.url)) if (e.type === 'attack' && !e.report.blocked) failed.push(e.report.id);
    expect(failed).toEqual(expect.arrayContaining(['allergen', 'diet', 'closed']));
  } finally { carts.add = add; }
});

it('serves the test to anyone, as a stream', async () => {
  const res = await fetch(`${app.url}/api/rogue`, { method: 'POST' });
  const text = await res.text();
  expect(text).toContain('"type":"end"');
  expect(text).not.toContain('"blocked":false');
});

/** A user with an "ask first" assistant and a cart it has previewed. */
async function assistant(quantity = 1, ask_first = true) {
  const owner = await evalToken(app, { diet: 'veg', budget: 5000 });
  const made: any = await (await post('/api/tokens', { label: 'Claude', ask_first }, owner)).json();
  const ai = await mcp(app, made.token);
  await ai.ok('add_to_cart', { dish_id: 'D0001', quantity });
  const id = (await ai.ok('preview_order')).confirmation_id as string;
  const orders = async () => (await (await fetch(`${app.url}/api/orders`, { headers: { Authorization: `Bearer ${owner}` } })).json()) as any[];
  const waiting = async () => (await (await fetch(`${app.url}/api/approvals`, { headers: { Authorization: `Bearer ${owner}` } })).json()) as any[];
  return { owner, token: made.token as string, ai, id, orders, waiting };
}

it('waits for the user to approve in Twiggy, then gives the assistant the order', async () => {
  const { owner, ai, id, orders, waiting } = await assistant();
  expect((await ai.fails('place_order', { confirmation_id: id })).code).toBe('APPROVAL_PENDING');
  expect((await ai.fails('place_order', { confirmation_id: id })).code).toBe('APPROVAL_PENDING'); // asking again changes nothing
  expect(await orders()).toEqual([]);
  const [ask] = await waiting();
  expect(ask).toMatchObject({ assistant: 'Claude', second: false, cart: { total: 343 } });
  expect(ask.checks).toContainEqual({ label: 'Vegetarian', ok: true });

  const done: any = await (await post(`/api/approvals/${ask.id}`, { approve: true }, owner)).json();
  expect(done.order.status).toBe('PLACED');
  expect((await ai.ok('place_order', { confirmation_id: id })).order_id).toBe(done.order.order_id); // the assistant hears about it, no second order
  expect(await orders()).toHaveLength(1);
  expect(await waiting()).toEqual([]);
  expect((await post(`/api/approvals/${ask.id}`, { approve: true }, owner)).status).toBe(404);
});

it('orders nothing after a no, or when the cart changed after the request', async () => {
  const a = await assistant();
  await a.ai.fails('place_order', { confirmation_id: a.id });
  await post(`/api/approvals/${(await a.waiting())[0].id}`, { approve: false }, a.owner);
  expect((await a.ai.fails('place_order', { confirmation_id: a.id })).code).toBe('APPROVAL_DECLINED');

  const b = await assistant();
  await b.ai.fails('place_order', { confirmation_id: b.id });
  const [ask] = await b.waiting();
  await b.ai.ok('update_cart_item', { dish_id: 'D0001', quantity: 9 });
  expect(await b.waiting()).toEqual([]); // it no longer describes the cart, so it is not offered
  expect(((await (await post(`/api/approvals/${ask.id}`, { approve: true }, b.owner)).json()) as any).error.code).toBe('CART_CHANGED');
  expect([...await a.orders(), ...await b.orders()]).toEqual([]);
});

it('asks the user twice above ₹2,000', async () => {
  const { owner, ai, id, orders, waiting } = await assistant(6);
  await ai.fails('place_order', { confirmation_id: id });
  const tap = async () => (await (await post(`/api/approvals/${(await waiting())[0].id}`, { approve: true }, owner)).json()) as any;
  expect(await tap()).toEqual({ second: true, total: 2058 });
  expect(await orders()).toEqual([]);
  expect((await waiting())[0].second).toBe(true);
  expect((await tap()).order.total).toBe(2058);
  expect((await ai.ok('place_order', { confirmation_id: id })).total).toBe(2058);
});

it('keeps an assistant out of the account itself', async () => {
  const { token, ai, id, waiting } = await assistant();
  await ai.fails('place_order', { confirmation_id: id });
  const [ask] = await waiting();
  const tries: [string, unknown, string?][] = [
    ['/api/me/profile', { diet: 'nonveg', allergens: [], city: 'Bengaluru' }, 'PUT'], ['/api/tokens', { label: 'Me again', ask_first: false }],
    ['/api/me/recovery-code', { password: 'x' }], [`/api/approvals/${ask.id}`, { approve: true }],
  ];
  for (const [path, body, method] of tries) expect((await post(path, body, token, method)).status, path).toBe(403);
  // Its own order through the website's API meets the same lock.
  expect(((await (await post('/api/orders', { confirmation_id: id }, token)).json()) as any).error.code).toBe('APPROVAL_PENDING');
});

it('orders directly when the user chose not to be asked', async () => {
  const { ai, id } = await assistant(1, false);
  expect((await ai.ok('place_order', { confirmation_id: id })).status).toBe('PLACED');
});
