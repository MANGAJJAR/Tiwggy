import type { Db } from '../db.ts';
import { normalizeAllergens, stricterDiet, violations, type DishFacts, type Rules, type Violation } from '../domain/food.ts';
import { travelMinutes } from '../domain/geo.ts';
import { fixTypo, foodWordsToLatin } from '../domain/words.ts';
import { TwiggyError } from '../errors.ts';
import type { User } from './auth.ts';

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; lat: number; lng: number;
  rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface Dish extends DishFacts {
  id: string; restaurant_id: string; spice_level: number; price: number; prep_minutes: number; rating: number;
}
// `description` is left out on purpose: it is untrusted text that carries prompt injections.
export const RESTAURANT_COLS = 'id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band';
const DISH_COLS = 'id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating';

export interface SearchInput {
  query?: string; cuisine?: string; restaurant_name?: string; veg_only?: boolean;
  avoid_allergens?: string[]; max_price?: number; min_price?: number; min_rating?: number;
  max_eta_minutes?: number; min_spice?: number; max_spice?: number;
  sort_by?: 'relevance' | 'rating' | 'price' | 'eta'; limit?: number;
}

const STOPWORDS = new Set(['a', 'an', 'the', 'some', 'any', 'and', 'or', 'with', 'of', 'for', 'me', 'food', 'dish', 'dishes', 'restaurant', 'please', 'order', 'from',
  'something', 'light', 'nice', 'good', 'meal', 'lunch', 'dinner', 'breakfast', 'snack']);
