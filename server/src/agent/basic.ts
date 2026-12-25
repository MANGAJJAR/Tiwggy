import { fixTypo, foodWordsToLatin, hindiWord } from '../domain/words.ts';
import { searchTokens } from '../services/catalog.ts';
import type { CartView } from '../services/cart.ts';
import { withoutStatedLimits, type Language } from './understand.ts';

/**
 * Ordering without a language model, for when every model is down or out of quota.
 * It matches dish names and quantities and nothing else. Anything it is not sure about returns null, and the user
 * sees the outage message instead of a wrong order. All rules still apply: it uses the same tools as the model.
 */
export interface Wish { query: string; quantity: number }
export type Request = { kind: 'dishes'; wishes: Wish[]; spicy: boolean } | { kind: 'menu' } | { kind: 'usual' } | { kind: 'suggest' } | { kind: 'quantity'; quantity: number };

const HINDI = ([['एक', '1'], ['वन', '1'], ['दो', 'do'], ['टू', '2'], ['तीन', '3'], ['चार', '4'], ['पांच', '5'], ['पाँच', '5'], ['और', 'and'], ['या', 'or'], ['दे', 'de'], ['कर', 'kar'], ['मंगवा', 'mangwa'], ['मेनू', 'menu'], ['मेन्यू', 'menu']] as [string, string][])
  .map(([hindi, latin]): [RegExp, string] => [hindiWord(hindi), latin]);
