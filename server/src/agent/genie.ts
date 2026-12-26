import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { dynamicTool, jsonSchema, streamText, type ModelMessage, type ToolSet } from 'ai';
import type { Db } from '../db.ts';
import type { User } from '../services/auth.ts';
import type { CartView } from '../services/cart.ts';
import { searchTokens } from '../services/catalog.ts';
import { keyProblem, KeyProblemError, modelPool, ModelsExhaustedError, retryAfterMs, type ModelChoice } from './model.ts';
import { basicTurn, namedFood, understandOrder } from './basic.ts';
import { foodFacts } from './facts.ts';
import { BROWSING, stateBlock, SYSTEM } from './prompt.ts';
import { basicLine, everyDish, moreFrom, orderPlaced, previewAgain, secondYes } from './replies.ts';
import { addCandidates, toOptions, type Candidate, type OptionGroup } from './options.ts';
import { asksToPlace, isPlainYes, mayRaiseLimit, refersBack, replyLanguage, statedLimits, wantsEverything, wantsMoreHere, wantsOptions, wantsSuggestion, wantsPreview } from './understand.ts';

export interface ToolTrace { id: string; tool: string; args: unknown; ok: boolean; summary: string; ms: number; by: 'model' | 'guardrail' }
export type GenieEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool-start'; id: string; tool: string; args: unknown }
  | { type: 'tool-end'; trace: ToolTrace; result?: unknown }
  | { type: 'options'; options: OptionGroup[] }
  | { type: 'done'; stats: TurnStats }
  | { type: 'error'; message: string };
export interface TurnStats { model: string; modelCalls: number; toolCalls: number; inputTokens: number; cachedTokens: number; outputTokens: number; queuedMs: number; ms: number }
export interface TranscriptEntry { role: 'user' | 'assistant'; text: string; tools?: ToolTrace[]; preview?: unknown; order?: unknown; /** dishes to add with a button */ options?: OptionGroup[]; /** the model went down before the reply was finished */ failed?: true }

interface Conversation { turn: number; messages: ModelMessage[]; transcript: TranscriptEntry[]; previews: Record<string, number> }

const MAX_STEPS = 10;
const KEEP_USER_TURNS = 8;
/** A model that has not started answering by now is treated as down. */
const FIRST_TOKEN_MS = 8_000;
const MAX_ATTEMPTS = 6;
/** After this long without an answer, stop trying more models: people are waiting. */
const giveUpMs = () => Number(process.env.LLM_GIVE_UP_SECONDS || 12) * 1000;

export class ChatBusyError extends Error {}
export { KeyProblemError, ModelsExhaustedError };

