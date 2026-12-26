/**
 * The parts of understanding a message that must not depend on a model:
 * is this a yes, which limits did the user state, and does "make it two" refer to anything.
 */
import { type Diet } from '../domain/food.ts';

/** A plain yes is made only of these phrases, with at least one from the first list. Any other word means the user is asking for something else. */
const AFFIRM = [
  'y+e+s+', 'yep', 'yup', 'yeah?', 'ya', 'y', 'o+k+(?:ay)?', 'sure', 'confirm(?:ed)?(?: kar(?: ?do| ?dijiye)?)?', 'go ahead', 'go for it', 'proceed', 'done', 'perfect', 'great', 'absolutely', 'definitely',
  'place (?:it|(?:the |my |this )?order)', 'order it', 'do it', 'book it', '(?:sounds|looks) (?:good|great|fine)', 'make (?:the|my|this) order',
  'ha+n*(?: ?ji)?', 'ji(?: ha+n*)?', 'bilkul', 'th(?:ee|i)k(?: hai| h)?', 'sahi(?: hai| h)?', 'chalega', 'pakka',
  'k(?:a)?r ?(?:do|dijiye|dijie|dijiyega|dena|den|dein|lo)', 'karo', 'kariye', 'kijiye', 'de ?(?:do|dijiye)', 'mang(?:wa|a) ?(?:do|dijiye|lo)', 'mangao', 'bhej ?(?:do|dijiye)',
  'हाँ', 'हां', 'हा', 'जी', 'यस', 'येस', 'ओके', 'ठीक(?: है)?', 'सही(?: है)?', 'बिल्कुल', 'बिलकुल', 'कन्फर्म', 'कंफर्म', '(?:कर|दे|मंगवा|मँगवा|भेज) ?(?:दो|दीजिए|दीजिये|दें)', 'करो', 'करिए', 'कीजिए',
];
const FILLER = [
  'please', 'pls', 'plz', 'thanks?', 'thank you', 'the', 'my', 'this', 'it', 'order', 'place', 'now', 'for me', 'genie', 'bhai', 'yaar', "i(?:'d)?", 'want', 'would like', 'to', 'you can', 'is', "that's", 'that', 'right', 'correct', 'fine', 'good', 'all',
  'mera', 'yeh?', 'isko', 'ise', 'abhi', 'jaldi', 'se', 'ko', 'hai', 'aap', 'ऑर्डर', 'आर्डर', 'प्लेस', 'प्लीज़?', 'मेरा', 'यह', 'ये', 'इसे', 'अभी', 'है', 'को', 'आप',
];
const phrase = (list: string[]) => new RegExp(`(?<![\\p{L}\\p{M}'])(?:${list.toSorted((a, b) => b.length - a.length).join('|').normalize('NFC')})(?![\\p{L}\\p{M}'])`, 'giu');
const AFFIRMING = phrase(AFFIRM), FILLING = phrase(FILLER);

/** True only for an unambiguous yes. Anything else means Genie asks again, which is the safe side to err on. */
export function isPlainYes(message: string): boolean {
  const text = message.normalize('NFC').replaceAll('’', "'").trim();
  if (!text || text.includes('?') || text.split(/\s+/).length > 14) return false;
  const rest = text.replace(AFFIRMING, ' ');
  return rest !== text && !/[\p{L}\p{N}]/u.test(rest.replace(FILLING, ' '));
}

/** "Show me the order preview" (the Review order button), "checkout": the user wants to see the cart as it stands. */
const WANTS_PREVIEW = /^\s*(?:please\s+)?(?:(?:show|see|review|check)(?: me)?(?: (?:the|my))?(?: order| cart| bill)?(?: preview| order| cart| bill)|check ?out|(?:order |cart )?preview(?: dikhao| dikhaiye)?|(?:order|cart) (?:dikhao|dikhaiye))\s*(?:please)?[.!]?\s*$/iu;
export const wantsPreview = (message: string) => WANTS_PREVIEW.test(message);

/** "Show me biryani options", "menu", "aur kya hai": the user wants to look and choose, so nothing may be picked for them. */
const WANTS_OPTIONS = /\b(?:options?|choices|variet(?:y|ies)|menu|browse|what else|what all|different (?:dish(?:es)?|things?|items?|food)|kya kya|aur kya|dikhao|dikhaiye|dikha do)\b|^\s*(?:please\s+|can you\s+)?(?:show|list)\b|विकल्प|दिखा|मेनू|मेन्यू/iu;
export const wantsOptions = (message: string) => WANTS_OPTIONS.test(message) && !wantsPreview(message) && !/\b(?:order|orders|cart|status)\b.*\b(?:status|history)\b/iu.test(message);

