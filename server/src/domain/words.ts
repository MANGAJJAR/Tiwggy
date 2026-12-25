/** Food words people write in Devanagari, as they appear on the menus. Without this a Hindi search matches nothing. */
const HINDI: [string, string][] = [
  ['मैसूर', 'mysore'], ['मसाला', 'masala'], ['डोसा', 'dosa'], ['दोसा', 'dosa'], ['इडली', 'idli'], ['सांभर', 'sambar'], ['सांबर', 'sambar'], ['मेदू', 'medu'], ['मेडु', 'medu'], ['वड़ा', 'vada'], ['वडा', 'vada'], ['उपमा', 'upma'], ['रवा', 'rava'],
  ['पनीर', 'paneer'], ['कढ़ाई', 'kadai'], ['कड़ाही', 'kadai'], ['कडाई', 'kadai'], ['बटर', 'butter'], ['टिक्का', 'tikka'], ['बिरयानी', 'biryani'], ['बिरियानी', 'biryani'], ['चिकन', 'chicken'], ['मटन', 'mutton'], ['मछली', 'fish'], ['अंडा', 'egg'], ['अंडे', 'egg'],
  ['पाव', 'pav'], ['भाजी', 'bhaji'], ['पानी', 'pani'], ['पुरी', 'puri'], ['भेल', 'bhel'], ['दाबेली', 'dabeli'], ['चाट', 'chaat'], ['पराठा', 'paratha'], ['आलू', 'aloo'], ['छोले', 'chole'], ['भटूरे', 'bhature'], ['दाल', 'dal'], ['मखनी', 'makhani'], ['जीरा', 'jeera'],
  ['राइस', 'rice'], ['चावल', 'rice'], ['लेमन', 'lemon'], ['खिचड़ी', 'khichdi'], ['थाली', 'thali'], ['नूडल्स', 'noodles'], ['मंचूरियन', 'manchurian'], ['करी', 'curry'], ['रोल', 'roll'], ['सलाद', 'salad'],
  ['गुलाब', 'gulab'], ['जामुन', 'jamun'], ['रसमलाई', 'rasmalai'], ['ब्राउनी', 'brownie'], ['मीठा', 'dessert'], ['मीठी', 'dessert'], ['मिठाई', 'dessert'],
  ['तीखा', 'spicy'], ['तीखी', 'spicy'], ['मसालेदार', 'spicy'], ['वेज', 'veg'], ['जैन', 'jain'], ['चाइनीज', 'chinese'],
  ['पिज़्ज़ा', 'pizza'], ['पिज्जा', 'pizza'], ['पिज़ा', 'pizza'], ['बर्गर', 'burger'], ['पास्ता', 'pasta'], ['सैंडविच', 'sandwich'], ['केक', 'cake'], ['समोसा', 'samosa'], ['चाय', 'chai'],
];
/** Matches a whole Devanagari word only: vowel signs are marks, which \b does not know about. */
export const hindiWord = (word: string) => new RegExp(`(?<![\\p{L}\\p{M}])${word.normalize('NFC')}(?![\\p{L}\\p{M}])`, 'gu');
const PATTERNS = HINDI.map(([hindi, latin]): [RegExp, string] => [hindiWord(hindi), latin]);
export const foodWordsToLatin = (text: string) => (/[\u0900-\u097F]/.test(text) ? PATTERNS.reduce((t, [re, latin]) => t.replace(re, latin), text.normalize('NFC')) : text);

/** Edit distance where swapping two neighbours counts as one slip. */
function slips(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
}

/**
 * "biriyni" -> "biryani", when exactly one menu word is that close. Short words are left alone ("thai" is not "thali"),
 * and so is anything with two equally close matches.
 */
export function fixTypo(word: string, menu: Set<string>): string {
  if (menu.has(word) || word.length < 5) return word;
  const allowed = word.length >= 8 ? 2 : 1;
  const close = [...menu].filter((m) => m.length >= 4 && Math.abs(m.length - word.length) <= allowed).map((m) => ({ m, n: slips(word, m) })).filter((x) => x.n <= allowed).sort((a, b) => a.n - b.n);
  return close[0] && close[0].n !== close[1]?.n ? close[0].m : word;
}
