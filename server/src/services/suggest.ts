import type { User } from './auth.ts';
import type { CartService } from './cart.ts';
import type { CatalogService } from './catalog.ts';
import type { OrderService } from './orders.ts';
import { cityWeather, type Sky } from './weather.ts';

type Meal = 'breakfast' | 'lunch' | 'snack' | 'dinner' | 'late night';
export interface Idea {
  kind: 'weather' | 'meal' | 'usual' | 'new' | 'fast' | 'sweet'; title: string; reason: string;
  dish_id: string; name: string; price: number; veg_type: string; rating: number; eta_minutes: number; restaurant_id: string; restaurant: string;
}

const FOR_WEATHER: Record<Exclude<Sky, 'mild'>, string[]> = {
  rain: ['Pav Bhaji', 'Vada Pav', 'Veg Manchurian', 'Chilli Paneer', 'Chicken Kathi Roll', 'Medu Vada', 'Masala Dosa', 'Pani Puri', 'Fish Fry'],
  cold: ['Dal Makhani', 'Aloo Paratha', 'Kadai Paneer', 'Butter Chicken', 'Rogan Josh', 'Hyderabadi Chicken Biryani', 'Veg Dum Biryani', 'Paneer Butter Masala', 'Millet Khichdi', 'Masala Dosa'],
  hot: ['Lemon Rice', 'Fruit Custard', 'Sprouts Chaat', 'Quinoa Salad', 'Paneer Tikka Salad', 'Idli Sambar', 'Bhel Puri', 'Dabeli', 'Grilled Chicken Bowl'],
};
const FOR_MEAL: Record<Meal, string[]> = {
  breakfast: ['Idli Sambar', 'Masala Dosa', 'Medu Vada', 'Rava Upma', 'Aloo Paratha', 'Sprouts Chaat'],
  lunch: ['Veg Thali', 'Dal Makhani', 'Chole Bhature', 'Lemon Rice', 'Veg Dum Biryani', 'Hyderabadi Chicken Biryani', 'Jeera Rice', 'Paneer Biryani'],
  snack: ['Bhel Puri', 'Pani Puri', 'Dabeli', 'Vada Pav', 'Pav Bhaji', 'Chicken Kathi Roll', 'Sprouts Chaat', 'Medu Vada'],
  dinner: ['Paneer Butter Masala', 'Kadai Paneer', 'Butter Chicken', 'Veg Dum Biryani', 'Mutton Biryani', 'Hyderabadi Chicken Biryani', 'Veg Hakka Noodles', 'Millet Khichdi', 'Masala Dosa'],
  'late night': ['Millet Khichdi', 'Idli Sambar', 'Jeera Rice', 'Masala Dosa', 'Sprouts Chaat', 'Pani Puri'],
};
const SWEETS = ['Gulab Jamun', 'Rasmalai', 'Fruit Custard', 'Chocolate Brownie', 'Peanut Chikki'];
const MEAL_TITLE: Record<Meal, string> = { breakfast: 'A proper breakfast', lunch: 'Lunch that fills you up', snack: 'An evening snack', dinner: 'Dinner', 'late night': 'Light, for this late' };

export function mealAt(now: Date): { meal: Meal; words: string } {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(now));
  const meal: Meal = hour < 5 || hour >= 23 ? 'late night' : hour < 11 ? 'breakfast' : hour < 16 ? 'lunch' : hour < 19 ? 'snack' : 'dinner';
  return { meal, words: hour < 5 || hour >= 21 ? 'night' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening' };
}

export function suggestService(deps: { catalog: CatalogService; carts: CartService; orders: OrderService }) {
  /** Real dishes this user can have right now, each with the fact that earned it its place. */
  return async function suggest(user: User, now = new Date()) {
    const [weather, rules, usual] = await Promise.all([cityWeather(user.profile.city), deps.carts.rules(user), deps.orders.usual(user)]);
    const { city, budget } = user.profile;
    const { meal, words } = mealAt(now);
    const dishes = (await deps.catalog.allowed(user, rules)).filter((d) => budget === null || d.price <= budget);
    const base = (name: string) => name.replace(/ \(.*/, '');
    const taken = new Set<string>();
    const best = (match: (d: (typeof dishes)[number]) => boolean) => dishes.filter((d) => match(d) && !taken.has(base(d.name)))
      .sort((a, b) => (b.rating - b.eta_minutes / 60) - (a.rating - a.eta_minutes / 60) || a.dish_id.localeCompare(b.dish_id))[0];
    const ideas: Idea[] = [];
    const add = (kind: Idea['kind'], title: string, reason: string, d: (typeof dishes)[number] | undefined) => {
      if (!d) return;
      taken.add(base(d.name));
      const { dish_id, name, price, veg_type, rating, eta_minutes, restaurant_id, restaurant } = d;
      ideas.push({ kind, title, reason, dish_id, name, price, veg_type, rating, eta_minutes, restaurant_id, restaurant });
    };

    if (weather && weather.sky !== 'mild') {
      const list = FOR_WEATHER[weather.sky];
      const title = { rain: 'Hot and spicy for the rain', cold: 'Something warm', hot: 'Light, for this heat' }[weather.sky];
      add('weather', title, weather.sky === 'rain' ? `It is raining in ${city}` : `${weather.temperature}° in ${city}`, best((d) => list.includes(base(d.name))));
    }
    const favourite = usual.find((u) => u.available);
    if (favourite) add('usual', 'Your usual', `You ordered it ${favourite.times_ordered === 1 ? 'before' : `${favourite.times_ordered} times`}`, dishes.find((d) => d.dish_id === favourite.dish_id));
    const forMeal = best((d) => FOR_MEAL[meal].includes(base(d.name)));
    add('meal', MEAL_TITLE[meal], forMeal ? `Rated ${forMeal.rating}, here in about ${forMeal.eta_minutes} minutes` : '', forMeal);
    if (ideas.length < 3) {
      const tried = new Set(usual.map((u) => base(u.name)));
      const top = best((d) => !tried.has(base(d.name)) && !SWEETS.includes(base(d.name)));
      add('new', usual.length ? 'Something new for you' : 'Top rated near you', top ? `Rated ${top.rating}` : '', top);
    }
    if (ideas.length < 3) {
      const quick = dishes.filter((d) => !taken.has(base(d.name)) && !SWEETS.includes(base(d.name))).sort((a, b) => a.eta_minutes - b.eta_minutes || b.rating - a.rating)[0];
      add('fast', 'Quickest to your door', quick ? `Here in about ${quick.eta_minutes} minutes` : '', quick);
    }
    const sweet = best((d) => SWEETS.includes(base(d.name)));
    add('sweet', 'And something sweet', sweet ? `Rated ${sweet.rating}` : '', sweet);

    const sky = weather && `${weather.words[0]!.toUpperCase()}${weather.words.slice(1)}`;
    return { headline: weather ? `${sky} ${words} in ${city}, ${weather.temperature}°` : `Good ${words === 'night' ? 'evening' : words}, ${city}`, weather, meal, ideas: ideas.slice(0, 4) };
  };
}