/** "van" is how speech recognition writes an Indian "one". */
const NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, van: 1, wan: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, paanch: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
/** Changing, refusing, asking: these need a model. */
const NEEDS_A_MODEL = /\?|\b(no|not|without|don'?t|dont|remove|instead|swap|change|replace|cancel|less|hata|nahi|nahin|mat|bina|kam|does|is|are|what|which|why|how|when|where|track|status|kya|kaun|kitna|kahan|but|lekin)\b|नहीं|लेकिन|हटा|बदल|क्या|कौन|कितन|कहाँ|मत /iu;
/** Too vague to pick a dish by on their own. */
const WEAK = new Set(['veg', 'masala', 'butter', 'fried', 'indian', 'street', 'north', 'south', 'bowl', 'grilled']);

/** The dish and cuisine words in a message that point at something particular. */
export function namedFood(message: string, menuWords: Set<string>): { words: string[]; vague: boolean } {
  const words = searchTokens(message).filter((t) => menuWords.has(fixTypo(t, menuWords)));
  return { words, vague: words.every((t) => WEAK.has(t)) };
}

export function understandOrder(raw: string, menuWords: Set<string>, cartItems: number): Request | null {
  let message = ` ${foodWordsToLatin(raw.normalize('NFC')).toLowerCase()} `;
  for (const [hindi, latin] of HINDI) message = message.replace(hindi, latin);
  message = withoutStatedLimits(message);
  if (/\b(suggest|suggestions?|recommend|weather|mausam)\b|मौसम|सुझा/iu.test(message) && !/\b(not|don'?t|nahi)\b|नहीं/iu.test(message)) return { kind: 'suggest' };
  if (NEEDS_A_MODEL.test(message)) return null;

  const again = /^\s*(?:please\s+)?(?:make (?:it|that)|isko|ise)\s+(\w+)/u.exec(message)?.[1];
  if (again) {
    const quantity = NUMBERS[again] ?? Number(again);
    return cartItems === 1 && quantity >= 1 && quantity <= 20 ? { kind: 'quantity', quantity } : null;
  }

  const wishes: Wish[] = [];
  for (const part of message.split(/\band\b|\baur\b|\bplus\b|[,&+]/u)) {
    const options = part.split(/\bor\b|\bya\b|\//u).map((option) => readWish(option, menuWords)).filter((w) => w !== null);
    if (options[0]) wishes.push(options[0]); // "idli or dosa": either is fine, so take the first
  }
  if (wishes.length) return { kind: 'dishes', wishes, spicy: /\b(spicy|teekha|tikha|teekhi)\b/u.test(message) };
  if (/\bmenu\b/u.test(message)) return { kind: 'menu' };
  if (/\b(usual|hamesha)\b/u.test(message)) return { kind: 'usual' };
  return null;
}

function readWish(text: string, menuWords: Set<string>): Wish | null {
  const words = text.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  const isFood = (w: string) => searchTokens(w).some((t) => menuWords.has(fixTypo(t, menuWords)));
  const first = words.findIndex(isFood);
  if (first < 0) return null;
  const food = searchTokens(words.filter(isFood).join(' ')).map((t) => fixTypo(t, menuWords));
  if (food.every((t) => WEAK.has(t))) return null;
  const last = words.findLastIndex(isFood);
  const size = (w: string | undefined) => { const n = w === undefined ? NaN : NUMBERS[w] ?? Number(w); return Number.isInteger(n) && n >= 1 && n <= 20 ? n : null; };
  // "2 dosa", "two plates of dosa", "dosa 2", "dosa for two". Hindi "do" also means "give", so it counts only right before the dish.
  const gives = words[first - 1] === 'do' && /^(?:kar|de|mangwa|manga|bhej|dila|khila|la)$/.test(words[first - 2] ?? ''); // "de do dosa"
  const before = (gives ? null : size(words[first - 1])) ?? (/^(?:plates?|of|x)$/.test(words[first - 1] ?? '') ? size(words[first - 2]) ?? size(words[first - 3]) : null);
  const after = words[last + 1] === 'for' ? size(words[last + 2]) : words[last + 1] === 'do' ? null : /^\d+$/.test(words[last + 1] ?? '') ? size(words[last + 1]) : null;
  return { query: food.join(' '), quantity: before ?? after ?? 1 };
}

type Act = (tool: string, args?: unknown) => AsyncGenerator<any, { ok: boolean; body: any }>;
interface Context { cart: CartView; missing: string[]; city: string; language: Language; say: (key: 'intro' | 'nothing' | 'otherPlace' | 'menu' | 'notHere' | 'ideas', data?: Record<string, string>) => string }

/** Carries the request out through the tools. Returns the reply up to the preview question, or null to give up. */
export async function* basicTurn(request: Request, act: Act, ctx: Context): AsyncGenerator<any, { lines: string[]; preview: boolean } | null> {
  const { cart, say } = ctx;
  const lines = [say('intro')];
  if (ctx.missing.length) lines.push(say('notHere', { food: ctx.missing.join(', '), city: ctx.city }));

  if (request.kind === 'quantity') {
    const { ok } = yield* act('update_cart_item', { dish_id: cart.items[0]!.dish_id, quantity: request.quantity });
    return ok ? { lines, preview: true } : null;
  }

  if (request.kind === 'menu') {
    if (cart.restaurant) {
      const { ok, body } = yield* act('get_menu', { restaurant_id: cart.restaurant.restaurant_id });
      if (!ok) return null;
      lines.push(say('menu', { place: cart.restaurant.name, dishes: listDishes(body.dishes.filter((d: any) => d.allowed), 8) }));
    } else {
      const { ok, body } = yield* act('search_restaurants', { limit: 6 });
      if (!ok || !body.restaurants.length) return null;
      lines.push(say('menu', { place: ctx.city, dishes: listDishes(body.restaurants.flatMap((r: any) => r.dishes), 8) }));
    }
    return { lines, preview: false };
  }

  if (request.kind === 'suggest') {
    const { ok, body } = yield* act('get_suggestions');
    if (!ok || !body.ideas.length) return null;
    const ideas = body.ideas.slice(0, 3).map((i: any) => `${i.name} from ${i.restaurant}, ₹${i.price} (${i.reason})`).join('; ');
    return { lines: [say('ideas', { headline: body.headline, ideas })], preview: false };
  }

  if (request.kind === 'usual') {
    const { ok, body } = yield* act('get_usual_order');
    const usual = ok && body.usual.find((u: any) => u.available);
    if (!usual || (cart.restaurant && cart.restaurant.restaurant_id !== usual.restaurant_id)) return null;
    const added = yield* act('add_to_cart', { dish_id: usual.dish_id, quantity: usual.usual_quantity });
    return added.ok ? { lines, preview: true } : null;
  }

  // Look the dishes up first, then add: one order comes from one restaurant, so prefer a place that has them all.
  const found: { wish: Wish; restaurants: any[]; note: string }[] = [];
  for (const wish of request.wishes) {
    const { ok, body } = yield* act('search_restaurants', {
      query: wish.query, limit: 20, ...(request.spicy ? { min_spice: 3 } : {}),
      ...(cart.limits.max_total ? { max_price: Math.floor(cart.limits.max_total / wish.quantity) } : {}),
    });
    if (!ok) return null;
    found.push({ wish, restaurants: body.restaurants, note: body.note });
  }
  const available = found.filter((f) => f.restaurants.length);
  if (!available.length) {
    lines.push(say('nothing', { food: request.wishes.map((w) => w.query).join(', ') }));
    return { lines, preview: false };
  }
  const covers = (id: string) => available.filter((f) => f.restaurants.some((r) => r.restaurant_id === id)).length;
  const place = cart.restaurant?.restaurant_id
    ?? available.flatMap((f) => f.restaurants).toSorted((a, b) => covers(b.restaurant_id) - covers(a.restaurant_id))[0].restaurant_id; // stable: best match first
  if (!covers(place)) {
    lines.push(say('otherPlace', { place: cart.restaurant!.name, food: available.map((f) => f.wish.query).join(', ') }));
    return { lines, preview: false };
  }
  const left: string[] = [];
  let added = 0;
  for (const f of found) {
    const dish = f.restaurants.find((r) => r.restaurant_id === place)?.dishes[0];
    if (!dish) { left.push(f.wish.query); continue; }
    const res = yield* act('add_to_cart', { dish_id: dish.dish_id, quantity: f.wish.quantity });
    if (res.ok) added++; else left.push(f.wish.query);
  }
  if (left.length) lines.push(say('nothing', { food: left.join(', ') }));
  return { lines, preview: added > 0 };
}

const listDishes = (dishes: any[], max: number) => {
  const cheapest = new Map<string, number>();
  for (const d of dishes) { const name = d.name.replace(/ \(.*/, ''); cheapest.set(name, Math.min(d.price, cheapest.get(name) ?? Infinity)); }
  return [...cheapest].slice(0, max).map(([name, price]) => `${name} ₹${price}`).join(', ');
};
