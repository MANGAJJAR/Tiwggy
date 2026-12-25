import type { AddressInfo } from 'node:net';
import { createGenie } from './agent/genie.ts';
import type { ModelChoice } from './agent/model.ts';
import { config } from './config.ts';
import { openDb } from './db.ts';
import { createApp } from './http/app.ts';
import { seed } from './seed.ts';
import { createServices } from './services/index.ts';

/** Boots the whole service. The server, the tests and the evals all start it this way. */
export async function start(opts: { port: number; databaseUrl?: string; pgliteDir?: string; models: ModelChoice[] }) {
  const db = await openDb({ url: opts.databaseUrl, dir: opts.pgliteDir });
  await seed(db);
  const services = createServices(db);

  let mcpUrl = '';
  const genie = createGenie(db, { get mcpUrl() { return mcpUrl; }, models: opts.models });
  const app = createApp(services, genie);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const s = app.listen(opts.port, () => resolve(s)).on('error', reject);
  });
  // Longer than the usual 60 s of hosting proxies, so a client never reuses a connection we are just closing.
  server.keepAliveTimeout = 75_000;
  const port = (server.address() as AddressInfo).port;
  mcpUrl = `http://127.0.0.1:${port}/mcp`;

  let ticking = false;
  const simulator = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try { await services.orders.advance(); } catch (err) { console.error('Simulator tick failed:', err); }
    ticking = false;
  }, config.simulatorTickMs);

  return {
    url: `http://127.0.0.1:${port}`, services, genie,
    async stop() {
      clearInterval(simulator);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    },
  };
}
