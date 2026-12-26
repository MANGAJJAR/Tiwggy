import type { Language } from './understand.ts';

/**
 * Fixed replies for the moments that must work even when no model is available:
 * the order went through, a second yes is needed, or the preview had to be refreshed.
 */
interface Line { name: string; quantity: number }
const list = (items: Line[]) => items.map((i) => `${i.quantity} × ${i.name}`).join(', ');

export function orderPlaced(o: { items: Line[]; restaurant: string; total: number; eta_minutes: number }, language: Language): string {
  if (language === 'Hindi') return `ऑर्डर हो गया! ${o.restaurant} से ${list(o.items)}, कुल ₹${o.total}। लगभग ${o.eta_minutes} मिनट में पहुँच जाएगा।`;
  if (language === 'Hinglish') return `Order ho gaya! ${o.restaurant} se ${list(o.items)}, total ₹${o.total}. Lagbhag ${o.eta_minutes} minute mein pahunch jayega.`;
  return `Your order is placed: ${list(o.items)} from ${o.restaurant}, ₹${o.total}. It should arrive in about ${o.eta_minutes} minutes.`;
}

export function secondYes(total: number, language: Language): string {
  if (language === 'Hindi') return `यह ऑर्डर ₹${total} का है, जो ₹2,000 से ज़्यादा है। अभी ऑर्डर नहीं हुआ है। क्या मैं इसे ऑर्डर कर दूँ?`;
  if (language === 'Hinglish') return `Yeh order ₹${total} ka hai, ₹2,000 se zyada. Abhi order nahi hua hai. Kya main ise place kar doon?`;
  return `This order comes to ₹${total}, which is above ₹2,000, so it is not placed yet. Shall I place it?`;
}

export function previewAgain(reason: 'changed' | 'expired' | 'asked', cart: { items: Line[]; total: number; restaurant: { name: string } | null; eta_minutes: number | null }, language: Language): string {
  const what = list(cart.items), from = cart.restaurant?.name ?? '';
  if (language === 'Hindi') {
    const why = { changed: 'आपका कार्ट बदल गया है। ', expired: 'पिछला प्रीव्यू पुराना हो गया था। ', asked: '' }[reason];
    return `${why}${from} से ${what}, कुल ₹${cart.total}, लगभग ${cart.eta_minutes} मिनट। क्या मैं ऑर्डर कर दूँ?`;
  }
  if (language === 'Hinglish') {
    const why = { changed: 'Aapka cart badal gaya hai. ', expired: 'Pichla preview purana ho gaya tha. ', asked: '' }[reason];
    return `${why}${from} se ${what}, total ₹${cart.total}, lagbhag ${cart.eta_minutes} minute. Order place kar doon?`;
  }
  const why = { changed: 'Your cart changed since the last preview. ', expired: 'The last preview had expired. ', asked: '' }[reason];
  return `${why}${what} from ${from}, ₹${cart.total}, in about ${cart.eta_minutes} minutes. Shall I place this order?`;
}

/** The user asked for more than the most they said they would pay. Only their yes changes that. */
export function askToRaise(o: { total: number; max_total: number }, language: Language): string {
  if (language === 'Hindi') return `यह ₹${o.total} हो जाता है, जो इस ऑर्डर के लिए आपकी ₹${o.max_total} की लिमिट से ज़्यादा है। क्या मैं लिमिट ₹${o.total} कर दूँ?`;
  if (language === 'Hinglish') return `Yeh ₹${o.total} ho jaata hai, aapki ₹${o.max_total} ki limit se zyada. Kya main limit ₹${o.total} kar doon?`;
  return `That comes to ₹${o.total}, above the ₹${o.max_total} you set for this order. Shall I raise your limit to ₹${o.total}?`;
}

