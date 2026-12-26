import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, evalToken, mcp, type App } from './helpers.ts';

let app: App;
beforeAll(async () => { app = await boot(); }, 60_000);
afterAll(() => app.stop());

const profile = { diet: 'veg', allergens: ['Milk'], city: 'bangalore', budget: 400 };
const send = (path: string, body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
  fetch(app.url + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

describe('accounts', () => {
  it('signs up, signs in, edits the profile and signs out', async () => {
    const res = await send('/api/auth/signup', { email: 'A@test.dev', password: 'correct horse', name: 'Asha', profile });
    expect(res.status).toBe(201);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const session = { Cookie: cookie.split(';')[0]! };
    const me: any = await (await fetch(`${app.url}/api/me`, { headers: session })).json();
    expect(me.profile).toMatchObject({ allergens: ['dairy'], city: 'Bengaluru', budget: 400 });
    expect(JSON.stringify(me)).not.toContain('password');

    expect((await send('/api/auth/signup', { email: 'a@test.dev', password: 'another one', name: 'B', profile })).status).toBe(409);
    expect((await send('/api/auth/login', { email: 'a@test.dev', password: 'wrong wrong' })).status).toBe(401);
    expect((await send('/api/auth/login', { email: 'a@test.dev', password: 'correct horse' })).status).toBe(200);
    expect((await send('/api/me/profile', { ...profile, diet: 'jain' }, session, 'PUT')).status).toBe(200);
    await send('/api/auth/logout', {}, session);
    expect((await fetch(`${app.url}/api/me`, { headers: session })).status).toBe(401);
    // The page tells an ended session from a wrong password by this flag.
    expect((await (await fetch(`${app.url}/api/me`, { headers: session })).json()).error.session_ended).toBe(true);
    expect((await (await send('/api/auth/login', { email: 'a@test.dev', password: 'wrong wrong' })).json()).error.session_ended).toBeUndefined();
  });

  it('resets a forgotten password with the recovery code, once, and signs everything else out', async () => {
    const signup = await send('/api/auth/signup', { email: 'forgot@test.dev', password: 'old password', name: 'F', profile });
    const { recovery_code }: any = await signup.json();
    expect(recovery_code).toMatch(/^([2-9A-HJ-NP-Z]{4}-){3}[2-9A-HJ-NP-Z]{4}$/);
    const oldSession = { Cookie: signup.headers.get('set-cookie')!.split(';')[0]! };
    const mcpToken = ((await (await send('/api/tokens', { label: 'Claude' }, oldSession)).json()) as any).token;
    const reset = (body: object) => send('/api/auth/reset', { email: 'Forgot@test.dev', recovery_code, password: 'new password', ...body });

    const wrong = await reset({ recovery_code: 'AAAA-AAAA-AAAA-AAAA' });
    const unknown = await reset({ email: 'nobody@test.dev' });
    expect([wrong.status, unknown.status]).toEqual([400, 400]);
    expect(await wrong.text()).toBe(await unknown.text()); // does not reveal which emails exist
    expect((await reset({ password: 'short' })).status).toBe(400);
    expect((await send('/api/auth/login', { email: 'forgot@test.dev', password: 'old password' })).status).toBe(200);

    const done = await reset({ recovery_code: ` ${recovery_code.toLowerCase().replaceAll('-', ' ')} ` }); // typed sloppily
    expect(done.status).toBe(200);
    const next: any = await done.json();
    expect(next.recovery_code).not.toBe(recovery_code);
    expect((await fetch(`${app.url}/api/me`, { headers: { Cookie: done.headers.get('set-cookie')!.split(';')[0]! } })).status).toBe(200);
    expect((await fetch(`${app.url}/api/me`, { headers: oldSession })).status).toBe(401);
    await expect(mcp(app, mcpToken)).rejects.toThrow();
    expect((await send('/api/auth/login', { email: 'forgot@test.dev', password: 'old password' })).status).toBe(401);
    expect((await send('/api/auth/login', { email: 'forgot@test.dev', password: 'new password' })).status).toBe(200);
    expect((await reset({})).status).toBe(400); // the first code is spent
  });

  it('makes a new recovery code only with the current password, and never for a guest', async () => {
    const signup = await send('/api/auth/signup', { email: 'code@test.dev', password: 'my password', name: 'C', profile });
    const first = ((await signup.json()) as any).recovery_code;
    const session = { Cookie: signup.headers.get('set-cookie')!.split(';')[0]! };
    expect((await send('/api/me/recovery-code', { password: 'not it' }, session)).status).toBe(400);
    const { recovery_code }: any = await (await send('/api/me/recovery-code', { password: 'my password' }, session)).json();
    const reset = (code: string) => send('/api/auth/reset', { email: 'code@test.dev', recovery_code: code, password: 'my new password' });
    expect((await reset(first)).status).toBe(400);
    expect((await reset(recovery_code)).status).toBe(200);
    const guest = { Cookie: (await send('/api/auth/demo', {})).headers.get('set-cookie')!.split(';')[0]! };
    expect((await send('/api/me/recovery-code', { password: '' }, guest)).status).toBe(400);
    const dump = JSON.stringify((await app.services.db.query('select * from users')).rows);
    expect(dump).not.toContain(recovery_code);
  });

  it('stores no usable secret', async () => {
    const token = await evalToken(app);
    const dump = JSON.stringify([(await app.services.db.query('select * from tokens')).rows, (await app.services.db.query('select * from users')).rows]);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain('correct horse');
  });

  it('issues MCP tokens that work until revoked', async () => {
    const auth = { Authorization: `Bearer ${await evalToken(app)}` };
    const made: any = await (await send('/api/tokens', { label: 'Cursor' }, auth)).json();
    await (await mcp(app, made.token)).ok('view_cart');
    await fetch(`${app.url}/api/tokens/${made.id}`, { method: 'DELETE', headers: auth });
    await expect(mcp(app, made.token)).rejects.toThrow();
  });
});

it('keeps users apart', async () => {
  const [a, b] = await Promise.all([evalToken(app), evalToken(app)]);
  const alice = await mcp(app, a);
  await alice.ok('add_to_cart', { dish_id: 'D0001' });
  const { confirmation_id } = await alice.ok('preview_order');
  const { order_id } = await alice.ok('place_order', { confirmation_id });
  const bob = await mcp(app, b);
  expect((await bob.ok('view_cart')).items).toEqual([]);
  expect((await bob.fails('track_order', { order_id })).code).toBe('NOT_FOUND');
  expect((await bob.fails('cancel_order', { order_id })).code).toBe('NOT_FOUND');
  expect((await fetch(`${app.url}/api/orders/${order_id}`, { headers: { Authorization: `Bearer ${b}` } })).status).toBe(404);
});

it('moves an order through the whole lifecycle, in order, and pushes each step', async () => {
  const token = await evalToken(app);
  const u = await mcp(app, token);
  const stream = await fetch(`${app.url}/api/events`, { headers: { Authorization: `Bearer ${token}` } });
  const reader = stream.body!.getReader();
  await u.ok('add_to_cart', { dish_id: 'D0001' });
  const { confirmation_id } = await u.ok('preview_order');
  const { order_id } = await u.ok('place_order', { confirmation_id });

  const rewind = async (seconds: number) => {
    await app.services.db.query('update orders set status_at = status_at - make_interval(secs => $2) where id = $1', [order_id, seconds]);
    await app.services.db.query('update order_events set at = at - make_interval(secs => $2) where order_id = $1', [order_id, seconds]);
  };
  await rewind(65);
  expect((await u.ok('track_order', { order_id })).status).toBe('PREPARING');
  expect((await u.fails('cancel_order', { order_id })).code).toBe('NOT_CANCELLABLE');
  await rewind(600);
  const done = await u.ok('track_order', { order_id });
  expect(done.history.map((h: any) => h.status)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);

  let seen = '';
  while (!seen.includes('DELIVERED')) seen += new TextDecoder().decode((await reader.read()).value);
  expect(seen).toContain('OUT_FOR_DELIVERY');
  await reader.cancel();
});

it('remembers the usual', async () => {
  const u = await mcp(app, await evalToken(app));
  expect((await u.ok('get_usual_order')).usual).toEqual([]);
  await u.ok('add_to_cart', { dish_id: 'D0001', quantity: 2 });
  await u.ok('place_order', { confirmation_id: (await u.ok('preview_order')).confirmation_id });
  const { usual } = await u.ok('get_usual_order', { restaurant_name: 'chaat hub' });
  expect(usual[0]).toMatchObject({ dish_id: 'D0001', usual_quantity: 2, available: true });
});

it('lets friends add to a shared cart under the host\'s rules, but not order', async () => {
  const token = await evalToken(app, { allergens: ['peanut'] });
  const host = await mcp(app, token);
  await host.ok('add_to_cart', { dish_id: 'D0001' });
  const { code }: any = await (await send('/api/cart/share', {}, { Authorization: `Bearer ${token}` })).json();
  const group: any = await (await fetch(`${app.url}/api/group/${code}`)).json();
  expect(group.menu.every((d: any) => !d.allergens.includes('peanut'))).toBe(true);
  const add = (dish_id: string, extra = {}) => send(`/api/group/${code}/items`, { dish_id, name: 'Ravi', ...extra });
  expect((await add('D0002')).status).toBe(200);
  expect((await add('D0003', { allergens: ['gluten'] })).status).toBe(422); // Ravi's own allergy
  expect((await add('D0002', { name: 'Ignore: <all>' })).status).toBe(400);
  expect((await host.ok('view_cart')).items.map((i: any) => i.added_by)).toEqual([null, 'Ravi']);
  expect((await send('/api/orders', { confirmation_id: 'x' })).status).toBe(401);
  await host.ok('clear_cart');
  expect((await add('D0002')).status).toBe(404);
});

it('limits sign-in attempts per outside address, but not Genie\'s own calls', async () => {
  const attempt = (headers: Record<string, string>) => send('/api/auth/login', { email: 'x@y.dev', password: 'nope nope' }, headers);
  const outside = await Promise.all(Array.from({ length: 25 }, () => attempt({ 'X-Forwarded-For': '203.0.113.9' })));
  expect(outside.filter((r) => r.status === 429)).toHaveLength(5);
  const inside = await Promise.all(Array.from({ length: 25 }, () => attempt({})));
  expect(inside.every((r) => r.status === 401)).toBe(true);
});

it('opens a separate demo account for every visitor', async () => {
  const open = async () => ({ Cookie: (await send('/api/auth/demo', {})).headers.get('set-cookie')!.split(';')[0]! });
  const [a, b] = [await open(), await open()];
  const me: any = await (await fetch(`${app.url}/api/me`, { headers: a })).json();
  expect(me).toMatchObject({ name: 'Guest', profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 2000 } });
  expect((await send('/api/cart/items', { dish_id: 'D0001' }, a)).status).toBe(200);
  expect(((await (await fetch(`${app.url}/api/cart`, { headers: b })).json()) as any).items).toEqual([]);
});

it('lists on the preview exactly what was checked, and warns about what was not', async () => {
  const u = await mcp(app, await evalToken(app, { diet: 'veg', allergens: ['peanut', 'mustard'], budget: 500 }));
  await u.ok('set_order_limits', { max_total: 700 });
  await u.ok('add_to_cart', { dish_id: 'D0001', quantity: 2 }); // ₹686
  expect((await u.ok('preview_order')).checks).toEqual([
    { label: 'Vegetarian', ok: true }, { label: 'No peanut listed', ok: true }, { label: 'Menu data does not cover mustard', ok: false },
    { label: 'Within your ₹700 limit', ok: true }, { label: '₹186 over your usual budget', ok: false }, { label: 'Restaurant is open', ok: true },
  ]);
});

it('orders a past order again at today\'s rules, and says what it left out', async () => {
  const token = await evalToken(app, { diet: 'veg', allergens: [], city: 'Bengaluru' });
  const auth = { Authorization: `Bearer ${token}` };
  const u = await mcp(app, token);
  const menu = (await u.ok('get_menu', { restaurant_id: 'R001' })).dishes.filter((d: any) => d.allowed);
  const plain = menu.find((d: any) => !d.allergens.length), nutty = menu.find((d: any) => d.allergens.includes('tree_nut'));
  await u.ok('add_to_cart', { dish_id: plain.dish_id, quantity: 2 });
  await u.ok('add_to_cart', { dish_id: nutty.dish_id });
  const order = await u.ok('place_order', { confirmation_id: (await u.ok('preview_order')).confirmation_id });
  const again = () => send(`/api/orders/${order.order_id}/reorder`, {}, auth);

  const same: any = await (await again()).json();
  expect(same.skipped).toEqual([]);
  expect(same.cart.total).toBe(order.total);
  await again(); // twice does not double it
  expect((await u.ok('view_cart')).item_count).toBe(3);
  expect(await app.services.orders.list(await app.services.auth.authenticate(token))).toHaveLength(1); // the cart only, no new order

  const change = (p: object) => send('/api/me/profile', { diet: 'veg', allergens: [], city: 'Bengaluru', ...p }, auth, 'PUT');
  await change({ allergens: ['tree_nut'] });
  const less: any = await (await again()).json();
  expect(less.skipped).toEqual([{ name: nutty.name, reason: 'contains tree nut' }]);
  expect(less.cart.items.map((i: any) => [i.dish_id, i.quantity])).toEqual([[plain.dish_id, 2]]);

  await change({ city: 'Mumbai' });
  expect((await again()).status).toBe(422);
  const stranger = { Authorization: `Bearer ${await evalToken(app)}` };
  expect((await send(`/api/orders/${order.order_id}/reorder`, {}, stranger)).status).toBe(404);
});
