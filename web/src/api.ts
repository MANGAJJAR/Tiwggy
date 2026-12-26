export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export interface Profile { diet: Diet; allergens: string[]; budget: number | null; city: string; address_line: string }
export interface Me { id: string; name: string; email: string | null; profile: Profile }
export interface CartItem { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: string; added_by: string | null }
export interface Cart {
  restaurant: { restaurant_id: string; name: string; cuisine: string } | null;
  items: CartItem[]; item_count: number; total: number; eta_minutes: number | null;
  limits: { diet: Diet; avoid_allergens: string[]; max_total: number | null };
  budget: number | null; over_budget: boolean; needs_second_confirmation: boolean;
}
export interface Preview { confirmation_id: string; cart: Cart; deliver_to: string; warnings: string[]; why?: { name: string; reasons: string[] }[]; checks?: { label: string; ok: boolean }[]; second?: boolean }
export interface Order {
  order_id: string; status: string; restaurant: string; total: number; deliver_to: string; eta_minutes: number;
  minutes_remaining: number; can_cancel: boolean; placed_at: string; items: { name: string; quantity: number }[];
}
export interface Trace { id: string; tool: string; args: unknown; ok: boolean; summary: string; ms: number; by: 'model' | 'guardrail'; running?: boolean }
export interface Entry { role: 'user' | 'assistant'; text: string; tools?: Trace[]; preview?: Preview; order?: Order; options?: OptionGroup[]; failed?: boolean }
export interface OptionDish { dish_id: string; name: string; price: number; veg_type: string; rating: number; spice_level: number | null; allergens: string[]; eta_minutes: number; restaurant: string }
export interface OptionGroup { title: string; by: 'restaurant' | 'cuisine'; restaurant_id: string | null; dishes: OptionDish[] }
export interface Idea { kind: string; title: string; reason: string; dish_id: string; name: string; price: number; veg_type: string; eta_minutes: number; restaurant_id: string; restaurant: string }
export interface Suggested { headline: string; weather: { temperature: number } | null; ideas: Idea[] }
export interface Approval { id: string; assistant: string; second: boolean; cart: Cart; deliver_to: string; checks: { label: string; ok: boolean }[] }
export interface Meta { cities: string[]; diets: Diet[]; genie: boolean; /** false where the host cannot keep a connection open: ask again every few seconds instead */ live: boolean; /** no shared database connected: requests can fail, and data is lost when the server goes to sleep */ temporary?: boolean }

export class ApiError extends Error {
  status: number;
  code: string;
  /** Whatever else the server sent with the refusal, such as a second confirmation id. */
  details: any;
  constructor(status: number, message: string, error?: any) { super(message); this.status = status; this.code = error?.code ?? ''; this.details = error ?? {}; }
}

/** Sent when the server no longer knows this session, so the page can go back to signing in. */
export const SESSION_ENDED = 'session-ended';
/** The server's refusal as an error. Its words about tokens are for programs; a person gets plainer ones. */
function refusal(status: number, error: any, fallback: string) {
  if (!error?.session_ended) return new ApiError(status, error?.message ?? fallback, error);
  window.dispatchEvent(new Event(SESSION_ENDED));
  return new ApiError(status, 'Your session has ended. Sign in again, or start a new guest session.', error);
}

export async function api<T = unknown>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => { throw new ApiError(0, 'Could not reach Twiggy. Check your connection and try again.'); });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw refusal(res.status, data?.error, 'Something went wrong. Try again.');
  return data as T;
}

/** A person's own AI key. It lives in this browser tab only, goes with each chat message, and is gone when the tab closes. */
export interface AiKey { provider: string; key: string; model: string }
const AI_KEY = 'ai-key';
export const savedAiKey = (): AiKey | null => JSON.parse(sessionStorage.getItem(AI_KEY) ?? 'null');
export const saveAiKey = (k: AiKey | null) => (k ? sessionStorage.setItem(AI_KEY, JSON.stringify(k)) : sessionStorage.removeItem(AI_KEY));
const aiHeaders = (k: AiKey | null): Record<string, string> => (k ? { 'X-AI-Provider': k.provider, 'X-AI-Key': k.key, 'X-AI-Model': k.model } : {});

/** Makes one tiny request with the key and says which model answered. */
export async function checkAiKey(k: AiKey): Promise<string> {
  const res = await fetch('/api/ai-key/check', { method: 'POST', headers: aiHeaders(k) }).catch(() => { throw new ApiError(0, 'Could not reach Twiggy. Check your connection and try again.'); });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.message ?? 'Could not check the key. Try again.');
  return data.model;
}

/** Reads the chat reply as it streams. */
export async function streamChat(message: string, onEvent: (event: any) => void) {
  const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', ...aiHeaders(savedAiKey()) }, body: JSON.stringify({ message }) });
  if (!res.ok) throw refusal(res.status, (await res.json().catch(() => null))?.error, 'Genie is not available right now.');
  await readEvents(res, onEvent);
}

/** Server-sent events from a POST, which EventSource cannot do. */
export async function readEvents(res: Response, onEvent: (event: any) => void) {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += value;
    const parts = buffer.split('\n\n');
    buffer = parts.pop()!;
    for (const p of parts) if (p.startsWith('data: ')) onEvent(JSON.parse(p.slice(6)));
  }
}

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
export const DIET_LABEL: Record<Diet, string> = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Vegetarian plus egg', nonveg: 'Everything' };
export const ALLERGENS: [string, string][] = [['peanut', 'Peanuts'], ['tree_nut', 'Tree nuts'], ['dairy', 'Dairy'], ['gluten', 'Gluten'], ['egg', 'Egg'], ['soy', 'Soy'], ['shellfish', 'Shellfish']];
