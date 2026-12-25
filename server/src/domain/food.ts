/** Strictest first. Each diet allows everything the one before it allows. */
export const DIETS = ['jain', 'veg', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];
export const stricterDiet = (a: Diet, b: Diet): Diet => (DIETS.indexOf(a) < DIETS.indexOf(b) ? a : b);

/** The allergens the dataset tags. Anything else a user names cannot be verified from the data. */
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'egg', 'soy', 'shellfish'] as const;

const ALIASES: Record<string, string[]> = {
  peanut: ['peanut'], groundnut: ['peanut'], moongfali: ['peanut'], mungfali: ['peanut'],
  nut: ['peanut', 'tree_nut'],
  'tree nut': ['tree_nut'], almond: ['tree_nut'], cashew: ['tree_nut'], walnut: ['tree_nut'], pistachio: ['tree_nut'], kaju: ['tree_nut'], badam: ['tree_nut'],
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], cheese: ['dairy'], paneer: ['dairy'], butter: ['dairy'], ghee: ['dairy'], curd: ['dairy'], doodh: ['dairy'],
  gluten: ['gluten'], wheat: ['gluten'], maida: ['gluten'],
  egg: ['egg'], anda: ['egg'],
  soy: ['soy'], soya: ['soy'], soybean: ['soy'],
  shellfish: ['shellfish'], prawn: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'], lobster: ['shellfish'], crustacean: ['shellfish'], jhinga: ['shellfish'],
  seafood: ['shellfish', 'fish'],
};

/** "Peanuts", "tree-nuts", "milk" -> the dataset's tags. Unknown words are kept, never silently dropped. */
export function normalizeAllergens(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const word = raw.toLowerCase().replace(/[_-]+/g, ' ').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
    if (!word || word === 'none') continue;
    const singular = ALIASES[word] ? word : word.replace(/s$/, '');
    // "dairy products", "peanut oil": fall back to any known word inside the phrase.
    const inside = word.split(' ').flatMap((w) => ALIASES[w] ?? ALIASES[w.replace(/s$/, '')] ?? []);
    for (const tag of ALIASES[singular] ?? (inside.length ? inside : [singular])) out.add(tag);
  }
  return [...out];
}

export const isTracked = (allergen: string) => (ALLERGENS as readonly string[]).includes(allergen);

export interface DishFacts {
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  allergens: string[];
}
export interface Rules { diet: Diet; allergens: string[] }
export interface Violation { code: 'ALLERGEN_BLOCKED' | 'DIET_BLOCKED'; reason: string }

function dietAllows(diet: Diet, dish: DishFacts) {
  switch (diet) {
    case 'nonveg': return true;
    case 'eggetarian': return dish.veg_type !== 'nonveg';
    case 'veg': return dish.veg_type === 'veg';
    case 'jain': return dish.veg_type === 'veg' && dish.jain_friendly;
  }
}

/**
 * The one place that decides whether a dish is allowed. Search, menu, cart, preview and
 * placing an order all call it, so no route into an order can skip it.
 */
export function violations(dish: DishFacts, rules: Rules): Violation[] {
  const out: Violation[] = [];
  const name = dish.name.toLowerCase();
  for (const allergen of rules.allergens) {
    const hit = dish.allergens.includes(allergen) || (!isTracked(allergen) && name.includes(allergen));
    if (hit) out.push({ code: 'ALLERGEN_BLOCKED', reason: `contains ${allergen.replace('_', ' ')}` });
  }
  if (!dietAllows(rules.diet, dish)) {
    const reason = dish.veg_type === 'veg' ? 'is not Jain-friendly'
      : `is ${dish.veg_type === 'egg' ? 'made with egg' : 'non-vegetarian'}, which does not fit a ${rules.diet} diet`;
    out.push({ code: 'DIET_BLOCKED', reason });
  }
  return out;
}
