import type { IncomingMessage, ServerResponse } from 'node:http';
import { modelsFromEnv } from './agent/model.ts';
import { config } from './config.ts';
import { start } from './start.ts';

/**
 * Twiggy as a Vercel function. The same app as everywhere else: a copy boots on its first request, listens on a
 * private local port so Genie can reach the MCP server like any other client, and serves what Vercel hands it.
 * Copies share nothing but the database, which is why one is required here.
 */
let booted: ReturnType<typeof start> | undefined;
const boot = () => (booted ??= start({ port: 0, host: '127.0.0.1', databaseUrl: config.databaseUrl, models: modelsFromEnv() })
  .catch((err) => { booted = undefined; throw err; })); // the next request tries again

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const refuse = (message: string) => { res.statusCode = 503; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error: { code: 'NOT_READY', message } })); };
  if (!config.databaseUrl) return refuse('Twiggy has no database yet. In Vercel open this project, go to Storage, create a Neon Postgres database, connect it, and redeploy.');
  try {
    (await boot()).app(req as any, res as any);
  } catch (err) {
    console.error('Twiggy could not start:', err);
    refuse('Twiggy could not start. The reason is in the Vercel logs of this project.');
  }
}