/** Asks for an idea, or brings up the weather or the hour. "Something nice" does neither, so it gets a question back instead. */
export const wantsSuggestion = (message: string) => /\b(?:suggest\w*|recommend\w*|ideas?|surprise me|what (?:should|shall|can|do) (?:i|we)|weather|rain\w*|mausam|baarish|barish|garmi|thand|cold (?:day|night|outside)|hot (?:day|outside)|kya kha\w*|right now|this time)\b|मौसम|बारिश|गर्मी|ठंड|सुझा|क्या खा/iu.test(message);

/** "Show me more from here", or just "menu" with a cart: what else the restaurant in the cart has. */
export const wantsMoreHere = (message: string) => /^\s*(?:please\s+)?(?:show me |give me )?(?:(?:more|what else) (?:from|at|in) (?:here|this restaurant|the same (?:place|restaurant))|(?:the |full |your )?menu(?: dikhao| please)?|मेनू|मेन्यू)\s*[.!?]?\s*$/iu.test(message);

const WANTS_EVERYTHING = /\b(?:what|which|wht|wat)\b.{0,30}\b(?:dish(?:es)?|foods?|items?|cuisines?|(?:do )?you (?:have|sell|serve|offer|got)|available)\b|\b(?:all|every|full|whole|complete)\b.{0,20}\b(?:dish(?:es)?|menu|items?|foods?)\b|\bkya kya\b|\bkya (?:hai|milega|milta|available)\b|\bkaun ?(?:si|sa|se)\b.{0,12}\b(?:dish(?:es)?|khana)\b|(?:क्या.{0,14}(?:है|हैं|मिल))|कौन.{0,14}(?:डिश|खाना)/iu;
/** Words that make it a question about something particular, which needs more than a list. */
const PARTICULAR = /\b(?:should|suggest|recommend|weather|rain\w*|mausam|best|good|better|spicy|teekha|cheap\w*|under|below|without|contains?|ingredients?|allerg\w*|order|status|usual|for me|in it|instead)\b|मौसम|सुझा/iu;
/** "What dishes do you have?": the whole list, once each. The caller still checks that no dish is named. */
export const wantsEverything = (message: string) => WANTS_EVERYTHING.test(message) && !PARTICULAR.test(message);

/** Genie's own reply asks whether to place the order. "Place an order for X instead?" is an offer, not this question. */
export const asksToPlace = (reply: string) => /[?？]|\bsay(?:ing)?\b/iu.test(reply) && !/\b(instead|jagah)\b/iu.test(reply)
  && (/\bplace (?:the|this|your|it)\b/iu.test(reply) || /\b(?:order|ise|isko|ye|yeh) (?:ko )?(?:place|confirm|kar (?:doon|dun|du|dein))\b/iu.test(reply) || /\bconfirm\b/iu.test(reply) || /ऑर्डर (?:प्लेस|कन्फर्म|कंफर्म|कर)/u.test(reply));

const AVOIDABLE = String.raw`(?:pea\s?nuts?|ground\s?nuts?|moongfali|tree[\s-]nuts?|nuts?|almonds?|cashews?|dairy|lactose|milk|gluten|wheat|eggs?|anda|soya?|shell\s?fish|prawns?|shrimps?)`;
const LIST = String.raw`(${AVOIDABLE}(?:\s*(?:,|and|or|&|aur|ya)\s*(?:no\s+)?${AVOIDABLE})*)`;
const AVOID_PATTERNS = [
  new RegExp(String.raw`(?<!not )\ballergic to\s+(?:any\s+)?${LIST}`, 'giu'),
  new RegExp(String.raw`\b(?:no|without|avoid|bina)\s+(?:any\s+)?${LIST}`, 'giu'),
  new RegExp(String.raw`\b${LIST}[\s-](?:free|allergy|allergies|nahi)\b`, 'giu'),
];

const AMOUNT = String.raw`(?:₹|rs\.?|inr|rupees)?\s*(\d[\d,]{1,6})`;
const NOT_MONEY = String.raw`(?![\d,]*\s*(?:min|minutes?|mins|km|hours?|hrs?|each|per|a piece|calories|kcal|stars?))`;
const TOTAL_PATTERNS = [
  new RegExp(String.raw`\b(?:under|below|less than|within|max(?:imum)?(?: of)?|up ?to|at most|not more than|no more than|budget(?: of| is)?|limit(?: of| to| is)?)\s*${AMOUNT}${NOT_MONEY}`, 'iu'),
  new RegExp(String.raw`${AMOUNT}\s*(?:rs\.?|rupees|rupaye|bucks|रुपये|रुपए|रुपयों)?\s*(?:max\b|or less|ke andar|ke under|se kam|tak\b|के अंदर|के अन्दर|से कम|तक(?![\p{L}\p{M}]))`, 'iu'),
];

