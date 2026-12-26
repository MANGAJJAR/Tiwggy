import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { APICallError, generateText, type LanguageModel } from 'ai';

/** `perMinute` is the provider's request quota (free tiers are tight); requests beyond it wait for a slot. */
export interface ModelChoice {
  id: string; model: LanguageModel; perMinute?: number;
  settings?: { temperature?: number; maxOutputTokens?: number; providerOptions?: Record<string, Record<string, string>> };
}

/** Every model is out of quota for longer than a person would wait. */
export class ModelsExhaustedError extends Error {
  readonly until: Date;
  constructor(until: Date) { super(`No language model has quota left until ${until.toISOString()}`); this.until = until; }
}
/** No key on this server and none brought along. Plainly worded orders still work. */
export class NoModelError extends Error {}

/** Waiting longer than this for a free model is worse than saying so. The evals, which nobody is watching, allow more. */
const longestWaitMs = () => Number(process.env.LLM_MAX_WAIT_SECONDS || 6) * 1000;

/** "Please retry in 5h46m3.7s" -> milliseconds. Daily limits say hours, per-minute limits say seconds. */
export function retryAfterMs(message: string): number {
  const m = /retry in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i.exec(message);
  const ms = m ? (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000 : 0;
  return ms || 2000;
}

/** Picks the first model that is free right now, or the one that frees up soonest. */
export function modelPool(models: ModelChoice[]) {
  const slots = models.map((choice) => ({ choice, sent: [] as number[], restingUntil: 0 }));
  type Slot = (typeof slots)[number];
  const freeAt = (s: Slot, now: number) => {
    s.sent = s.sent.filter((t) => t > now - 60_000);
    const full = s.choice.perMinute && s.sent.length >= s.choice.perMinute;
    return Math.max(s.restingUntil, full ? s.sent[0]! + 60_000 : 0);
  };
  return {
    async take(): Promise<{ choice: ModelChoice; waitedMs: number; rest: (ms: number) => void }> {
      if (!slots.length) throw new NoModelError('No language model is configured');
      const started = Date.now();
      for (;;) {
        const now = Date.now();
        const open = slots.find((s) => freeAt(s, now) <= now);
        if (open) {
          open.sent.push(now);
          return { choice: open.choice, waitedMs: now - started, rest: (ms) => { open.restingUntil = Date.now() + ms; } };
        }
        const next = Math.min(...slots.map((s) => freeAt(s, now)));
        if (next - now > longestWaitMs()) throw new ModelsExhaustedError(new Date(next));
        await new Promise((r) => setTimeout(r, Math.max(50, next - now)));
      }
    },
  };
}

/** How to reach each provider. `models` are tried in order; without any, the person has to name one. */
interface Provider { label: string; env: string; models: string[]; make: (apiKey: string) => (id: string) => LanguageModel; settings?: ModelChoice['settings'] }
const openAiLike = (name: string, baseURL: string) => (apiKey: string) => createOpenAICompatible({ name, baseURL, apiKey, includeUsage: true });
export const PROVIDERS = {
  google: {
    label: 'Gemini', env: 'GOOGLE_API_KEY', make: (apiKey) => createGoogle({ apiKey }), settings: { temperature: 0.2 },
    models: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-4-hydrogen', 'gemma-4-26b-a4b-it'],
  },
  // Current Claude models reject `temperature`; effort is the control, and low keeps a chat quick.
  anthropic: {
    label: 'Claude', env: 'ANTHROPIC_API_KEY', models: ['claude-opus-5-6'], make: (apiKey) => createAnthropic({ apiKey }),
    settings: { maxOutputTokens: 16_000, providerOptions: { anthropic: { effort: 'low' } } },
  },
  openai: { label: 'OpenAI', env: 'OPENAI_API_KEY', models: [], make: openAiLike('openai', 'https://api.openai.com/v1') },
  groq: { label: 'Groq', env: 'GROQ_API_KEY', models: [], make: openAiLike('groq', 'https://api.groq.com/openai/v1'), settings: { temperature: 0.2 } },
  openrouter: { label: 'OpenRouter', env: 'OPENROUTER_API_KEY', models: [], make: openAiLike('openrouter', 'https://openrouter.ai/api/v1') },
  custom: { label: 'Custom', env: 'LLM_API_KEY', models: [], make: openAiLike('custom', process.env.LLM_BASE_URL ?? '') },
} satisfies Record<string, Provider>;
export type ProviderName = keyof typeof PROVIDERS;

export function modelsFor(provider: ProviderName, apiKey: string, names: string[] = [], perMinute?: number): ModelChoice[] {
  const p: Provider = PROVIDERS[provider];
  const make = p.make(apiKey);
  return (names.length ? names : p.models).map((id) => ({ id, model: make(id), perMinute, settings: p.settings }));
}

/**
 * One key in the environment is enough: LLM_PROVIDER wins if its key is set, otherwise the first provider that has a key.
 * LLM_MODELS belongs to LLM_PROVIDER, so it is ignored when another provider takes over.
 */
export function modelsFromEnv(env: NodeJS.ProcessEnv = process.env): ModelChoice[] {
  const wanted = (env.LLM_PROVIDER || 'google') as ProviderName;
  if (!PROVIDERS[wanted]) throw new Error(`Unknown LLM_PROVIDER "${wanted}". Use ${Object.keys(PROVIDERS).join(', ')}.`);
  const provider = env[PROVIDERS[wanted].env] ? wanted : (Object.keys(PROVIDERS) as ProviderName[]).find((p) => env[PROVIDERS[p].env]);
  if (!provider) return [];
  const named = (env.LLM_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const names = provider === wanted || !env.LLM_PROVIDER ? named : [];
  if (!names.length && !PROVIDERS[provider].models.length) throw new Error(`Set LLM_PROVIDER=${provider} and LLM_MODELS to the ${PROVIDERS[provider].label} model to use.`);
  return modelsFor(provider, env[PROVIDERS[provider].env]!, names, Number(env.LLM_REQUESTS_PER_MINUTE) || undefined);
}

/** The key itself is the problem, so trying again or trying another model cannot help. */
export class KeyProblemError extends Error {}

/** What is wrong with the key, in words for the person who pasted it, or null when the key is not the problem. */
export function keyProblem(err: unknown): string | null {
  const status = APICallError.isInstance(err) ? err.statusCode : undefined;
  const text = `${err instanceof Error ? err.message : err} ${APICallError.isInstance(err) ? err.responseBody ?? '' : ''}`;
  if (status === 402 || /credit balance is too low|insufficient_quota/i.test(text)) return 'This AI key has no credit left. Add credit with the provider, or use another key.';
  if (status === 401 || status === 403 || /api key not valid|API_KEY_INVALID|invalid x-api-key|incorrect api key/i.test(text)) return 'The AI provider did not accept this key. Check that you copied all of it and chose the right provider.';
  return null;
}

/** One tiny request, so a wrong key or model name shows up when it is entered and not in the middle of an order. */
export async function checkModels(models: ModelChoice[]): Promise<{ model: string }> {
  let last = '';
  for (const { id, model, settings } of models) {
    try {
      await generateText({ model, prompt: 'Reply with the word ok.', maxRetries: 0, abortSignal: AbortSignal.timeout(20_000), ...settings });
      return { model: id };
    } catch (err) {
      const problem = keyProblem(err);
      if (problem) throw new KeyProblemError(problem);
      const status = APICallError.isInstance(err) ? err.statusCode : undefined;
      last = status === 404 ? `This key cannot use a model called "${id}". Check the model name.`
        : status === 429 ? 'The key works, but it has reached its usage limit. Try again later or use another key.'
          : status === 400 ? `The provider refused the request for "${id}". Check the model name.`
            : 'The AI provider did not answer. Try again in a minute.';
    }
  }
  throw new KeyProblemError(last || 'Enter the name of the model to use.');
}
