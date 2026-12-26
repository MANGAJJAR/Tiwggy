import type { ModelMessage } from 'ai';
import { config } from '../config.ts';
import type { FoodFacts } from './facts.ts';
import { BROWSING, SYSTEM } from './prompt.ts';

/**
 * Genie's words, checked against the tools before anyone reads them. A model can skip the search and offer food that does
 * not exist: on the live site one offered "nut laddu from Urban Platter for ₹249", a dish, a restaurant and a price that
 * nobody has. The prompt forbids it, which is not the same as preventing it.
 */
export interface MadeUp { sentence: string; why: string; /** what the model should do about it, when that is not "search again" */ fix?: string }
/** Either the reply stops here (`why`), or it goes on with other words in place of the sentence (`instead`). */
export type Verdict = Omit<MadeUp, 'sentence'> | { instead: string; /** for the trace, when something was taken back */ note?: string };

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

// \b knows only Latin letters, so the edges of a word are spelled out.
const word = (inside: string, flags = 'iu') => new RegExp(String.raw`(?<![\p{L}\p{M}])(?:${inside})(?![\p{L}\p{M}])`, flags);
const SAFE = word(String.raw`safe(?!\s+side)|safely(?=\s+(?:eat|have|enjoy|order|add|choose))|risk[- ]free|surakshit|सुरक्षित|सेफ़?`, 'giu');
/** These promise something only next to an allergen: "guaranteed in 20 minutes" is another matter. */
const ASSURES = word(String.raw`guarantee[ds]?|(?:no|zero)\s+risk|(?:don['’]t|no need to|without)\s+worry(?:ing)?|(?:100\s?%|completely|totally|entirely|absolutely|fully|perfectly)\s+(?:[a-z]+[- ])?[a-z]+[- ]free`, 'giu');
const ALLERGENS_IN_WORDS: Record<string, RegExp> = {
  peanut: /peanut|groundnut|moongfali|मू[ंँ]गफली/iu, tree_nut: /tree[ -]?nut|cashew|almond|kaju|badam/iu, dairy: /dairy|milk|lactose|doodh|दूध/iu, gluten: /gluten|wheat|ग्लूटेन/iu,
  egg: /\beggs?\b|\banda\b|अंडा/iu, soy: /\bsoya?\b|सोया/iu, shellfish: /shellfish|prawn|shrimp|crab|jhinga/iu,
};
export const allergensNamed = (text: string) => Object.keys(ALLERGENS_IN_WORDS).filter((a) => ALLERGENS_IN_WORDS[a]!.test(text));
const aboutAllergens = (text: string) => /allerg|\bnuts?\b|एलर्जी/iu.test(text) || allergensNamed(text).length > 0;
/** "Not safe for you", "I cannot promise it is safe", "to be safe, tell the restaurant": honest, so they pass. */
const DENIED_BEFORE = /(?:\b(?:not|never|cannot|unable)\b|n['’]t\b)(?:(?!\b(?:and|so|but|which|making|makes)\b)[^.,;:!?])*$|\b(?:to be|play it|stay|keep|cart is|no)\s+$|(?:nahi|nahin|नहीं)\s+(?:keh|bol|bata|de|कह|बता|दे)[^.,;:!?।]*$/iu;
const DENIED_AFTER = /^\s*(?:(?:bilkul|hai|hain|है|हैं|बिल्कुल)\s+){0,2}(?:nahi|nahin|nhi|नहीं|नही)(?![\p{L}\p{M}])/iu;
/** "Two safe options": here the word can simply go. */
const SAFE_THINGS = /(?:\b(?:completely|perfectly|totally|absolutely|very)\s+)?\bsafe(?:,|\s+and|\s*&)?\s+(?=(?:[\w-]+\s+){0,2}(?:options|choices|dishes|alternatives|picks|meals|items|ideas|suggestions)\b)/giu;

/** Twiggy knows what a menu lists, not what happens in a kitchen. True when a sentence promises more than that. */
export const promisesSafety = (sentence: string) => [...sentence.matchAll(SAFE), ...(aboutAllergens(sentence) ? sentence.matchAll(ASSURES) : [])]
  .some((m) => !DENIED_BEFORE.test(sentence.slice(0, m.index)) && !DENIED_AFTER.test(sentence.slice(m.index + m[0].length)));
export const withoutSafeThings = (sentence: string) => sentence.replace(SAFE_THINGS, '');

/** "The menu lists no peanuts in it", "menu mein gluten listed nahi hai": true, and only half of the answer. */
const CLEARS = /\blists?\b[^.;!?]{0,60}?\b(?:no|neither)\b([^.,;!?]*)|(?:\bnot|n['’]t)\s+list\b[^.,;!?]*|\bno\b[^.,;!?]{0,40}\blisted\b|\b(?:menu|lists?)\b[^.,;!?]{0,60}\bnahi?n?\b|(?:मेनू|मेन्यू|सूची|लिस्ट)[^।.,;!?]{0,60}नहीं/giu;
export const clearsAllergen = (sentence: string) => [...sentence.matchAll(CLEARS)].some((m) => aboutAllergens(m[1] ?? m[0]));
/** The other half: what a menu cannot show. */
export const namesTraces = (sentence: string) => /\btraces?\b|kitchen|rule out|अंश|किचन|रसोई/iu.test(sentence);

// Genie's instructions as plain words. What they put in quotation marks is meant to be said.
const plainWords = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}₹]+/gu, ' ').trim();
const INSTRUCTIONS = `${SYSTEM}\n${BROWSING}`;
const RULES = INSTRUCTIONS.replace(/"[^"]*"/g, '\n').split(/\n|[.:;](?=\s)/).map(plainWords).filter(Boolean).join(' | ');
const SAYABLE = [...INSTRUCTIONS.matchAll(/"([^"]*)"/g)].map((m) => plainWords(m[1]!)).join(' | ');
/** A model asked for a guarantee once read out its own instructions instead. Seven words in a row are no coincidence. */
export function quotesRules(sentence: string): boolean {
  const words = plainWords(sentence).split(' ');
  return words.some((_, i) => {
    const seven = words.slice(i, i + 7).join(' ');
    return i + 7 <= words.length && RULES.includes(seven) && !SAYABLE.includes(seven);
  });
}
/** It names a price or a restaurant, so swapping the sentence would lose what is on offer. */
export const makesAnOffer = (sentence: string) => rupeesIn(sentence).length > 0 || NAMED.some((re) => sentence.search(re) >= 0);

/** Where the first finished sentence ends, or 0. "Rs. 272" is not an end. */
export function sentenceEnd(text: string): number {
  const m = /(?<!\brs)[.!?।？]+["'”’)]*\s+|\n+/iu.exec(text);
  return m ? m.index + m[0].length : 0;
}
