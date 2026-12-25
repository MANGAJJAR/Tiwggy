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
