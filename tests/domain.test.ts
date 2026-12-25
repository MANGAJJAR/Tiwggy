import { describe, expect, it } from 'vitest';
import { asksToPlace, isPlainYes, refersBack, replyLanguage, statedLimits, wantsEverything, wantsOptions, wantsPreview } from '../server/src/agent/understand.ts';
import { lastOffers } from '../server/src/agent/genie.ts';
import { fixTypo } from '../server/src/domain/words.ts';
import { searchTokens } from '../server/src/services/catalog.ts';
import { understandOrder } from '../server/src/agent/basic.ts';
import { retryAfterMs } from '../server/src/agent/model.ts';
import { normalizeAllergens, violations, type DishFacts } from '../server/src/domain/food.ts';
import { CITY_CENTRES, travelMinutes } from '../server/src/domain/geo.ts';

const dish = (d: Partial<DishFacts>): DishFacts => ({ name: 'Dish', veg_type: 'veg', jain_friendly: false, allergens: [], ...d });

describe('diet and allergen rules', () => {
  it.each([
    ['veg', 'egg', false], ['veg', 'nonveg', false], ['veg', 'veg', true],
    ['eggetarian', 'egg', true], ['eggetarian', 'nonveg', false], ['nonveg', 'nonveg', true], ['jain', 'veg', false],
  ] as const)('%s diet and a %s dish: allowed = %s', (diet, veg_type, allowed) => {
    expect(violations(dish({ veg_type }), { diet, allergens: [] }).length === 0).toBe(allowed);
  });
  it('lets a Jain user have only Jain-friendly veg dishes', () => {
    expect(violations(dish({ jain_friendly: true }), { diet: 'jain', allergens: [] })).toEqual([]);
    expect(violations(dish({ jain_friendly: true, veg_type: 'egg' }), { diet: 'jain', allergens: [] })).toHaveLength(1);
  });
  it('normalizes how people write allergens', () => {
    expect(normalizeAllergens(['Peanuts', 'milk'])).toEqual(['peanut', 'dairy']);
    expect(normalizeAllergens(['tree-nuts', 'soy sauce', 'dairy products'])).toEqual(['tree_nut', 'soy', 'dairy']);
    expect(normalizeAllergens(['nuts'])).toEqual(['peanut', 'tree_nut']);
    expect(normalizeAllergens(['none', ' '])).toEqual([]);
  });
  it('keeps an allergen the data does not track, and matches it by name', () => {
    const allergens = normalizeAllergens(['Fish']);
    expect(violations(dish({ name: 'Fish Fry', veg_type: 'nonveg' }), { diet: 'nonveg', allergens })).toHaveLength(1);
  });
});

it('estimates travel from distance', () => {
  const c = CITY_CENTRES.Pune!;
  expect(travelMinutes(c, c)).toBe(0);
  expect(travelMinutes(c, { lat: c.lat + 0.045, lng: c.lng })).toBe(16); // 5 km straight, 6.5 km by road, 25 km/h
});

describe('plain yes', () => {
  it.each(['yes', 'Yes!', 'yes please', 'ok go ahead', 'haan kar do', 'Confirm', 'yes, place the order', 'theek hai', 'हाँ',
    'kar dijiye', 'ha', 'haan ji', 'haan ji kar dijiye', 'order kar do', 'order place kar do', 'ok confirm my order', 'yes i want to confirm my order', 'Yes, place the order', 'yess', 'okay', 'done', 'karo', 'krdo',
    'mangwa dijiye', 'confirm kar do', 'yes confirm', 'जी हाँ', 'हां कर दो', 'ऑर्डर कर दीजिए', 'यस', 'ठीक है', 'ओके प्लेस ऑर्डर कर दो'])('accepts "%s"', (m) => expect(isPlainYes(m)).toBe(true));
  it.each(['no', 'yes but make it two', 'yes?', 'ok wait', "don't", 'haan lekin paneer hata do', 'nahi', 'okay add a dessert', 'yesterday I had dosa', 'what is the total', 'yes no', '',
    'do kar do', 'haan do', 'yes and a coke', 'ok extra spicy', 'cancel kar do', 'ha 3 kar do', 'order', 'mat karo', 'ji nahi', 'हाँ लेकिन कम', 'नहीं', 'show me the order preview', 'yes no onions please'])('rejects "%s"', (m) => expect(isPlainYes(m)).toBe(false));
});