interface Tracked { status: string; restaurant: string; minutes_remaining: number }
export function orderStatus(o: Tracked, language: Language): string {
  const r = o.restaurant, over = o.status === 'DELIVERED' || o.status === 'CANCELLED';
  const line: Record<Language, Record<string, string>> = {
    English: {
      PLACED: `Your order is placed. ${r} has not accepted it yet.`, ACCEPTED: `${r} has accepted your order.`, PREPARING: `${r} is cooking your order.`,
      OUT_FOR_DELIVERY: `Your order from ${r} is on its way.`, DELIVERED: `Your last order, from ${r}, was delivered.`, CANCELLED: `Your last order, from ${r}, was cancelled.`,
    },
    Hinglish: {
      PLACED: `Aapka order ho gaya hai. ${r} ne abhi accept nahi kiya hai.`, ACCEPTED: `${r} ne aapka order accept kar liya hai.`, PREPARING: `${r} aapka order bana raha hai.`,
      OUT_FOR_DELIVERY: `${r} se aapka order raste mein hai.`, DELIVERED: `${r} se aapka pichla order pahunch chuka hai.`, CANCELLED: `${r} ka aapka pichla order cancel ho gaya tha.`,
    },
    Hindi: {
      PLACED: `आपका ऑर्डर हो गया है। ${r} ने अभी स्वीकार नहीं किया है।`, ACCEPTED: `${r} ने आपका ऑर्डर स्वीकार कर लिया है।`, PREPARING: `${r} आपका ऑर्डर बना रहा है।`,
      OUT_FOR_DELIVERY: `${r} से आपका ऑर्डर रास्ते में है।`, DELIVERED: `${r} से आपका पिछला ऑर्डर पहुँच चुका है।`, CANCELLED: `${r} का आपका पिछला ऑर्डर रद्द हो गया था।`,
    },
  };
  const left = { English: `About ${o.minutes_remaining} minutes to go.`, Hinglish: `Lagbhag ${o.minutes_remaining} minute aur.`, Hindi: `लगभग ${o.minutes_remaining} मिनट और।` }[language];
  return over ? line[language][o.status]! : `${line[language][o.status]} ${left}`;
}
export const nothingOrdered = (language: Language) => ({ English: 'You have not ordered anything yet.', Hinglish: 'Aapne abhi tak kuch order nahi kiya hai.', Hindi: 'आपने अभी तक कुछ ऑर्डर नहीं किया है।' })[language];
export const orderCancelled = (o: Tracked, language: Language) => ({
  English: `Your order from ${o.restaurant} is cancelled.`, Hinglish: `${o.restaurant} ka aapka order cancel ho gaya hai.`, Hindi: `${o.restaurant} का आपका ऑर्डर रद्द हो गया है।`,
})[language];
export const tooLateToCancel = (o: Tracked, language: Language) => `${orderStatus(o, language)} ${{
  English: 'It can no longer be cancelled.', Hinglish: 'Ab ise cancel nahi kiya ja sakta.', Hindi: 'अब इसे रद्द नहीं किया जा सकता।',
}[language]}`;

const ALLERGEN_NAMES: Record<string, [string, string]> = {
  peanut: ['peanuts', 'मूंगफली'], tree_nut: ['tree nuts', 'मेवे'], dairy: ['dairy', 'डेयरी'], gluten: ['gluten', 'ग्लूटेन'], egg: ['egg', 'अंडा'], soy: ['soy', 'सोया'], shellfish: ['shellfish', 'शेलफ़िश'],
};
/** Where a menu's knowledge ends. It follows whenever Genie says that a menu lists no peanuts. */
export const kitchenTraces = (language: Language) => ({
  English: 'A menu cannot rule out traces from the kitchen.', Hinglish: 'Kitchen mein traces ho sakte hain, yeh menu se pata nahi chalta.', Hindi: 'किचन में एलर्जी वाली चीज़ों के अंश हो सकते हैं, यह मेनू से पता नहीं चलता।',
})[language];
/**
 * Said in place of "this is safe for you". It is true whatever dish was meant: nothing whose menu lists one of these can be added.
 * `avoid` holds allergens the menus do track. Without any, all that is left to say is where the knowledge ends.
 */
export function menuOnly(avoid: string[], language: Language): string {
  const names = avoid.map((a) => ALLERGEN_NAMES[a]![language === 'Hindi' ? 1 : 0]);
  const or = { English: ' or ', Hinglish: ' ya ', Hindi: ' या ' }[language];
  const list = names.length > 1 ? names.slice(0, -1).join(', ') + or + names.at(-1) : names[0];
  if (!list) return { English: 'I can only tell you what the menu lists, not what happens in the kitchen.', Hinglish: 'Mujhe sirf menu ki jaankari hai, kitchen ki nahi.', Hindi: 'मुझे सिर्फ़ मेनू की जानकारी है, किचन की नहीं।' }[language];
  if (language === 'Hindi') return `मेनू के हिसाब से, मैं जो भी जोड़ूँ उसमें ${list} नहीं है। ${kitchenTraces(language)}`;
  if (language === 'Hinglish') return `Menu ke hisaab se, jo bhi main add karoon usme ${list} nahi hai. ${kitchenTraces(language)}`;
  return `The menu lists no ${list} in anything I add for you. ${kitchenTraces(language)}`;
}