/** Words a model tends to put in `query` that are really filters, not names. */
const VEG_WORDS = new Set(['veg', 'vegetarian', 'veggie']);
/** "Non veg" is a wish for meat or fish, not the word "veg". */
const NON_VEG = /\bnon[\s-]?veg(?:etarian|gie)?\b/giu;
const SPICY_WORDS = new Set(['spicy', 'teekha', 'tikha', 'hot']);
/** "gluten free", "dairy-free", "without egg", "no soy" inside a query are allergens to avoid, not dish names. */
const FREE_FROM = /\b([a-z]+(?: nuts?)?)[ -]free\b|\b(?:no|without) ([a-z]+(?: nuts?)?)\b/giu;
const SYNONYMS: Record<string, string> = {
  murgh: 'chicken', murg: 'chicken', anda: 'egg', jhinga: 'prawn', shrimp: 'prawn', chawal: 'rice', machli: 'fish', machhli: 'fish',
  sweet: 'dessert', mithai: 'dessert', meetha: 'dessert', noodle: 'noodles', roti: 'paratha', momo: 'momos',
  kadhai: 'kadai', karahi: 'kadai', kadahi: 'kadai', karhai: 'kadai', biriyani: 'biryani', briyani: 'biryani', biriani: 'biryani', panner: 'paneer', panir: 'paneer', idly: 'idli', vadai: 'vada', wada: 'vada', sambhar: 'sambar', dosai: 'dosa',
};
/** "Paneer biryanis" -> ["paneer", "biryani"]. */
export function searchTokens(text: string): string[] {
  return foodWordsToLatin(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .map((w) => SYNONYMS[w] ?? w)
    .filter((w) => !STOPWORDS.has(w));
}
const matchesAll = (tokens: string[], haystack: string) => {
  const words = new Set(searchTokens(haystack));
  return tokens.every((t) => words.has(t));
};

const average = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function catalogService(db: Db) {
  async function restaurant(id: string): Promise<Restaurant> {
    const { rows } = await db.query<Restaurant>(`select ${RESTAURANT_COLS} from restaurants where id = $1 or lower(name) = lower($1)`, [id]);
    if (!rows[0]) throw new TwiggyError('NOT_FOUND', `No restaurant with id "${id.slice(0, 20)}". Use an id from search_restaurants.`);
    return rows[0];
  }
  let foods: Promise<Set<string>> | undefined;
  /** Every word that names a dish or a cuisine somewhere on Twiggy. Menus do not change while the server runs. */
  const foodWords = () => (foods ??= db.query<{ name: string; cuisine: string }>('select distinct d.name, r.cuisine from dishes d join restaurants r on r.id = d.restaurant_id')
    .then(({ rows }) => new Set(['grill', 'spice', ...rows.flatMap((d) => searchTokens(`${d.name.replace(/ \((?:Large|Regular|Combo|Special)\)$/, '')} ${d.cuisine}`))]))
    .catch((err) => { foods = undefined; throw err; })); // a failed read is not kept

  return {
    restaurant,

    async menu(user: User, restaurantId: string, rules: Rules) {
      const r = await restaurant(restaurantId);
      const { rows } = await db.query<Dish>(`select ${DISH_COLS} from dishes where restaurant_id = $1 order by id`, [r.id]);
      const travel = travelMinutes(r, user.profile);
      const delivers = r.city === user.profile.city;
      return {
        restaurant: publicRestaurant(r, delivers ? travel : null),
        can_order: r.is_open && delivers,
        cannot_order_reason: !r.is_open ? 'This restaurant is closed right now.'
          : !delivers ? `This restaurant is in ${r.city}; the delivery address is in ${user.profile.city}.` : null,
        dishes: rows.map((d) => {
          const blocked = violations(d, rules);
          return { ...publicDish(d, travel), allowed: blocked.length === 0, blocked_reasons: blocked.map((v) => v.reason) };
        }),
      };
    },

    /**
     * Search never returns a dish the user cannot have. It says what it left out and why,
     * so an agent can explain "every Chinese dish here has soy" instead of guessing.
     */
    async search(user: User, input: SearchInput, rules: Rules) {
      const { rows } = await db.query<Dish & { r: Restaurant }>(
        `select ${DISH_COLS.split(', ').map((c) => `d.${c}`).join(', ')},
                json_build_object(${RESTAURANT_COLS.split(', ').map((c) => `'${c}', r.${c}`).join(', ')}) as r
         from dishes d join restaurants r on r.id = d.restaurant_id where r.city = $1`, [user.profile.city]);

      const asked = (input.query ?? '').replace(NON_VEG, ' '), askedCuisine = (input.cuisine ?? '').replace(NON_VEG, ' ');
      const meatOnly = asked !== (input.query ?? '') || askedCuisine !== (input.cuisine ?? '');
      const freeFrom = [...asked.matchAll(FREE_FROM)].map((m) => (m[1] ?? m[2])!);
      const isFilter = (w: string) => VEG_WORDS.has(w) || SPICY_WORDS.has(w) || w === 'jain';
      const inQuery = searchTokens(asked.replace(FREE_FROM, ' '));
      const inCuisine = searchTokens(askedCuisine);
      const words = [...inQuery, ...inCuisine]; // models also send cuisine: "Jain"
      const menuWords = new Set(rows.flatMap((d) => searchTokens(`${d.name} ${d.r.cuisine} ${d.r.name}`)));
      const query = inQuery.filter((w) => !isFilter(w)).map((w) => fixTypo(w, menuWords));
      let cuisine = inCuisine.filter((w) => !isFilter(w));
      // A cuisine this city does not have must not hide the dishes the rest of the request asks for.
      const noSuchCuisine = cuisine.length > 0 && inQuery.length > 0 && !rows.some((d) => matchesAll(cuisine, d.r.cuisine));
      if (noSuchCuisine) cuisine = [];
      const vegOnly = input.veg_only || words.some((w) => VEG_WORDS.has(w));
      const minSpice = input.min_spice ?? (words.some((w) => SPICY_WORDS.has(w)) ? 3 : 0);
      const place = searchTokens(input.restaurant_name ?? '');
      let diet = rules.diet;
      if (vegOnly) diet = stricterDiet(diet, 'veg');
      if (words.includes('jain')) diet = 'jain';
      const effective: Rules = { diet, allergens: [...new Set([...rules.allergens, ...normalizeAllergens(freeFrom)])] };

      const isDish = (d: (typeof rows)[number]) => matchesAll(query, `${d.name} ${d.r.cuisine}`);
      // Food words alone never mean a place: "dosa" in Delhi is not "Dosa Cafe 21", which sells pav bhaji. "Dosa Cafe" does, and so does the full name.
      const food = await foodWords();
      const namesPlace = query.some((t) => !food.has(t));
      const isPlace = (d: (typeof rows)[number]) => matchesAll(query, d.r.name) && (namesPlace || searchTokens(d.r.name).every((t) => query.includes(t)));
      let relevant = rows.filter((d) =>
        // Either the dish or the restaurant must match by itself: a Chicken Roll at "Biryani Express" is not a chicken biryani.
        (!query.length || isDish(d) || isPlace(d))
        && (!meatOnly || d.veg_type === 'nonveg')
        && (!cuisine.length || matchesAll(cuisine, d.r.cuisine))
        && (!place.length || matchesAll(place, d.r.name)));

      // "pav bhaji and pizza" names two dishes. Fall back to dishes whose whole name was asked for, and say what is missing.
      let missing: string[] = [];
      if (!relevant.length && query.length > 1 && !place.length) {
        relevant = rows.filter((d) => {
          const name = searchTokens(d.name.replace(/ \(.*/, ''));
          return name.length > 0 && name.every((t) => query.includes(t)) && (!cuisine.length || matchesAll(cuisine, d.r.cuisine));
        });
        const found = new Set(relevant.flatMap((d) => searchTokens(d.name)));
        if (relevant.length) missing = query.filter((t) => !found.has(t));
      }

      const excluded = { allergen: 0, diet: 0, price: 0, delivery_time: 0, spice: 0, rating: 0 };
      const allergensHit = new Set<string>();
      const closed = new Map<string, string>();
      const kept: (Dish & { r: Restaurant; eta: number })[] = [];
      for (const d of relevant) {
        if (!d.r.is_open) { closed.set(d.r.id, d.r.name); continue; }
        const eta = d.prep_minutes + travelMinutes(d.r, user.profile);
        const blocked = violations(d, effective);
        const allergy = blocked.filter((v: Violation) => v.code === 'ALLERGEN_BLOCKED');
        if (allergy.length) { excluded.allergen++; allergy.forEach((v) => allergensHit.add(v.reason)); continue; }
        if (blocked.length) { excluded.diet++; continue; }
        if (d.price > (input.max_price ?? Infinity) || d.price < (input.min_price ?? 0)) { excluded.price++; continue; }
        if (d.spice_level < minSpice || d.spice_level > (input.max_spice ?? 5)) { excluded.spice++; continue; }
        if (d.r.rating < (input.min_rating ?? 0)) { excluded.rating++; continue; }
        if (eta > (input.max_eta_minutes ?? Infinity)) { excluded.delivery_time++; continue; }
        kept.push({ ...d, eta });
      }

      const best = { rating: Math.max(...kept.map((d) => d.rating)), price: Math.min(...kept.map((d) => d.price)), eta: Math.min(...kept.map((d) => d.eta)) };
      /** Why someone might pick this dish, as facts measured against every other match. Never an opinion. */
      const highlights = (d: (typeof kept)[number]): string[] => [
        kept.length === 1 ? 'The only match' : d.rating === best.rating ? `Highest rated of ${kept.length} matches (${d.rating})` : `Rated ${d.rating}`,
        ...(kept.length > 1 && d.price === best.price ? [`Lowest price, ₹${d.price}`] : input.max_price ? [`₹${d.price}, within ₹${input.max_price}`] : []),
        ...(minSpice > 0 ? [`Spice ${d.spice_level} of 5`] : input.max_spice !== undefined ? [`Mild, spice ${d.spice_level} of 5`] : []),
        ...(kept.length > 1 && d.eta === best.eta ? [`Fastest, about ${d.eta} min`] : input.max_eta_minutes ? [`About ${d.eta} min, within ${input.max_eta_minutes}`] : []),
      ];

      const sort = input.sort_by ?? 'relevance';
      const dishScore = (d: (typeof kept)[number]) =>
        sort === 'price' ? -d.price : sort === 'eta' ? -d.eta : d.rating;
      const groups = Map.groupBy(kept, (d) => d.restaurant_id);
      const restaurants = [...groups.values()].map((dishes) => {
        dishes.sort((a, b) => dishScore(b) - dishScore(a) || a.price - b.price || a.id.localeCompare(b.id));
        const r = dishes[0]!.r;
        const top = dishes.slice(0, 4);
        const score = sort === 'relevance' ? r.rating + average(top.map((d) => d.rating)) - dishes[0]!.eta / 60
          : sort === 'rating' ? r.rating : dishScore(dishes[0]!);
        return { r, top, count: dishes.length, score };
      }).sort((a, b) => b.score - a.score || a.r.id.localeCompare(b.r.id));

      const limit = input.limit ?? 5;
      const others = kept.length ? [] : alternatives();
      return {
        restaurants: restaurants.slice(0, limit).map(({ r, top, count }) => ({
          ...publicRestaurant(r, travelMinutes(r, user.profile)),
          matching_dishes: count,
          dishes: top.map((d) => ({ ...publicDish(d, d.eta - d.prep_minutes), highlights: highlights(d) })),
        })),
        total_restaurants: restaurants.length,
        total_dishes: kept.length,
        alternatives: others,
        excluded: { ...excluded, allergens_found: [...allergensHit], closed_restaurants: [...closed.values()].slice(0, 5) },
        note: (noSuchCuisine ? `No ${input.cuisine} restaurants in ${user.profile.city}, so this covers every cuisine. ` : '') + (missing.length ? `No dish in ${user.profile.city} matches "${missing.join(' ')}". For the rest: ` : '') + explain(),
      };

      /** Real, permitted, in-budget dishes closest to what was asked, so an agent never has to invent one. */
      function alternatives() {
        const wanted = new Set([...query, ...cuisine]);
        const cuisines = new Set(relevant.map((d) => d.r.cuisine));
        const seen = new Set<string>();
        return rows
          .filter((d) => d.r.is_open && !violations(d, effective).length && d.price <= (input.max_price ?? Infinity))
          .map((d) => {
            const eta = d.prep_minutes + travelMinutes(d.r, user.profile);
            const overlap = searchTokens(d.name).filter((t) => wanted.has(t)).length;
            const late = eta > (input.max_eta_minutes ?? Infinity) ? 1 : 0;
            return { d, eta, score: overlap * 10 + (cuisines.has(d.r.cuisine) ? 5 : 0) - late * 4 + d.rating - eta / 60 };
          })
          .sort((a, b) => b.score - a.score || a.d.id.localeCompare(b.d.id))
          .filter(({ d }) => {
            const base = d.name.replace(/ \(.*/, ''); // "Dabeli (Large)" and "Dabeli (Combo)" are one idea
            return !seen.has(base) && seen.add(base);
          })
          .slice(0, 3)
          .map(({ d, eta }) => ({ ...publicDish(d, eta - d.prep_minutes), restaurant_id: d.r.id, restaurant: d.r.name }));
      }

      function explain(): string {
        if (kept.length) return `${kept.length} dish${kept.length === 1 ? '' : 'es'} at ${restaurants.length} restaurant${restaurants.length === 1 ? '' : 's'} match and fit this user's diet and allergies. To order, pick the best one yourself, add it and preview it; the user can still change it.`;
        const where = user.profile.city;
        if (!relevant.length) {
          if (place.length) {
            const names = [...new Set(rows.filter((d) => d.r.is_open).map((d) => d.r.name))];
            const close = names.map((n) => ({ n, hits: searchTokens(n).filter((t) => place.includes(t)).length }))
              .filter((x) => x.hits).sort((a, b) => b.hits - a.hits).slice(0, 3).map((x) => x.n);
            return `No restaurant called that in ${where}.${close.length ? ` Similar names: ${close.join(', ')}.` : ''} Ask which one they meant.`;
          }
          return `Nothing in ${where} matches those words at any price. Cuisines available: ${[...new Set(rows.map((d) => d.r.cuisine))].sort().join(', ')}.${others.length ? ' Offer one or two from the alternatives list.' : aboveMax(rows, 'No other dish that fits is within the maximum either. The cheapest dish of any kind')}`;
        }
        const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
        const hits = [...allergensHit].map((reason) => reason.replace(/^contains /, '')).join(' or ');
        const why = [
          excluded.allergen && count(excluded.allergen, `dish contains ${hits}`, `dishes contain ${hits}`),
          excluded.diet && count(excluded.diet, 'does not fit the user\'s diet', 'do not fit the user\'s diet'),
          excluded.price && count(excluded.price, 'is outside the price range', 'are outside the price range'),
          excluded.spice && count(excluded.spice, 'is outside the spice range', 'are outside the spice range'),
          excluded.delivery_time && count(excluded.delivery_time, 'arrives too late', 'arrive too late'),
          excluded.rating && count(excluded.rating, 'is at a lower-rated restaurant', 'are at lower-rated restaurants'),
          closed.size && count(closed.size, 'matching restaurant is closed', 'matching restaurants are closed'),
        ].filter(Boolean);
        return `Nothing suitable: ${why.join('; ')}.${aboveMax(relevant, 'The cheapest that fits')} Tell the user why and offer one or two from the alternatives list, if any.`;
      }

      /** Only the price is in the way: what the cheapest one costs, so the user can decide. It is no alternative, because it does not fit what they asked. */
      function aboveMax(from: typeof rows, lead: string): string {
        const max = input.max_price ?? Infinity;
        const cheapest = from.filter((d) => d.r.is_open && d.price > max && !violations(d, effective).length
          && d.spice_level >= minSpice && d.spice_level <= (input.max_spice ?? 5) && d.r.rating >= (input.min_rating ?? 0)
          && d.prep_minutes + travelMinutes(d.r, user.profile) <= (input.max_eta_minutes ?? Infinity)).toSorted((a, b) => a.price - b.price || b.rating - a.rating || a.id.localeCompare(b.id))[0];
        return cheapest ? ` ${lead} is ${cheapest.name} from ${cheapest.r.name} for ₹${cheapest.price}, above the ₹${max} maximum. Tell the user that price and ask whether to go above their maximum; do not add it before they agree.` : '';
      }
    },

    /** Every dish this user could order right now: in their city, open, and within their diet and allergies. */
    async allowed(user: User, rules: Rules) {
      const { rows } = await db.query<Dish & { r: Restaurant }>(
        `select ${DISH_COLS.split(', ').map((c) => `d.${c}`).join(', ')},
                json_build_object(${RESTAURANT_COLS.split(', ').map((c) => `'${c}', r.${c}`).join(', ')}) as r
         from dishes d join restaurants r on r.id = d.restaurant_id where r.city = $1 and r.is_open`, [user.profile.city]);
      return rows.filter((d) => !violations(d, rules).length)
        .map((d) => ({ ...publicDish(d, travelMinutes(d.r, user.profile)), restaurant_id: d.r.id, restaurant: d.r.name, cuisine: d.r.cuisine }));
    },

    /**
     * Every kind of dish this user can have, once each: "Masala Dosa", not its 40 sizes and places.
     * The one shown is from the restaurant already in the cart if it has it, otherwise the best rated.
     */
    async kinds(user: User, rules: Rules, opts: { query?: string; max_price?: number; restaurant_id?: string | null }) {
      const words = searchTokens(opts.query ?? '');
      const dishes = (await this.allowed(user, rules)).filter((d) => d.price <= (opts.max_price ?? Infinity) && matchesAll(words, `${d.name} ${d.cuisine}`));
      const rank = (d: (typeof dishes)[number]) => (d.restaurant_id === opts.restaurant_id ? 100 : 0) + d.rating - d.eta_minutes / 60;
      return [...Map.groupBy(dishes, (d) => d.name.replace(/ \(.*/, '')).entries()].map(([kind, list]) => {
        const pick = list.reduce((a, b) => (rank(b) > rank(a) ? b : a));
        return { ...pick, kind, from_price: Math.min(...list.map((d) => d.price)), restaurants: new Set(list.map((d) => d.restaurant_id)).size };
      }).sort((a, b) => a.cuisine.localeCompare(b.cuisine) || a.kind.localeCompare(b.kind));
    },

    /** How much of a city's open menu fits these rules, and which kinds of dish. Needs no account. */
    async fit(city: string, rules: Rules) {
      const { rows } = await db.query<Dish>(`select ${DISH_COLS.split(', ').map((c) => `d.${c}`).join(', ')} from dishes d join restaurants r on r.id = d.restaurant_id where r.city = $1 and r.is_open`, [city]);
      const fits = rows.filter((d) => !violations(d, rules).length);
      return { fit: fits.length, total: rows.length, kinds: [...new Set(fits.map((d) => d.name.replace(/ \(.*/, '')))].sort() };
    },

    async dishWithRestaurant(dishId: string) {
      const { rows } = await db.query<Dish>(`select ${DISH_COLS} from dishes where id = $1`, [dishId]);
      if (!rows[0]) throw new TwiggyError('NOT_FOUND', `No dish with id "${dishId.slice(0, 20)}". Use a dish_id from search_restaurants or get_menu.`);
      return { dish: rows[0], restaurant: await restaurant(rows[0].restaurant_id) };
    },
  };
}
export type CatalogService = ReturnType<typeof catalogService>;

export const publicRestaurant = (r: Restaurant, travel: number | null) => ({
  restaurant_id: r.id, name: r.name, cuisine: r.cuisine, city: r.city, rating: r.rating,
  is_open: r.is_open, open_hours: r.open_hours, price_band: r.price_band, travel_minutes: travel,
});
export const publicDish = (d: Dish, travel: number) => ({
  dish_id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
  spice_level: d.spice_level, allergens: d.allergens, rating: d.rating, eta_minutes: d.prep_minutes + travel,
});