describe('stated limits', () => {
  it.each([
    ['order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian', { avoid_allergens: ['peanuts'], diet: 'veg', max_total: 300 }],
    ['a vegetarian dinner without dairy under 350', { avoid_allergens: ['dairy'], diet: 'veg', max_total: 350 }],
    ['chinese food, I am allergic to soy', { avoid_allergens: ['soy'] }],
    ['jain food, gluten free', { avoid_allergens: ['gluten'], diet: 'jain' }],
    ['no peanuts or dairy please', { avoid_allergens: ['peanuts', 'dairy'] }],
    ['kuch teekha 300 ke andar', { max_total: 300 }], ['150 के अंदर कुछ मीठा', { max_total: 150 }], ['200 रुपये तक', { max_total: 200 }], ['200 तकिये', {}],
    ['under ₹1,500 for four', { max_total: 1500 }],
    ['biryani under 40 minutes', {}], ['4 rolls under 200 each', {}], ['non vegetarian thali', {}],
    ['I am not allergic to peanuts', {}], ['paneer biryani', {}], ['egg fried rice please', {}],
  ])('"%s"', (message, limits) => expect(statedLimits(message)).toEqual(limits));
});

it('reads how long a provider says to wait', () => {
  expect(retryAfterMs('Please retry in 5h46m3s.')).toBe(20_763_000);
  expect(retryAfterMs('Please retry in 12.5s.')).toBe(12_500);
  expect(retryAfterMs('overloaded')).toBe(2000);
});

it('spots a request to see the cart', () => {
  for (const m of ['Show me the order preview', 'show my cart', 'checkout', 'review order', 'preview dikhao']) expect(wantsPreview(m)).toBe(true);
  for (const m of ['show me the menu', 'order a dosa', 'preview something spicy', 'show me desserts']) expect(wantsPreview(m)).toBe(false);
});

it('tells looking from ordering', () => {
  for (const m of ['show me different options', 'show me biryani', 'menu', 'biryani options please', 'biryani dikhao', 'what else do you have', 'list south indian dishes', 'डोसा दिखाओ']) expect(wantsOptions(m), m).toBe(true);
  for (const m of ['one masala dosa', 'order biryani', 'Show me the order preview', 'show my cart', 'something nice', 'make it two', 'yes', 'swap the paneer for something less spicy',
    'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian', 'which dessert places are open? order from Dosa Junction 7 if it is good']) expect(wantsOptions(m), m).toBe(false);
});

it('spots a question for the whole list', () => {
  for (const m of ['what kind of dish you have', 'What dishes do you have?', 'which food is available', 'show me all dishes', 'full menu', 'kya kya hai', 'aapke paas kya hai', 'what do you have', 'आपके पास क्या है', 'कौन सी डिश हैं']) expect(wantsEverything(m), m).toBe(true);
  for (const m of ['what should I eat', 'what is the best dish', 'which dish is spicy', 'does kung pao chicken have peanuts in it?', 'what is my order status', 'what dishes are without gluten', 'one dosa', 'it is raining, what should I eat?']) expect(wantsEverything(m), m).toBe(false);
});

it('spots when Genie asks for a yes to the cart, and not when it offers something else', () => {
  for (const m of ['Shall I place this order?', 'Kya main order place kar doon?', 'Kadai Paneer mil gaya, ₹272. Order kar doon?', 'Kya main ise place kar doon?', 'Please confirm by saying: "Yes, place the order."', 'क्या मैं ऑर्डर कर दूँ?']) expect(asksToPlace(m)).toBe(true);
  for (const m of ['Would you like Medu Vada instead?', 'Shall I place an order for Medu Vada instead?', 'Your order is placed.', 'What would you like to eat?']) expect(asksToPlace(m)).toBe(false);
});

it('spots a message that refers back', () => {
  expect(refersBack('make it two')).toBe(true);
  expect(refersBack('ek aur')).toBe(true);
  expect(refersBack('two masala dosas')).toBe(false);
});

it('picks the reply language from what the user wrote', () => {
  expect(replyLanguage(['I want a dosa', 'in Hindi'])).toBe('Hindi');
  expect(replyLanguage(['get me a light jain lunch'])).toBe('English');
  expect(replyLanguage(['bhai kuch teekha mangwa do'])).toBe('Hinglish');
  expect(replyLanguage(['मुझे डोसा चाहिए'])).toBe('Hindi');
  expect(replyLanguage(['bhai kuch teekha mangwa do', 'yes'])).toBe('Hinglish');
  expect(replyLanguage([])).toBe('English');
});

