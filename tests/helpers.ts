import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { GenieEvent } from '../server/src/agent/genie.ts';
import { start } from '../server/src/start.ts';

export type App = Awaited<ReturnType<typeof start>>;
export const boot = (models: MockLanguageModelV4[] = []) => start({ port: 0, models: models.map((model, i) => ({ id: `mock-${i}`, model })) });

/**
 * For tests over a socket. Without TEST_DATABASE_URL a stand-in plays Postgres, and it mixes up messages from different
 * connections when the machine is busy ("portal does not exist"). Only then may a test try again; a real Postgres gets one try.
 */
export const overSocket = { retry: process.env.TEST_DATABASE_URL ? 0 : 2, timeout: 60_000 };

export async function evalToken(app: App, profile: Record<string, unknown> = {}) {
  const res = await fetch(`${app.url}/api/eval/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500, ...profile }),
  });
  if (res.status !== 200) throw new Error(`eval token: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { token: string }).token;
}

/** A real MCP client over HTTP, as Claude or Cursor would connect. */
export async function mcp(app: App, token: string) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return {
    client,
    async ok(name: string, args: Record<string, unknown> = {}): Promise<any> {
      const res = await client.callTool({ name, arguments: args });
      if (res.isError) throw new Error(`${name} failed: ${(res.content as any)[0].text}`);
      return res.structuredContent;
    },
    async fails(name: string, args: Record<string, unknown> = {}): Promise<any> {
      const res = await client.callTool({ name, arguments: args });
      if (!res.isError) throw new Error(`${name} should have failed: ${JSON.stringify(res.structuredContent)}`);
      return JSON.parse((res.content as any)[0].text).error;
    },
  };
}
export const user = async (app: App, profile?: Record<string, unknown>) => mcp(app, await evalToken(app, profile));

type Step = { text: string } | { calls: [string, unknown][] };
/** Replays a fixed script. A step can be a function of the prompt, to read ids out of tool results. */
export function scriptedModel(script: (Step | ((prompt: string) => Step))[]) {
  let i = 0;
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    doStream: async (options: any) => {
      const prompt = JSON.stringify(options.prompt);
      prompts.push(prompt);
      const next = script[i++] ?? { text: '(script ended)' };
      const step = typeof next === 'function' ? next(prompt) : next;
      const body = 'text' in step
        ? [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: step.text }, { type: 'text-end', id: 't' }]
        : step.calls.map(([toolName, input], n) => ({ type: 'tool-call', toolCallId: `c${i}-${n}`, toolName, input: JSON.stringify(input) }));
      return {
        stream: simulateReadableStream({
          chunks: [...body, {
            type: 'finish', finishReason: { unified: 'text' in step ? 'stop' : 'tool-calls', raw: undefined },
            usage: { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } },
          }] as any,
        }),
      };
    },
  });
  return { model, prompts };
}

export async function chat(app: App, token: string, message: string) {
  const res = await fetch(`${app.url}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ message }),
  });
  if (!res.ok) throw new Error(`chat: ${res.status} ${await res.text()}`);
  const events = (await res.text()).split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)) as GenieEvent);
  return {
    events,
    text: events.filter((e) => e.type === 'text').map((e) => e.delta).join(''),
    tools: events.flatMap((e) => (e.type === 'tool-end' ? [e.trace] : [])),
  };
}

/** A model that is always down, with this error. */
export const failing = (message: string) => new MockLanguageModelV4({ doStream: async () => { throw new Error(message); } });
