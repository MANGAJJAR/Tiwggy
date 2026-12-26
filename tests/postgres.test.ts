import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { expect, it } from 'vitest';
import { start } from '../server/src/start.ts';
import { overSocket, user, type App } from './helpers.ts';

// The other tests use the embedded engine. This one goes through the `pg` driver and wire protocol,
// as production does. CI points TEST_DATABASE_URL at a real Postgres; without it, a local socket stands in.
it('runs the full order flow through the Postgres driver, across a restart', overSocket, async () => {
  let url = process.env.TEST_DATABASE_URL;
  let close = async () => {};
  let app: App | undefined;
  if (!url) {
    const db = await PGlite.create();
    const server = new PGLiteSocketServer({ db, port: 55433, host: '127.0.0.1', maxConnections: 20 } as any);
    await server.start();
    close = async () => { await server.stop(); await db.close(); };
    url = 'postgres://postgres:postgres@127.0.0.1:55433/postgres';
  }
  try {
    app = await start({ port: 0, databaseUrl: url, models: [] });
    const u = await user(app, { diet: 'veg', allergens: ['peanut'] });
    expect((await u.ok('search_restaurants', { max_price: 300, min_spice: 3, max_eta_minutes: 30, limit: 20 })).total_dishes).toBe(8);
    await u.ok('add_to_cart', { dish_id: 'D0001' });
    expect((await u.fails('add_to_cart', { dish_id: 'D0002' })).code).toBe('DIET_BLOCKED');
    const { confirmation_id } = await u.ok('preview_order');
    const tries = await Promise.all([1, 2, 3].map(() => u.client.callTool({ name: 'place_order', arguments: { confirmation_id } })));
    expect(tries.filter((t) => !t.isError)).toHaveLength(1);
    expect((await u.ok('get_usual_order')).usual[0]).toMatchObject({ dish_id: 'D0001', usual_quantity: 1 });
    expect((await u.ok('track_order')).status).toBe('PLACED');
    await app.stop();
    app = await start({ port: 0, databaseUrl: url, models: [] }); // schema and seed are safe to repeat
    expect((await app.services.db.query('select count(*)::int as n from dishes')).rows[0].n).toBe(3000);
  } finally { await app?.stop().catch(() => {}); await close(); }
});
