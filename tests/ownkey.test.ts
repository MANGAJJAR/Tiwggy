import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { modelsFromEnv } from '../server/src/agent/model.ts';
import { boot, evalToken, type App } from './helpers.ts';

/** A stand-in for Claude's Messages API: checks the key, refuses what current models refuse, and replays a script. */
const GOOD = 'sk-ant-test-good-key';
let claude: Server;
let requests: any[] = [];
let script: any[][] = [];
beforeAll(async () => {
  claude = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      const refuse = (status: number, type: string, message: string) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type, message } }));
      if (req.headers['x-api-key'] === 'sk-ant-no-credit') return refuse(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.');
      if (req.headers['x-api-key'] !== GOOD) return refuse(401, 'authentication_error', 'invalid x-api-key');
      if (body.model !== 'claude-opus-5-6') return refuse(404, 'not_found_error', `model: ${body.model}`);
      if ('temperature' in body) return refuse(400, 'invalid_request_error', 'temperature is not supported');
      requests.push(body);
      const usage = { input_tokens: 10, output_tokens: 5 };
      const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, usage };
      if (!body.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null }));
      const blocks = script.shift() ?? [{ type: 'text', text: '(script ended)' }];
      const events: any[] = [{ type: 'message_start', message: { ...message, content: [], stop_reason: null, stop_sequence: null } }];
      blocks.forEach((b, index) => {
        if (b.type === 'thinking') events.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } }, { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig' } });
        else if (b.type === 'text') events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text } });
        else events.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }, { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
        events.push({ type: 'content_block_stop', index });
      });
      events.push({ type: 'message_delta', delta: { stop_reason: blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null }, usage }, { type: 'message_stop' });
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
    });
  });
  await new Promise<void>((resolve) => claude.listen(0, '127.0.0.1', resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(claude.address() as AddressInfo).port}/v1`;
});
afterAll(() => { delete process.env.ANTHROPIC_BASE_URL; claude.close(); });

let app: App | undefined;
afterEach(async () => { requests = []; script = []; await app?.stop(); app = undefined; });

async function send(token: string, path: string, body: unknown, ai: Record<string, string> = {}) {
  const res = await fetch(app!.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...ai }, body: JSON.stringify(body) });
  const text = await res.text();
  const events = text.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  return { status: res.status, text, events, reply: events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), error: events.find((e) => e.type === 'error')?.message };
}
const withKey = (key: string, provider = 'anthropic', model = '') => ({ 'X-AI-Provider': provider, 'X-AI-Key': key, 'X-AI-Model': model });

describe('a person brings their own Claude key', () => {
  it('orders food on a server that has no key at all', async () => {
    app = await boot([]);
    const token = await evalToken(app);
    expect((await send(token, '/api/chat', { message: 'surprise me please' })).error).toContain('Add your own key');
    expect((await send(token, '/api/ai-key/check', {}, withKey(GOOD))).text).toBe('{"model":"claude-opus-5-6"}');
    requests = [];

    script = [
      [{ type: 'thinking' }, { type: 'tool_use', id: 'toolu_1', name: 'add_to_cart', input: { dish_id: 'D0001' } }, { type: 'tool_use', id: 'toolu_2', name: 'preview_order', input: {} }],
      [{ type: 'thinking' }, { type: 'text', text: 'One dosa. Shall I place this order?' }],
      [{ type: 'text', text: 'It has no peanuts. Shall I place this order?' }],
    ];
    expect((await send(token, '/api/chat', { message: 'a masala dosa' }, withKey(GOOD))).reply).toBe('One dosa. Shall I place this order?');
    await send(token, '/api/chat', { message: 'does it have peanuts?' }, withKey(GOOD));
    expect((await send(token, '/api/chat', { message: 'yes' }, withKey(GOOD))).reply).toContain('Your order is placed');

    expect(requests).toHaveLength(3);
    expect(requests[0].output_config).toEqual({ effort: 'low' });
    expect(requests[0].tools.map((t: any) => t.name)).toContain('search_restaurants');
    // Thinking goes back within the turn that made it, and never into a later turn, where Claude would reject it.
    expect(JSON.stringify(requests[1].messages)).toContain('"thinking"');
    expect(JSON.stringify(requests[2].messages)).not.toContain('"thinking"');
    expect(JSON.stringify(requests[2].messages)).toContain('toolu_1');
  });

  it('takes a plain order with no key anywhere', async () => {
    app = await boot([]);
    const token = await evalToken(app);
    expect((await send(token, '/api/chat', { message: 'one masala dosa' })).reply).toContain('Shall I place this order?');
    expect((await send(token, '/api/chat', { message: 'yes' })).reply).toContain('Your order is placed');
  });

  it('explains a wrong key, an empty account and a wrong model, without repeating the key', async () => {
    app = await boot([]);
    const token = await evalToken(app);
    const wrong = await send(token, '/api/ai-key/check', {}, withKey('sk-ant-wrong-key'));
    expect([wrong.status, wrong.text]).toEqual([400, expect.stringContaining('did not accept this key')]);
    expect((await send(token, '/api/ai-key/check', {}, withKey('sk-ant-no-credit'))).text).toContain('no credit left');
    expect((await send(token, '/api/ai-key/check', {}, withKey(GOOD, 'anthropic', 'claude-nope'))).text).toContain('cannot use a model called');
    const chat = await send(token, '/api/chat', { message: 'a dosa' }, withKey('sk-ant-wrong-key'));
    expect(chat.error).toContain('did not accept this key');
    expect(chat.text + wrong.text).not.toContain('sk-ant-wrong-key');
  });

  it('refuses unknown providers, a missing model name and a custom host', async () => {
    app = await boot([]);
    const token = await evalToken(app);
    expect((await send(token, '/api/ai-key/check', {}, withKey('some-long-key', 'nobody'))).text).toContain('Choose an AI provider');
    expect((await send(token, '/api/ai-key/check', {}, withKey('some-long-key', 'custom', 'x'))).text).toContain('Choose an AI provider');
    expect((await send(token, '/api/ai-key/check', {}, withKey('some-long-key', 'groq'))).text).toContain('Enter the name of the Groq model');
    expect((await send(token, '/api/ai-key/check', {})).text).toContain('Enter an AI key');
  });

  it('never stores the key', async () => {
    app = await boot([]);
    const token = await evalToken(app);
    script = [[{ type: 'text', text: 'Hello!' }]];
    await send(token, '/api/chat', { message: 'a dosa please' }, withKey(GOOD));
    const user = await app.services.auth.authenticate(token);
    expect(JSON.stringify([await app.genie.history(user.id), user])).not.toContain(GOOD);
    expect((await send(token, '/api/chat', { message: 'surprise me please' })).error).toContain('Without an AI key'); // the next request does not have it
  });
});

describe('a key in the environment', () => {
  const ids = (env: Record<string, string>) => modelsFromEnv(env).map((m) => m.id);
  it('needs only the key for Gemini and Claude', () => {
    expect(ids({})).toEqual([]);
    expect(ids({ GOOGLE_API_KEY: 'k' })[0]).toBe('gemini-3.5-flash-lite');
    expect(ids({ ANTHROPIC_API_KEY: 'k' })).toEqual(['claude-opus-5-6']);
    expect(ids({ LLM_PROVIDER: 'google', LLM_MODELS: 'gemini-x', GOOGLE_API_KEY: '', ANTHROPIC_API_KEY: 'k' })).toEqual(['claude-opus-5-6']);
  });
  it('says what else other providers need', () => {
    expect(() => ids({ GROQ_API_KEY: 'k' })).toThrow('LLM_PROVIDER=groq and LLM_MODELS');
    expect(ids({ GROQ_API_KEY: 'k', LLM_PROVIDER: 'groq', LLM_MODELS: 'a, b' })).toEqual(['a', 'b']);
  });
});