export function createGenie(db: Db, opts: { mcpUrl: string; models: ModelChoice[] }) {
  const busy = new Set<string>();
  const facts = foodFacts(db);
  const sharedPool = modelPool(opts.models);

  async function loadConversation(userId: string): Promise<Conversation> {
    const { rows } = await db.query<Conversation>('select turn, messages, transcript, previews from conversations where user_id = $1', [userId]);
    return rows[0] ?? { turn: 0, messages: [], transcript: [], previews: {} };
  }
  async function save(userId: string, c: Conversation) {
    await db.query(
      `insert into conversations (user_id, turn, messages, transcript, previews) values ($1,$2,$3,$4,$5)
       on conflict (user_id) do update set turn = excluded.turn, messages = excluded.messages,
         transcript = excluded.transcript, previews = excluded.previews, updated_at = now()`,
      [userId, c.turn, JSON.stringify(trim(c.messages)), JSON.stringify(c.transcript.slice(-60)), JSON.stringify(c.previews)]);
  }

  async function* turn(user: User, token: string, message: string, signal?: AbortSignal, ownModels?: ModelChoice[]): AsyncGenerator<GenieEvent> {
    // Someone who brings a key uses only that key, for this turn. Nothing about it is stored.
    const pool = ownModels ? modelPool(ownModels) : sharedPool;
    if (busy.has(user.id)) throw new ChatBusyError('Genie is still answering your last message.');
    busy.add(user.id);
    const started = Date.now();
    // Genie is an ordinary MCP client: same endpoint, same token check, same tools as Claude or Cursor.
    const mcp = new Client({ name: 'genie', version: '1.0.0' });
    try {
      await mcp.connect(new StreamableHTTPClientTransport(new URL(opts.mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
      const convo = await loadConversation(user.id);
      convo.turn++;

      const traces: ToolTrace[] = [];
      const searches: any[] = []; // results of searches made by code, which are not in the model's history
      const entry: TranscriptEntry = { role: 'assistant', text: '', tools: traces };
      const stats: TurnStats = { model: (ownModels ?? opts.models)[0]?.id ?? 'none', modelCalls: 0, toolCalls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, queuedMs: 0, ms: 0 };

      const candidates: Candidate[] = []; // every dish the tools returned this turn, for the cards with Add to cart
      const everything = wantsEverything(message);
      const browsing = everything || wantsOptions(message);
      const saidYes = isPlainYes(message);
      const lastReply = convo.transcript.findLast((e) => e.role === 'assistant')?.text ?? '';
      const lastPreview = convo.transcript.findLast((e) => e.preview)?.preview;
      const pending = Object.entries(convo.previews).find(([, shownIn]) => shownIn === convo.turn - 1)?.[0] ?? null;

      const call = async (id: string, tool: string, args: any, by: ToolTrace['by']) => {
        const t0 = Date.now();
        let body: any;
        let ok: boolean;
        const run = async (name: string, input: any) => {
          const res = await mcp.callTool({ name, arguments: input ?? {} });
          return { ok: !res.isError, body: (res.structuredContent ?? parse((res.content as any[])?.[0]?.text)) as any };
        };
        // A cuisine the user never mentioned is the model's guess ("jain food" is not a wish for North Indian), and it hides dishes that fit.
        if (by === 'model' && tool === 'search_restaurants' && args?.cuisine) {
          const recent = [...userMessages(convo.messages).slice(-3), message];
          if (!searchTokens(args.cuisine).some((t) => recent.some((m) => searchTokens(m).includes(t)))) {
            // "dosa options" searched as "South Indian": look for what they named. "Show me other options" refers to an earlier message.
            const menuWords = await facts.words(user.profile.city);
            const named = (browsing ? recent.toReversed() : [message]).map((m) => namedFood(m, menuWords)).find((n) => !n.vague);
            args = { ...args, cuisine: undefined, query: args.query || named?.words.join(' ') };
          }
        }
        const gate = tool === 'place_order' ? consentGate(convo, String(args?.confirmation_id ?? ''), saidYes) : null;
        // The model may tighten a limit, but a maximum the user set is only raised or dropped when the user says so.
        const before = by === 'model' && ((tool === 'set_order_limits' && args?.max_total !== undefined) || tool === 'clear_cart') ? (await run('view_cart', {})).body.limits as CartView['limits'] : null;
        const raises = tool === 'set_order_limits' && before?.max_total && (args.max_total === 0 || args.max_total > before.max_total);
        if (gate) {
          ok = false;
          body = { error: { code: 'USER_CONSENT_REQUIRED', message: gate } };
        } else if (browsing && by === 'model' && ['add_to_cart', 'update_cart_item', 'clear_cart', 'preview_order'].includes(tool)) {
          ok = false;
          body = { error: { code: 'USER_IS_CHOOSING', message: 'The user asked to see options and will add dishes themselves with the buttons the app shows. Just say what you found.' } };
        } else if (raises && !mayRaiseLimit(message, args.max_total, lastReply)) {
          ok = false;
          body = { error: { code: 'LIMIT_NEEDS_USER', message: `The user set a limit of ₹${before!.max_total} and has not clearly allowed more. Ask them for a new amount, or offer something within the limit.` } };
        } else {
          ({ ok, body } = await run(tool, args));
          // Emptying the cart to try something else must not quietly drop what the user asked for.
          if (tool === 'clear_cart' && ok && before) {
            ({ body } = await run('set_order_limits', { diet: before.diet, avoid_allergens: before.avoid_allergens, ...(before.max_total ? { max_total: before.max_total } : {}) }));
          }
        }
        // Every confirmation id is stamped with the turn it was shown in; the gate reads this.
        const issued = body?.confirmation_id ?? body?.error?.confirmation_id;
        if (issued) convo.previews = { [issued]: convo.turn };
        if (tool === 'search_restaurants' && ok) searches.push(body);
        if (ok) addCandidates(candidates, tool, body);
        if (tool === 'preview_order' && ok) entry.preview = { ...body, why: whyPicked(history, searches, body.cart.items) };
        if (body?.error?.code === 'SECOND_CONFIRMATION_REQUIRED') entry.preview = { ...((entry.preview ?? lastPreview) as object), confirmation_id: issued, second: true, total: body.error.total };
        if (tool === 'place_order' && ok) { entry.order = body; convo.previews = {}; delete entry.preview; }
        const trace: ToolTrace = { id, tool, args, ok, summary: summarize(tool, body, ok), ms: Date.now() - t0, by };
        traces.push(trace);
        return { trace, body };
      };
      /** A call made by the code, not the model. It shows in the chat like any other. */
      async function* act(tool: string, args: unknown = {}) {
        const id = `auto-${convo.turn}-${traces.length}`;
        yield { type: 'tool-start' as const, id, tool, args };
        const { trace, body } = await call(id, tool, args, 'guardrail');
        yield { type: 'tool-end' as const, trace, ...(tool === 'set_order_limits' ? {} : { result: entry.order ?? entry.preview }) };
        return { ok: trace.ok, body };
      }
      const issuedNow = () => Object.values(convo.previews).includes(convo.turn);

      // Limits stated in plain words are locked in by code before the model sees the message.
      const limits = statedLimits(message);
      if (Object.keys(limits).length) {
        yield* act('set_order_limits', limits);
      }

      const language = replyLanguage([...userMessages(convo.messages), message]);
      const history: ModelMessage[] = [...convo.messages, { role: 'user', content: message }];
      const remember = () => {
        convo.messages = withoutReasoning(history);
        convo.transcript.push({ role: 'user', text: message }, entry);
        return save(user.id, convo);
      };
      const notes: string[] = [];
      const missing = await facts.notSold(message, user.profile.city);
      if (missing.length) notes.push(`Not sold in ${user.profile.city}: ${missing.join(', ')}`);

      // A yes to the preview on screen is carried out by code. No model has to agree, be awake or be in quota.
      let fixedReply = '';
      if (saidYes && pending) {
        const { ok, body } = yield* act('place_order', { confirmation_id: pending });
        stats.toolCalls++;
        const code = body?.error?.code;
        if (ok) fixedReply = orderPlaced(body, language);
        else if (code === 'SECOND_CONFIRMATION_REQUIRED') fixedReply = secondYes(body.error.total, language);
        else if (code === 'CART_CHANGED' || code === 'CONFIRMATION_EXPIRED') {
          const again = yield* act('preview_order');
          if (again.ok) fixedReply = previewAgain(code === 'CART_CHANGED' ? 'changed' : 'expired', again.body.cart, language);
          else notes.push(`The order was NOT placed: ${again.body?.error?.message}`);
        } else notes.push(`The order was NOT placed: ${body?.error?.message}`);
      }

      const cart = (await mcp.callTool({ name: 'view_cart', arguments: {} })).structuredContent as unknown as CartView;
      const nothingToReferTo = refersBack(message) && !cart.items.length && !convo.messages.length;
      if (nothingToReferTo) notes.push('The user refers to something, but there is no cart and no earlier message. Tools are off this turn: ask one short question about what they would like.');
      // A yes after a failed reply could mean the old order or the unanswered request: show the cart first, then take the yes.
      const unsureYes = saidYes && !pending && convo.transcript.at(-1)?.failed;
      if (cart.items.length && !fixedReply && (wantsPreview(message) || unsureYes)) {
        const { ok, body } = yield* act('preview_order');
        if (ok) fixedReply = previewAgain('asked', body.cart, language);
        else notes.push(`The preview was refused: ${body?.error?.message}`);
      }
      const moreHere = Boolean(cart.restaurant) && wantsMoreHere(message);
      if (moreHere && !fixedReply) {
        const { ok } = yield* act('get_menu', { restaurant_id: cart.restaurant!.restaurant_id });
        const options = toOptions(candidates, { without: cart.items.map((i) => i.dish_id) });
        if (ok && options.length) {
          fixedReply = moreFrom(cart.restaurant!.name, language);
          entry.options = options;
          yield { type: 'options', options };
        }
      }
      // "What dishes do you have?" is a question for the menus, not for a model: code answers it, whole and at once.
      if (everything && !moreHere && !fixedReply) {
        const named = namedFood(message, await facts.words(user.profile.city));
        if (named.vague) {
          const { ok, body } = yield* act('list_dishes', named.words.length ? { query: named.words.join(' ') } : {});
          if (ok && body.total) {
            fixedReply = everyDish(body.total, user.profile.city, language);
            entry.options = toOptions(candidates, { without: [] });
            yield { type: 'options', options: entry.options };
          }
        }
      }
      if (fixedReply) {
        entry.text = fixedReply;
        yield { type: 'text', delta: fixedReply };
        history.push({ role: 'assistant', content: fixedReply });
        await remember();
        stats.ms = Date.now() - started;
        yield { type: 'done', stats };
        return;
      }

      const tools: ToolSet = {};
      if (!nothingToReferTo) {
        for (const t of (await mcp.listTools()).tools) {
          // No `execute`: the loop below runs calls one at a time, so "add, then preview" stays in order.
          if (t.name === 'get_suggestions' && !wantsSuggestion(message)) continue;
          tools[t.name] = dynamicTool({ description: t.description!, inputSchema: jsonSchema(t.inputSchema as any) }) as any;
        }
      }

      const offers = pending ? [] : lastOffers(convo.messages);
      if (offers.length) notes.push(`Your last offers: ${offers.map((o, n) => `${n + 1}. ${o.name} [${o.dish_id}] from ${o.restaurant}, ₹${o.price}`).join('; ')}`);

      const instructions = `${SYSTEM}${browsing ? BROWSING : ''}\n\n${stateBlock(user, cart, { pending, notes, language })}`;

      const withoutModel = async function* (gap: string): AsyncGenerator<GenieEvent, boolean> {
        const say = basicLine(language);
        const asked = browsing ? understandOrder(message.replace(/\b(?:what|which|kya)\b/giu, ' '), await facts.words(user.profile.city), 0) : null;
        if (browsing && asked?.kind !== 'menu') {
          const queries = asked?.kind === 'dishes' ? asked.wishes.map((w) => w.query) : [''];
          for (const query of queries) yield* act('search_restaurants', { ...(query ? { query } : {}), ...(cart.limits.max_total ? { max_price: cart.limits.max_total } : {}) });
          const text = gap + (candidates.length ? say('options') : say('nothing', { food: queries.filter(Boolean).join(', ') || message }));
          entry.text += text;
          yield { type: 'text', delta: text };
          history.push({ role: 'assistant', content: text.trim() });
          return true;
        }
        const changed = traces.some((t) => t.ok && ['add_to_cart', 'update_cart_item'].includes(t.tool));
        let result: { lines: string[]; preview: boolean } | null = { lines: [], preview: true }; // the model had already filled the cart
        if (!changed) {
          const request = understandOrder(message, await facts.words(user.profile.city), cart.items.length);
          if (request) result = yield* basicTurn(request, act, { cart, missing, city: user.profile.city, language, say });
          else if (missing.length) result = { lines: [say('intro'), say('notHere', { food: missing.join(', '), city: user.profile.city })], preview: false };
          else return false;
        }
        if (!result) return false;
        if (result.preview) {
          const { ok, body } = yield* act('preview_order');
          if (!ok) return false;
          result.lines.push(previewAgain('asked', body.cart, language));
        }
        const text = gap + result.lines.join(' ');
        entry.text += text;
        yield { type: 'text', delta: text };
        history.push({ role: 'assistant', content: text.trim() });
        return true;
      };

      const partial = { text: '' }; // what this step has already put on screen, in case it breaks off
      for (let step = 0; step < MAX_STEPS; step++) {
        let reply;
        try {
          partial.text = '';
          reply = yield* oneStep(pool, partial, instructions, history, step === MAX_STEPS - 1 ? {} : tools, stats, signal, issuedNow() ? 2 : MAX_ATTEMPTS);
        } catch (err) {
          if (partial.text) entry.text += (entry.text ? '\n\n' : '') + partial.text;
          // Only the closing sentence is missing: the new preview is on screen, so code writes the sentence.
          const shown = entry.preview as { cart: CartView; second?: boolean } | undefined;
          if (issuedNow() && shown && !shown.second && !signal?.aborted) {
            const text = (entry.text ? '\n\n' : '') + previewAgain('asked', shown.cart, language);
            entry.text += text;
            yield { type: 'text', delta: text };
            history.push({ role: 'assistant', content: text.trim() });
            break;
          }
          // No model at all: code can still take a plainly worded order. A wrong key is different: the person must hear about it.
          if (!signal?.aborted && !(err instanceof KeyProblemError) && process.env.GENIE_BASIC_MODE !== 'off') {
            const done = yield* withoutModel(entry.text ? '\n\n' : '');
            if (done) break;
          }
          // The cart may already have changed, so the next turn must know what happened in this one.
          history.push({ role: 'assistant', content: '(I was interrupted here and could not finish my reply.)' });
          // The unanswered message may have asked for something else, so an older preview must not stay ready to order.
          if (!issuedNow()) convo.previews = {};
          entry.failed = true;
          await remember();
          throw err;
        }
        entry.text += (entry.text && reply.text ? '\n\n' : '') + reply.text;
        history.push(...reply.messages);
        if (!reply.calls.length) break;
        const results: any[] = [];
        for (const c of reply.calls) {
          yield { type: 'tool-start', id: c.id, tool: c.name, args: c.input };
          const { trace, body } = await call(c.id, c.name, c.input, 'model');
          stats.toolCalls++;
          results.push({ type: 'tool-result', toolCallId: c.id, toolName: c.name, output: { type: 'json', value: body ?? null } });
          yield { type: 'tool-end', trace, ...(['preview_order', 'place_order'].includes(c.name) ? { result: entry.order ?? entry.preview } : {}) };
        }
        history.push({ role: 'tool', content: results });
      }

      if (!entry.text.trim()) {
        entry.text = 'Sorry, I lost my train of thought. Could you say that again?';
        yield { type: 'text', delta: entry.text };
      }
      // Every dish it found can be added with a tap, whether or not Genie picked one.
      const inCart = (entry.preview as { cart: CartView } | undefined)?.cart;
      const options = toOptions(candidates, { first: cart.restaurant?.restaurant_id ?? inCart?.restaurant?.restaurant_id, without: inCart?.items.map((i) => i.dish_id) ?? [] });
      if (options.length && !entry.order) {
        entry.options = options;
        yield { type: 'options', options };
      }
      // Whenever Genie asks for a yes, a live preview must be on screen for that yes to count.
      const yesRefused = traces.some((t) => t.tool === 'place_order' && !t.ok);
      if (!entry.order && !issuedNow() && (yesRefused || asksToPlace(entry.text))) {
        const now = (await mcp.callTool({ name: 'view_cart', arguments: {} })).structuredContent as unknown as CartView;
        if (now.items.length) yield* act('preview_order');
      }
      await remember();
      stats.ms = Date.now() - started - stats.queuedMs;
      yield { type: 'done', stats };
    } finally {
      busy.delete(user.id);
      await mcp.close().catch(() => {});
    }
  }

  /** One model call. No tool has run yet when it fails, so trying again or moving to the next model is always safe. */
  async function* oneStep(pool: ReturnType<typeof modelPool>, partial: { text: string }, instructions: string, messages: ModelMessage[], tools: ToolSet, stats: TurnStats, signal?: AbortSignal, attempts = MAX_ATTEMPTS) {
    let lastError: unknown;
    const started = Date.now();
    for (let attempt = 0; attempt < attempts && (!lastError || Date.now() - started < giveUpMs()); attempt++) {
      const { choice, waitedMs, rest } = await pool.take();
      stats.queuedMs += waitedMs;
      let text = '';
      const calls: { id: string; name: string; input: any }[] = [];
      const stall = new AbortController();
      const timer = setTimeout(() => stall.abort(new Error('no answer in time')), FIRST_TOKEN_MS);
      try {
        const result = streamText({
          model: choice.model, instructions, messages, tools, maxRetries: 0, ...choice.settings,
          abortSignal: AbortSignal.any([stall.signal, ...(signal ? [signal] : [])]), onError: () => {},
        });
        for await (const part of result.stream) {
          if (part.type === 'text-delta' || part.type === 'tool-call' || part.type === 'reasoning-delta') clearTimeout(timer);
          if (part.type === 'text-delta') { text += part.text; partial.text = text; yield { type: 'text' as const, delta: part.text }; }
          else if (part.type === 'tool-call' && !part.invalid) calls.push({ id: part.toolCallId, name: part.toolName, input: part.input });
          else if (part.type === 'error') throw part.error;
          else if (part.type === 'abort') throw stall.signal.reason ?? new Error('aborted');
        }
        const usage = await result.usage;
        stats.model = choice.id;
        stats.modelCalls++;
        stats.inputTokens += usage.inputTokens ?? 0;
        stats.cachedTokens += usage.inputTokenDetails?.cacheReadTokens ?? 0;
        stats.outputTokens += usage.outputTokens ?? 0;
        return { text, calls, messages: await result.responseMessages as ModelMessage[] };
      } catch (err) {
        lastError = err;
        if (signal?.aborted || text) break; // text already on screen: a second try would repeat it
        const problem = keyProblem(err);
        if (problem) throw new KeyProblemError(problem);
        const message = err instanceof Error ? err.message : String(err);
        console.error(`Model ${choice.id} failed, trying again: ${message.split('\n')[0]!.slice(0, 160)}`);
        rest(stall.signal.aborted ? 60_000 : retryAfterMs(message)); // a model that stalled once usually stalls again
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }

  return {
    ready: opts.models.length > 0,
    turn,
    history: async (userId: string) => (await loadConversation(userId)).transcript,
    reset: async (userId: string) => void (await db.query('delete from conversations where user_id = $1', [userId])),
  };
}
export type Genie = ReturnType<typeof createGenie>;

/**
 * The agent cannot approve its own order. place_order goes through only if the id was shown
 * in the previous turn and the user's message now is a plain yes. Returns why not, or null.
 */
function consentGate(convo: Conversation, confirmationId: string, saidYes: boolean): string | null {
  const shownIn = convo.previews[confirmationId];
  if (shownIn === undefined) return 'Unknown confirmation_id. Call preview_order, show the preview and ask for a yes.';
  if (shownIn === convo.turn) return 'The user has not seen this preview yet. Show it and ask for a yes. Do not call place_order again this turn.';
  if (shownIn !== convo.turn - 1 || !saidYes) return 'Not a clear yes to the latest preview. Twiggy is showing a fresh preview now. Ask them to tap Place order or simply say yes.';
  return null;
}

const parse = (text: string | undefined) => {
  try { return JSON.parse(text ?? 'null'); } catch { return { error: { code: 'TOOL_ERROR', message: text } }; }
};

interface Offer { dish_id: string; name: string; price: number; restaurant: string }
/**
 * The dishes Genie named in its last message, in the order it named them, with their ids.
 * A list from a tool has its own order, so "the first one" must be read from what the user actually saw.
 */
export function lastOffers(messages: ModelMessage[]): Offer[] {
  const turn = messages.slice(messages.findLastIndex((m) => m.role === 'user') + 1);
  const text = turn.flatMap((m) => (m.role !== 'assistant' ? [] : typeof m.content === 'string' ? [m.content] : m.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])))).join('\n');
  const listed: Offer[] = [];
  for (const m of turn) {
    if (m.role !== 'tool') continue;
    for (const p of m.content) {
      if (p.type !== 'tool-result' || p.output.type !== 'json') continue;
      const v = p.output.value as any;
      if (p.toolName === 'search_restaurants') {
        for (const a of v?.alternatives ?? []) listed.push(a);
        for (const r of v?.restaurants ?? []) for (const d of r.dishes) listed.push({ ...d, restaurant: r.name });
      } else if (p.toolName === 'get_suggestions') for (const d of v?.ideas ?? []) listed.push(d);
      else if (p.toolName === 'get_menu') for (const d of v?.dishes ?? []) if (d.allowed) listed.push({ ...d, restaurant: v.restaurant.name });
    }
  }
  // Several places sell "Masala Dosa": the restaurant and price in the text decide which one was meant.
  const fit = (o: Offer) => (text.includes(o.restaurant) ? 2 : 0) + (new RegExp(`₹\\s?${o.price.toLocaleString('en-IN')}(?!\\d)|₹\\s?${o.price}(?!\\d)`).test(text) ? 1 : 0);
  const named: { from: number; to: number; offer: Offer }[] = [];
  for (const offer of listed) {
    // "Medu Vada" may stand for "Medu Vada (Large)", but only when restaurant and price both say so.
    const short = offer.name.replace(/ \(.*/, '');
    const name = text.includes(offer.name) ? offer.name : fit(offer) === 3 ? short : null;
    const from = name === null || fit(offer) === 0 ? -1 : text.indexOf(name);
    if (from >= 0) named.push({ from, to: from + name!.length, offer });
  }
  // One dish per place in the text: the longest name wins ("Mysore Masala Dosa" is not "Masala Dosa"), then the better fit.
  const best = named.filter((a, i) => !named.some((b, j) => i !== j && b.from <= a.from && b.to >= a.to
    && (b.to - b.from > a.to - a.from || fit(b.offer) > fit(a.offer) || (fit(b.offer) === fit(a.offer) && j < i))));
  return best.sort((a, b) => a.from - b.from).map((x) => x.offer).slice(0, 5);
}

/** The reasons search gave for the dishes now in the cart. They come from the tool, not from what the model says about its choice. */
function whyPicked(history: ModelMessage[], searches: any[], items: { dish_id: string; name: string }[]) {
  const reasons = new Map<string, string[]>();
  const read = (result: any) => { for (const r of result?.restaurants ?? []) for (const d of r.dishes) if (d.highlights) reasons.set(d.dish_id, d.highlights); };
  for (const m of history) {
    if (m.role !== 'tool') continue;
    for (const part of m.content) {
      if (part.type !== 'tool-result' || part.toolName !== 'search_restaurants' || part.output.type !== 'json') continue;
      read(part.output.value);
    }
  }
  searches.forEach(read);
  return items.flatMap((i) => (reasons.has(i.dish_id) ? [{ name: i.name, reasons: reasons.get(i.dish_id)! }] : []));
}

const userMessages = (messages: ModelMessage[]) => messages.flatMap((m) => (m.role === 'user' && typeof m.content === 'string' ? [m.content] : []));

/** Reasoning is only valid inside the turn that produced it: the instructions change every turn, and Claude rejects it afterwards. */
function withoutReasoning(messages: ModelMessage[]): ModelMessage[] {
  return messages.flatMap((m): ModelMessage[] => {
    if (m.role !== 'assistant' || typeof m.content === 'string') return [m];
    const content = m.content.filter((part) => part.type !== 'reasoning');
    return content.length ? [{ ...m, content }] : [];
  });
}

/** Keeps whole user turns, so a tool result is never separated from its call. */
function trim(messages: ModelMessage[]) {
  const starts = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []));
  return messages.slice(starts.at(-KEEP_USER_TURNS) ?? 0);
}

const SHORT: Record<string, string> = {
  SECOND_CONFIRMATION_REQUIRED: 'Above ₹2,000, so it needs a second yes', CART_CHANGED: 'Your cart changed after the preview, so nothing was ordered',
  USER_IS_CHOOSING: 'You are choosing, so nothing was added',
  LIMIT_NEEDS_USER: 'Only you can raise your limit',
  CONFIRMATION_EXPIRED: 'The preview had expired, so nothing was ordered', USER_CONSENT_REQUIRED: 'Waiting for a clear yes',
};
/** Tool messages also carry advice for the model ("Tell the user why"). People reading the trace do not need it. */
const forPeople = (text: string) => text.split(/(?<=[.!?])\s+/).filter((s) => !/^(?:Tell|Call|Use|Ask|Offer|Choose|To order|Only after|Point|Show)\b/.test(s)).join(' ')
  .replace(/\bthis user\b|\bthe user\b/g, 'you').replace(/\byou's\b/g, 'your') || text;

/** One readable line per call for the trace in the chat. */
function summarize(tool: string, body: any, ok: boolean): string {
  if (!ok) return SHORT[body?.error?.code] ?? forPeople(body?.error?.message ?? 'Failed');
  const cartLine = (c: any) => (c.items.length ? `${c.item_count} item${c.item_count === 1 ? '' : 's'}, ₹${c.total}` : 'Cart is empty');
  switch (tool) {
    case 'search_restaurants': return forPeople(body.note);
    case 'get_menu': return `${body.restaurant.name}: ${body.dishes.filter((d: any) => d.allowed).length} of ${body.dishes.length} dishes suit you`;
    case 'preview_order': return `₹${body.cart.total}, about ${body.cart.eta_minutes} min. Waiting for your yes`;
    case 'place_order': return `Order placed, ₹${body.total}`;
    case 'track_order': case 'cancel_order': return `${body.restaurant}: ${body.status.toLowerCase().replaceAll('_', ' ')}`;
    case 'list_dishes': return `${body.total} kinds of dishes suit you`;
    case 'get_suggestions': return `${body.headline}: ${body.ideas.map((i: any) => i.name).join(', ')}`;
    case 'get_usual_order': return body.usual.length ? body.usual.map((u: any) => u.name).join(', ') : 'No past orders yet';
    case 'set_order_limits': {
      const l = body.limits;
      return [`${l.diet} diet`, l.avoid_allergens.length && `no ${l.avoid_allergens.join(', ').replaceAll('_', ' ')}`, l.max_total && `total up to ₹${l.max_total}`].filter(Boolean).join('; ');
    }
    default: return cartLine(body);
  }
}
