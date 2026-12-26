import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mcp, overSocket } from './helpers.ts';

// Runs the exact bundle Vercel runs, as two separate copies sharing one empty database.
const copies: { url: string; process: ChildProcess }[] = [];
let close = async () => {};
/** What Vercel does around the function: hand every request to the default export, sometimes after reading the body itself. */
const HOST = `import http from 'node:http'; import handler from './api/index.js';
  const early = async (q) => { const parts = []; for await (const c of q) parts.push(c); const raw = Buffer.concat(parts).toString(); Object.defineProperty(q, 'body', { configurable: true, enumerable: true, get: () => (raw ? JSON.parse(raw) : undefined), set(v) { Object.defineProperty(q, 'body', { configurable: true, writable: true, value: v }); } }); };
  http.createServer(async (q, s) => { if (process.env.READS_BODY) await early(q); handler(q, s); }).listen(0, '127.0.0.1', function () { console.log('port ' + this.address().port); });`;
async function copy(env: Record<string, string>) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', HOST], { env: { ...process.env, VERCEL: '1', NODE_ENV: 'production', GOOGLE_API_KEY: '', TWIGGY_WEATHER: 'off', DATABASE_URL: '', POSTGRES_URL: '', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const [out] = await once(child.stdout!, 'data');
  const made = { url: `http://127.0.0.1:${/port (\d+)/.exec(String(out))![1]}`, process: child };
  copies.push(made);
  return made.url;
}
let a = '', b = '';
beforeAll(async () => {
  execFileSync(process.execPath, ['scripts/bundle-server.mjs']);
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const db = await PGlite.create();
    const server = new PGLiteSocketServer({ db, port: 55434, host: '127.0.0.1', maxConnections: 20 } as any);
    await server.start();
    close = async () => { await server.stop(); await db.close(); };
    url = 'postgres://postgres:postgres@127.0.0.1:55434/postgres';
  }
  [a, b] = await Promise.all([copy({ DATABASE_URL: url }), copy({ DATABASE_URL: url, READS_BODY: '1' })]);
}, 60_000);
afterAll(async () => { for (const c of copies) c.process.kill(); await close(); });

const post = (url: string, body: unknown, headers: Record<string, string> = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

it('starts twice at once on an empty database', overSocket, async () => {
  const both = await Promise.all([a, b].map(async (u) => (await fetch(`${u}/healthz`)).json()));
  expect(both).toEqual([{ ok: true, genie: false }, { ok: true, genie: false }]);
  expect(await (await fetch(`${a}/api/meta`)).json()).toMatchObject({ live: false }); // the page asks again instead of holding a connection
});

it('takes an order whose steps land on different copies', overSocket, async () => {
  const { token }: any = await (await post(`${a}/api/eval/token`, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 })).json();
  const [one, two] = await Promise.all([a, b].map((url) => mcp({ url } as any, token)));
  await one!.ok('add_to_cart', { dish_id: 'D0001' });
  expect((await two!.fails('add_to_cart', { dish_id: 'D0002' })).code).toBe('DIET_BLOCKED');
  const { confirmation_id } = await two!.ok('preview_order');
  const placed = await Promise.all([one!, two!].map((c) => c.client.callTool({ name: 'place_order', arguments: { confirmation_id } })));
  expect(placed.filter((r) => !r.isError)).toHaveLength(1); // both copies tried; one order
  expect((await one!.ok('track_order')).status).toBe('PLACED');
});

it('blocks the rogue AI there too, and signs a visitor in with a secure cookie', overSocket, async () => {
  const text = await (await post(`${b}/api/rogue`, {})).text();
  expect(text).toContain('"blocked":14');
  expect(text).toContain('"orders_without_yes":0');
  expect((await post(`${a}/api/auth/demo`, {}, { 'X-Forwarded-Proto': 'https' })).headers.get('set-cookie')).toMatch(/HttpOnly.*Secure/i);
});

it('works with no database connected, and says the data is temporary', async () => {
  const url = await copy({});
  expect(await (await fetch(`${url}/api/meta`)).json()).toMatchObject({ temporary: true });
  expect(await (await fetch(`${a}/api/meta`)).json()).toMatchObject({ temporary: false });
  const { token }: any = await (await post(`${url}/api/eval/token`, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' })).json();
  const u = await mcp({ url } as any, token);
  await u.ok('add_to_cart', { dish_id: 'D0001' });
  expect((await u.ok('place_order', { confirmation_id: (await u.ok('preview_order')).confirmation_id })).status).toBe('PLACED');
  expect(await (await post(`${url}/api/rogue`, {})).text()).toContain('"blocked":14');
});