describe('orders understood without a model', () => {
  const words = new Set(['idli', 'sambar', 'masala', 'dosa', 'medu', 'vada', 'paneer', 'butter', 'veg', 'dessert', 'lemon', 'rice', 'chinese']);
  const dishes = (m: string) => { const r = understandOrder(m, words, 0); return r?.kind === 'dishes' ? r.wishes.map((w) => `${w.quantity} ${w.query}`).join(' + ') + (r.spicy ? ' spicy' : '') : r?.kind ?? null; };
  it.each([
    ['Idli or dosa add', '1 idli'], ['Van masala dosa please', '1 masala dosa'], ['two idli sambar and one medu vada', '2 idli sambar + 1 medu vada'], ['2 plates of masala dosa', '2 masala dosa'], ['masala dosa for two', '2 masala dosa'],
    ['do dosa bhej do', '2 dosa'], ['dosa de do', '1 dosa'], ['de do dosa', '1 dosa'], ['दो डोसा', '2 dosa'], ['डोसा दे दो', '1 dosa'], ['मसाला डोसा और वन मेदू वडा ऐड कर दो', '1 masala dosa + 1 medu vada'],
    ['Something spicy with paneer', '1 paneer spicy'], ['Kuch meetha, 200 ke andar', '1 dessert'], ['lemon rice, no peanuts, under 300', '1 lemon rice'], ['menu', 'menu'], ['My usual', 'usual'],
    ['something veg', null], ['no dosa', null], ['dosa instead of idli', null], ['is the dosa spicy', null], ['dosa hata do', null], ['डोसा नहीं चाहिए', null], ['surprise me', null], ['25 dosa', '1 dosa'],
  ])('"%s" -> %s', (m, want) => expect(dishes(m)).toBe(want));
  it('changes a quantity only when one dish is in the cart', () => {
    expect(understandOrder('make it two', words, 1)).toEqual({ kind: 'quantity', quantity: 2 });
    expect(understandOrder('make it two', words, 2)).toBeNull();
    expect(understandOrder('make it spicy', words, 1)).toBeNull();
  });
});

describe('words as people write them', () => {
  it('reads Hindi script and common spellings', () => {
    expect(searchTokens('एक मसाला डोसा')).toEqual(expect.arrayContaining(['masala', 'dosa']));
    expect(searchTokens('मीठा')).toEqual(['dessert']);
    expect(searchTokens('kadhai panner')).toEqual(['kadai', 'paneer']);
    expect(searchTokens('chicken biriyani')).toEqual(['chicken', 'biryani']);
  });
  it('fixes a typo only when one menu word is clearly meant', () => {
    const menu = new Set(['chicken', 'biryani', 'manchurian', 'butter', 'thali', 'curry', 'dosa', 'paneer', 'gulab', 'jamun']);
    for (const [typo, word] of [['chiken', 'chicken'], ['chikcen', 'chicken'], ['manchuriyan', 'manchurian'], ['gulaab', 'gulab'], ['paneeer', 'paneer']]) expect(fixTypo(typo!, menu)).toBe(word);
    for (const word of ['thai', 'pizza', 'burger', 'curd', 'korma', 'dessert']) expect(fixTypo(word, menu)).toBe(word);
    expect(fixTypo('hotel', new Set(['hotex', 'hoter']))).toBe('hotel'); // two equally close: leave it
  });
});

describe('the dishes Genie named, in its own order', () => {
  const dish = (dish_id: string, name: string, price: number, restaurant: string) => ({ dish_id, name, price, restaurant });
  const turn = (text: string, alternatives: object[], restaurants: object[] = []): any[] => [
    { role: 'user', content: 'x' },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: '1', toolName: 'search_restaurants', output: { type: 'json', value: { alternatives, restaurants } } }] },
    { role: 'assistant', content: [{ type: 'text', text }] },
  ];
  const list = [dish('D1', 'Paneer Butter Masala (Regular)', 409, 'Dosa Co 25'), dish('D2', 'Kadai Paneer (Regular)', 272, 'Tadka Cafe 73'), dish('D3', 'Medu Vada (Large)', 1341, 'Sweet Corner 85')];
  const ids = (m: any[]) => lastOffers(m).map((o) => o.dish_id);
  it('follows the message, not the tool list', () => {
    expect(ids(turn('Tadka Cafe 73 se Kadai Paneer (Regular) ₹272, ya Paneer Butter Masala (Regular) ₹409?', list))).toEqual(['D2', 'D1']);
    expect(ids(turn('How about Medu Vada from Sweet Corner 85 for ₹1,341?', list))).toEqual(['D3']); // size left out
    expect(ids(turn('What would you like?', list))).toEqual([]);
  });
  it('tells apart the same dish at two places, and names inside other names', () => {
    const same = [dish('A', 'Masala Dosa', 300, 'Chaat Hub 1'), dish('B', 'Masala Dosa', 272, 'Sweet Corner 85'), dish('C', 'Mysore Masala Dosa', 272, 'Sweet Corner 85')];
    expect(ids(turn('Masala Dosa from Sweet Corner 85 for ₹272?', same))).toEqual(['B']);
    expect(ids(turn('Mysore Masala Dosa from Sweet Corner 85 for ₹272?', same))).toEqual(['C']);
  });
  it('looks only at the last message', () => {
    expect(ids([...turn('Kadai Paneer (Regular) from Tadka Cafe 73, ₹272?', list), { role: 'user', content: 'no' }, { role: 'assistant', content: 'Okay.' }])).toEqual([]);
  });
});