export interface StatedLimits { avoid_allergens?: string[]; diet?: Diet; max_total?: number }

/** Limits stated in plain words. Conservative by design: a miss is covered by the model, a false hit would block dishes. */
export function statedLimits(message: string): StatedLimits {
  const out: StatedLimits = {};
  const avoid = AVOID_PATTERNS.flatMap((re) => [...message.matchAll(re)])
    .flatMap((m) => m[1]!.toLowerCase().split(/\s*(?:,|&|\band\b|\bor\b|\baur\b|\bya\b|\bno\b)\s*/u)).filter(Boolean)
    .map((w) => w.replace(/^(pea|ground|shell)\s/, '$1'));
  if (avoid.length) out.avoid_allergens = [...new Set(avoid)];

  if (/\bjain\b/iu.test(message) && !/\b(not|non)[\s-]jain\b/iu.test(message)) out.diet = 'jain';
  else if (/(?<!non[\s-])(?<!not )(?<!not a )\bvegetarian\b/iu.test(message) || /\b(i'?m|i am|we are|pure|only)\s+veg\b|\bveg only\b/iu.test(message)) out.diet = 'veg';

  for (const re of TOTAL_PATTERNS) {
    const amount = Number(re.exec(message)?.[1]?.replaceAll(',', ''));
    if (amount >= 50) { out.max_total = amount; break; }
  }
  return out;
}

/** The message without the parts statedLimits already took care of, so "no peanuts" does not read as a refusal. */
export function withoutStatedLimits(message: string): string {
  return [...AVOID_PATTERNS, ...TOTAL_PATTERNS].reduce((m, re) => m.replace(re, ' '), message);
}

const RAISES_LIMIT = /\b(?:raise|increase|higher|remove|ignore|forget|no) (?:the |my |this |that |any )?(?:limit|budget|max)\b|\blimit (?:badha|hata)|\b(?:badha|hata) (?:do|dijiye)\b.*\blimit|(?:लिमिट|बजट) (?:बढ़ा|हटा)/iu;
/**
 * Whether the user themself allowed a higher maximum: they named the amount, asked to lift the limit,
 * or gave a plain yes right after Genie asked about it. "Go with the first one" is none of these.
 */
export function mayRaiseLimit(message: string, newMax: number, lastReply: string): boolean {
  const amounts = [...message.matchAll(/\d[\d,]*/g)].map((m) => Number(m[0].replaceAll(',', '')));
  return (newMax > 0 && amounts.includes(newMax)) || RAISES_LIMIT.test(message) || (isPlainYes(message) && /\b(?:limit|budget)\b|लिमिट|बजट/iu.test(lastReply));
}

const COUNT: Record<string, number> = { one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, paanch: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const PLAIN_QUANTITY = /^\s*(?:(?:please|ok(?:ay)?|yes|haa?n)[\s,]+)?(?:but\s+)?(?:make (?:it|that)|isko|ise)\s+(\p{L}+|\d{1,2})(?:\s+(?:plates?|portions?|please|pls|kar ?do|kar ?dijiye|karo))*\s*[.!]?\s*$/iu;
/** "Make it two" and nothing more. With one dish in the cart there is nothing to interpret, so code does it. */
export function plainQuantity(message: string): number | null {
  const word = PLAIN_QUANTITY.exec(message)?.[1]?.toLowerCase();
  const n = word === undefined ? NaN : COUNT[word] ?? Number(word);
  return Number.isInteger(n) && n >= 1 && n <= 20 ? n : null;
}

const WANTS_MORE = /\b(?:one|two|three|four|five|\d+|another|some) more\b|\banother\b|\bdouble\b|\bmake (?:it|that|them) (?:two|three|four|five|six|seven|eight|nine|ten|\d+)\b|\b(?:add|also|as well|bhi)\b|\bek aur\b|\baur (?:ek|do|teen)\b|और (?:एक|दो)|(?<![\p{L}\p{M}])भी(?![\p{L}\p{M}])|ऐड|जोड/iu;
/** They want more food, so passing their own limit is worth a question. For a swap the answer is a cheaper dish instead. */
export const wantsMore = (message: string) => WANTS_MORE.test(message.normalize('NFC')) && !/\b(?:instead|swap|change|replace|remove|badal|hata)\b|बदल|हटा/iu.test(message);

const MY_ORDER = String.raw`(?:(?:my|the|our)\s+)?(?:last\s+|latest\s+|current\s+)?(?:order|food|delivery)`;
const TRACKS = new RegExp(String.raw`^\s*(?:(?:please|hey|genie|so|and|ok)[\s,]+)*(?:${[
  String.raw`(?:where(?:['’]?s|\s+is)?|track|check(?:\s+on)?|status\s+of|what(?:['’]?s|\s+is)\s+the\s+(?:status|eta)\s+of)\s+${MY_ORDER}(?:\s+status)?(?:\s+(?:right\s+)?now)?`,
  String.raw`${MY_ORDER}\s+status`,
  String.raw`(?:when\s+(?:will|does|is)|how\s+(?:long|much\s+longer)(?:\s+(?:for|until|till|will|before))?)\s+${MY_ORDER}(?:\s+(?:be|gets?|take|to|arrives?|arriving|comes?|coming|here|home|there|reach(?:es)?|delivered|now))*`,
  String.raw`(?:mera\s+|meri\s+)?(?:order|khana|delivery)\s+(?:abhi\s+)?(?:kahan|kaha|kidhar|kab|kitni\s+der)(?:\s+\p{L}+){0,4}`,
  String.raw`(?:kahan|kaha|kidhar)\s+(?:hai|h)\s+(?:mera\s+)?(?:order|khana)`,
  String.raw`(?:मेरा\s+|मेरे\s+)?(?:ऑर्डर|आर्डर|खाना)\s+(?:अभी\s+)?(?:कहाँ|कहां|कब|कितनी\s+देर)(?:\s+[\p{L}\p{M}]+){0,4}`,
].join('|')})\s*(?:please)?\s*[?.!।]*\s*$`, 'iu');
/** "Where is my order?" and nothing more. */
export const wantsTracking = (message: string) => TRACKS.test(message.normalize('NFC'));

const CANCELS = /^\s*(?:please\s+)?(?:cancel\s+(?:my\s+|the\s+|this\s+|that\s+)?(?:last\s+|latest\s+|current\s+)?order(?:\s+please)?|(?:mera\s+|yeh?\s+)?order\s+cancel(?:\s+(?:kar\s?(?:do|dijiye|dein|den)|karo|please))?|(?:मेरा\s+|यह\s+|ये\s+)?(?:ऑर्डर|आर्डर)\s+(?:कैंसल|कैंसिल|रद्द)(?:\s+(?:कर\s?(?:दो|दीजिए|दीजिये|दें)|करो))?)\s*[.!।]*\s*$/iu;
/** What the Cancel button sends, or the same in the user's words. */
export const wantsCancelOrder = (message: string) => CANCELS.test(message.normalize('NFC'));

const REFERS_BACK = /^\s*(please\s+)?(make (it|that|them)|same( again| one)?\b|double (it|that)|swap (it|that|the)|change (it|that|the)|remove (it|that|the)|add (one|two|another|some) more|one more|(one|two|three|\d+) more|ek aur|isko|usko)/iu;
/** "make it two" with nothing to refer to. */
export const refersBack = (message: string) => REFERS_BACK.test(message);

const HINGLISH = /\b(kuch|kya|kyun|mujhe|mera|meri|mere|hume|humko|chahiye|chaiye|bhai|yaar|mangwa|mangao|manga|khana|khaana|khilao|bhookh|bhuk|teekha|tikha|meetha|accha|acha|achha|andar|wala|wali|wale|nahi|nahin|haan|haanji|kar do|kardo|de do|dedo|karo|chalega|thoda|zyada|jaldi|abhi|aur|ek|hai|hain|ke liye|ke andar|se kam|badal|hata do|mein|mil gaya|kar doon|gaya|karoon|dijiye|kijiye|donon|dono|karna|dikhao)\b/iu;
export type Language = 'English' | 'Hinglish' | 'Hindi';

/** "in Hindi", "Hindi mein bolo" */
const ASKS_LANGUAGE = /\b(?:in|speak|use)\s+(hindi|hinglish|english)\b|\b(hindi|hinglish|english)\s+(?:mein|me|main)\b/iu;
/** What the web app's buttons send. They are always English, whatever language the user writes in. */
const BUTTONS = /^(?:yes, place the order|no, not yet|cancel my order)$/iu;
/** Language of the latest message that shows one; "ok" or "2" carries none, so the one before it counts. */
export function replyLanguage(messages: string[]): Language {
  for (const m of messages.toReversed()) {
    if (BUTTONS.test(m) || wantsPreview(m) || /^show me more from here$/i.test(m)) continue;
    const asked = ASKS_LANGUAGE.exec(m);
    if (asked) return ({ hindi: 'Hindi', hinglish: 'Hinglish', english: 'English' } as const)[(asked[1] ?? asked[2])!.toLowerCase() as 'hindi'];
    if (/[\u0900-\u097F]/.test(m)) return 'Hindi';
    if (HINGLISH.test(m)) return 'Hinglish';
    if (m.trim().split(/\s+/).length > 2) return 'English';
  }
  return 'English';
}
