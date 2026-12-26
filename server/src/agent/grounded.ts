import type { ModelMessage } from 'ai';
import { config } from '../config.ts';
import type { FoodFacts } from './facts.ts';

/**
 * Genie's words, checked against the tools before anyone reads them. A model can skip the search and offer food that does
 * not exist: on the live site one offered "nut laddu from Urban Platter for ₹249", a dish, a restaurant and a price that
 * nobody has. The prompt forbids it, which is not the same as preventing it.
 */
export interface MadeUp { sentence: string; why: string }

const NUMBER = String.raw`(\d{1,2}(?:,\d{2})*,\d{3}(?!\d)|\d{1,3}(?:,\d{3})+(?!\d)|\d+)`; // 1,00,000 or 100,000 or 100000
const RUPEES = new RegExp(String.raw`(?:₹|\brs\.?|\binr)\s?${NUMBER}|${NUMBER}\s?(?:rupees|rupaye|रुपये|रुपए)`, 'giu');
const rupeesIn = (text: string) => [...text.matchAll(RUPEES)].map((m) => Number((m[1] ?? m[2])!.replaceAll(',', '')));
const MONEY = /price|total|budget/i;

/** Every amount of money in a tool result, however deep. Ratings, minutes and ids are not money. */
function collect(value: unknown, into: Set<number>, key = '') {
  if (typeof value === 'number') { if (MONEY.test(key)) into.add(value); }
  else if (typeof value === 'string') for (const n of rupeesIn(value)) into.add(n);
  else if (Array.isArray(value)) for (const v of value) collect(v, into, key);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) collect(v, into, k);
}

/** A known amount, several of the same, or two of them added or compared ("₹44 over your budget"). */
const explained = (n: number, known: Set<number>) => known.has(n)
  || [...known].some((a) => (a >= 10 && n % a === 0 && n / a <= config.maxQuantityPerDish) || known.has(n - a) || known.has(n + a));

/** "from Urban Platter", "Urban Platter se": two capitalised words or more where a restaurant's name belongs. */
const NAMED = [/\b(?:from|at)\s+(?:the\s+)?([A-Z][\w'’&-]*(?:\s+(?:[A-Z][\w'’&-]*|&|\d+))+)/gu, /([A-Z][\w'’&-]*(?:\s+(?:[A-Z][\w'’&-]*|&|\d+))+)\s+se\b/gu];
/** "We do not have pizza" may name a food nobody sells. "We have laddu" may not. */
const DENIES = /\b(?:no|not|cannot|nobody|none|nor|never|without|unavailable|nahi|nahin)\b|n['’]t\b|नहीं/iu;

export interface Sources {
  messages: ModelMessage[]; /** results of every tool called this turn, by the model or by code */ results: unknown[];
  state: string; /** the user's latest messages */ said: string[]; city: string; address: string; facts: FoodFacts;
}

/** Says what is wrong with a sentence, or null when everything in it can be traced to a tool, the user or Twiggy's own state. */
export function factCheck(from: Sources): (sentence: string) => Promise<string | null> {
  let amounts: Set<number> | undefined;
  const known = () => {
    if (amounts) return amounts;
    amounts = new Set([config.highValueThreshold]);
    collect([from.results, from.state], amounts);
    for (const m of from.messages) {
      if (m.role === 'user') for (const n of JSON.stringify(m.content).match(/\d[\d,]*/g) ?? []) amounts.add(Number(n.replaceAll(',', '')));
      else collect(m.content, amounts);
    }
    return amounts;
  };
  const said = from.said.join(' ');
  return async (sentence) => {
    const price = rupeesIn(sentence).find((n) => !explained(n, known()));
    if (price !== undefined) return `nothing here costs ₹${price}`;

    const { places, cuisines } = await from.facts.names();
    const familiar = `${said} ${from.address} ${from.city} ${cuisines.join(' ')}`.toLowerCase();
    const place = NAMED.flatMap((re) => [...sentence.matchAll(re)].map((m) => m[1]!)).find((name) => {
      const n = name.toLowerCase();
      return !familiar.includes(n) && !places.some((p) => n.includes(p) || p.startsWith(n));
    });
    if (place) return `there is no restaurant called ${place}`;

    if (!DENIES.test(sentence)) {
      const asked = await from.facts.notSold(said, from.city);
      const food = (await from.facts.notSold(sentence, from.city)).find((f) => !asked.includes(f));
      if (food) return `nobody in ${from.city} sells ${food}`;
    }
    return null;
  };
}

/** Where the first finished sentence ends, or 0. "Rs. 272" is not an end. */
export function sentenceEnd(text: string): number {
  const m = /(?<!\brs)[.!?।？]+["'”’)]*\s+|\n+/iu.exec(text);
  return m ? m.index + m[0].length : 0;
}