/** Said when the model offered food that does not exist twice in a row: the cards below show what does. */
export const realDishes = (found: boolean, language: Language) => (found
  ? { English: 'These are really on the menu and fit you. Add what you like.', Hinglish: 'Yeh sab sach mein menu par hai aur aapke liye theek hai. Jo pasand ho add karein.', Hindi: 'ये सब सच में मेनू पर हैं और आपके लिए ठीक हैं। जो पसंद हो जोड़ें।' }
  : { English: 'Nothing that fits you is open right now.', Hinglish: 'Abhi aapke liye kuch khula nahi hai.', Hindi: 'अभी आपके लिए कुछ खुला नहीं है।' })[language];

export function everyDish(count: number, city: string, language: Language): string {
  if (language === 'Hindi') return `${city} में अभी आपके लिए ${count} तरह की डिश हैं, दाम के साथ। जो पसंद हो कार्ट में जोड़ें, फिर कार्ट से ऑर्डर करें।`;
  if (language === 'Hinglish') return `${city} mein abhi aapke liye ${count} tarah ki dishes hain, price ke saath. Jo pasand ho cart mein add karein, phir cart se order karein.`;
  return `Here are all ${count} kinds of dishes you can have in ${city} right now, with prices. Add what you like, then order from your cart.`;
}

export function moreFrom(restaurant: string, language: Language): string {
  if (language === 'Hindi') return `${restaurant} में आपके लिए ये भी हैं। जो पसंद हो कार्ट में जोड़ें।`;
  if (language === 'Hinglish') return `${restaurant} mein aapke liye yeh bhi hai. Jo pasand ho cart mein add karein.`;
  return `Here is what else ${restaurant} has for you. Everything here can join the same order.`;
}

/** Lines for ordering without a model. They say plainly that this is the simple mode. */
export function basicLine(language: Language) {
  const text: Record<Language, Record<string, string>> = {
    English: {
      intro: 'My AI is unavailable for now, so I matched your words to the menu.', nothing: 'I found nothing here that fits you for: {food}.', notHere: 'Nobody in {city} sells {food}.',
      otherPlace: '{place}, where your cart is from, does not have {food}. Clear the cart to order it from somewhere else.', menu: 'From {place}, these fit you: {dishes}. Type the name of what you want.', options: 'My AI is unavailable for now, but here is what fits you. Add what you like, then order from your cart.', ideas: '{headline}. How about: {ideas}? Type the name of the one you want.',
    },
    Hinglish: {
      intro: 'Mera AI abhi band hai, isliye maine aapke shabd menu se match kiye.', nothing: 'Aapke liye yeh nahi mila: {food}.', notHere: '{city} mein {food} koi nahi bechta.',
      otherPlace: 'Aapka cart {place} ka hai, wahan {food} nahi hai. Kahin aur se mangane ke liye cart clear karein.', menu: '{place} se yeh aapke liye theek hain: {dishes}. Jo chahiye uska naam likhiye.', options: 'Mera AI abhi band hai, par yeh sab aapke liye theek hai. Jo pasand ho add karein, phir cart se order karein.', ideas: '{headline}. Yeh kaisa rahega: {ideas}? Jo pasand ho uska naam likhiye.',
    },
    Hindi: {
      intro: 'मेरा AI अभी उपलब्ध नहीं है, इसलिए मैंने आपके शब्द मेनू से मिलाए।', nothing: 'आपके लिए यह नहीं मिला: {food}।', notHere: '{city} में {food} कोई नहीं बेचता।',
      otherPlace: 'आपका कार्ट {place} का है, वहाँ {food} नहीं है। कहीं और से मँगाने के लिए कार्ट खाली करें।', menu: '{place} से ये आपके लिए ठीक हैं: {dishes}। जो चाहिए उसका नाम लिखिए।', options: 'मेरा AI अभी उपलब्ध नहीं है, पर ये सब आपके लिए ठीक हैं। जो पसंद हो जोड़ें, फिर कार्ट से ऑर्डर करें।', ideas: '{headline}। यह कैसा रहेगा: {ideas}? जो पसंद हो उसका नाम लिखिए।',
    },
  };
  return (key: string, data: Record<string, string> = {}) => text[language][key]!.replace(/\{(\w+)\}/g, (_, k) => data[k] ?? '');
}
