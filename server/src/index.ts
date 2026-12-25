import { modelsFromEnv } from './agent/model.ts';
import { config } from './config.ts';
import { start } from './start.ts';

const models = modelsFromEnv();
const app = await start({ port: config.port, databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir, models });
console.log(`Twiggy is running on ${app.url} (MCP at /mcp, database: ${config.databaseUrl ? 'Postgres' : 'embedded'})`);
console.log(models.length ? `Genie models: ${models.map((m) => m.id).join(', ')}` : 'Genie chat is off: no LLM key set. MCP and the API work without it.');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.stop().then(() => process.exit(0)));
}
