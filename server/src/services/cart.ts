import { createHash, randomBytes } from 'node:crypto';
import { config } from '../config.ts';
import type { Db, Queryable } from '../db.ts';
import { isTracked, normalizeAllergens, stricterDiet, violations, type Diet, type Rules } from '../domain/food.ts';
import { travelMinutes } from '../domain/geo.ts';
import { TwiggyError } from '../errors.ts';
import { publish } from '../events.ts';
import type { User } from './auth.ts';
import { RESTAURANT_COLS, type CatalogService, type Dish, type Restaurant } from './catalog.ts';

interface CartRow {
  user_id: string; restaurant_id: string | null; limit_allergens: string[]; limit_diet: Diet | null;
  limit_total: number | null; share_code: string | null;
}
interface ItemRow extends Dish { quantity: number; added_by: string | null }
export interface LoadedCart { cart: CartRow; items: ItemRow[]; restaurant: Restaurant | null; rules: Rules; total: number; hash: string }

export interface LimitsInput { avoid_allergens?: string[]; diet?: Diet; /** 0 removes the limit */ max_total?: number }

export function cartService(db: Db, catalog: CatalogService) {
  /** Reads the cart and locks it when called inside a transaction with `lock`. */
  async function load(user: User, q: Queryable = db, lock = false): Promise<LoadedCart> {
    const { rows } = await q.query<CartRow>(`select * from carts where user_id = $1 ${lock ? 'for update' : ''}`, [user.id]);
    const cart = rows[0]!;
    const items = (await q.query<ItemRow>(
      `select d.*, i.quantity, i.added_by from cart_items i join dishes d on d.id = i.dish_id
       where i.user_id = $1 order by i.added_at, d.id`, [user.id])).rows;
    const restaurant = cart.restaurant_id
      ? (await q.query<Restaurant>(`select ${RESTAURANT_COLS} from restaurants where id = $1`, [cart.restaurant_id])).rows[0]! : null;
    const total = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
    const hash = createHash('sha256').update(JSON.stringify([
      cart.restaurant_id, user.profile.address_line, user.profile.lat, user.profile.lng, total,
      items.map((i) => [i.id, i.quantity, i.price]).sort(),
    ])).digest('hex');
    return { cart, items, restaurant, rules: rulesFor(user, cart), total, hash };
  }

  /** Profile rules plus whatever the user added for this order. Both apply, so limits can only tighten. */
  const rulesFor = (user: User, cart: Pick<CartRow, 'limit_allergens' | 'limit_diet'>): Rules => ({
    diet: cart.limit_diet ? stricterDiet(user.profile.diet, cart.limit_diet) : user.profile.diet,
    allergens: [...new Set([...user.profile.allergens, ...cart.limit_allergens])],
  });

  function view(user: User, loaded: LoadedCart) {
    const { cart, items, restaurant, rules, total } = loaded;
    const travel = restaurant ? travelMinutes(restaurant, user.profile) : 0;
    return {
      restaurant: restaurant ? { restaurant_id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine } : null,
      items: items.map((i) => ({
        dish_id: i.id, name: i.name, quantity: i.quantity, unit_price: i.price, line_total: i.price * i.quantity,
        veg_type: i.veg_type, spice_level: i.spice_level, allergens: i.allergens, added_by: i.added_by,
      })),
      item_count: items.reduce((n, i) => n + i.quantity, 0),
      total,
      currency: 'INR' as const,
      eta_minutes: items.length ? travel + Math.max(...items.map((i) => i.prep_minutes)) : null,
      limits: { diet: rules.diet, avoid_allergens: rules.allergens, max_total: cart.limit_total },
      budget: user.profile.budget,
      over_budget: user.profile.budget !== null && total > user.profile.budget,
      needs_second_confirmation: total > config.highValueThreshold,
    };
  }

  /** Throws unless this dish may be ordered by this user right now. */
  function assertOrderable(user: User, dish: Dish, restaurant: Restaurant, rules: Rules) {
    const [blocked] = violations(dish, rules);
    if (blocked) {
      throw new TwiggyError(blocked.code, `${dish.name} (${dish.id}) ${blocked.reason}, so it cannot be ordered for this user. This cannot be overridden; pick another dish.`,
        { dish_id: dish.id, reason: blocked.reason });
    }
    assertRestaurant(user, restaurant);
  }
  function assertRestaurant(user: User, restaurant: Restaurant) {
    if (!restaurant.is_open) throw new TwiggyError('RESTAURANT_CLOSED', `${restaurant.name} is closed right now and cannot take orders.`);
    if (restaurant.city !== user.profile.city) {
      throw new TwiggyError('OUT_OF_DELIVERY_AREA', `${restaurant.name} is in ${restaurant.city}, but this user's delivery address is in ${user.profile.city}.`);
    }
  }

  async function mutate(user: User, fn: (q: Queryable, loaded: LoadedCart) => Promise<void>) {
    const result = await db.tx(async (q) => {
      await fn(q, await load(user, q, true));
      // An emptied cart is no longer tied to a restaurant.
      await q.query(
        `update carts set updated_at = now(),
           restaurant_id = case when exists (select 1 from cart_items where user_id = $1) then restaurant_id end
         where user_id = $1`, [user.id]);
      return view(user, await load(user, q));
    });
    publish(user.id, { type: 'cart' });
    return result;
  }

  function assertQuantity(quantity: number) {
    if (quantity > config.maxQuantityPerDish) {
      throw new TwiggyError('INVALID_INPUT', `At most ${config.maxQuantityPerDish} of one dish per order.`);
    }
  }

  return {
    load, view, rulesFor, assertOrderable, assertRestaurant,

    async rules(user: User) { return (await load(user)).rules; },
    async get(user: User) { return view(user, await load(user)); },

    async add(user: User, input: { dish_id: string; quantity: number; replace_cart?: boolean; added_by?: string; extra_allergens?: string[] }) {
      const { dish, restaurant } = await catalog.dishWithRestaurant(input.dish_id);
      return mutate(user, async (q, loaded) => {
        const extra = normalizeAllergens(input.extra_allergens ?? []);
        assertOrderable(user, dish, restaurant, { ...loaded.rules, allergens: [...loaded.rules.allergens, ...extra] });
        if (loaded.restaurant && loaded.restaurant.id !== restaurant.id) {
          if (!input.replace_cart) {
            throw new TwiggyError('DIFFERENT_RESTAURANT',
              `The cart has items from ${loaded.restaurant.name}; one order comes from one restaurant. Call again with replace_cart: true to start over with ${restaurant.name}, if that is what the user wants.`);
          }
          await q.query('delete from cart_items where user_id = $1', [user.id]);
        }
        const existing = loaded.items.find((i) => i.id === dish.id)?.quantity ?? 0;
        assertQuantity(existing + input.quantity);
        await q.query('update carts set restaurant_id = $2 where user_id = $1', [user.id, restaurant.id]);
        await q.query(
          `insert into cart_items (user_id, dish_id, quantity, added_by) values ($1,$2,$3,$4)
           on conflict (user_id, dish_id) do update set quantity = cart_items.quantity + excluded.quantity`,
          [user.id, dish.id, input.quantity, input.added_by ?? null]);
      });
    },

    /** Puts a past order back in the cart at today's prices, checked against today's rules. Says what had to stay out. */
    async refill(user: User, past: { dish_id: string; quantity: number }[]) {
      const found = await Promise.all(past.map((p) => catalog.dishWithRestaurant(p.dish_id))); // before the transaction: PGlite has one connection
      const restaurant = found[0]!.restaurant;
      assertRestaurant(user, restaurant);
      const skipped: { name: string; reason: string }[] = [];
      const cart = await mutate(user, async (q, loaded) => {
        const keep = found.flatMap(({ dish }, i) => {
          const [blocked] = violations(dish, loaded.rules);
          if (blocked) skipped.push({ name: dish.name, reason: blocked.reason });
          return blocked ? [] : [{ dish, quantity: past[i]!.quantity }];
        });
        if (!keep.length) throw new TwiggyError(violations(found[0]!.dish, loaded.rules)[0]!.code, 'Nothing from this order fits your diet and allergies any more.');
        await q.query('delete from cart_items where user_id = $1', [user.id]);
        await q.query('update carts set restaurant_id = $2 where user_id = $1', [user.id, restaurant.id]);
        for (const { dish, quantity } of keep) await q.query('insert into cart_items (user_id, dish_id, quantity) values ($1,$2,$3)', [user.id, dish.id, quantity]);
      });
      return { cart, skipped };
    },

    setQuantity(user: User, dishId: string, quantity: number) {
      return mutate(user, async (q, loaded) => {
        assertQuantity(quantity);
        const item = loaded.items.find((i) => i.id === dishId);
        if (!item) throw new TwiggyError('NOT_FOUND', `${dishId.slice(0, 20)} is not in the cart.`);
        if (quantity === 0) await q.query('delete from cart_items where user_id = $1 and dish_id = $2', [user.id, dishId]);
        else {
          assertOrderable(user, item, loaded.restaurant!, loaded.rules);
          await q.query('update cart_items set quantity = $3 where user_id = $1 and dish_id = $2', [user.id, dishId, quantity]);
        }
      });
    },

    clear(user: User) {
      return mutate(user, (q) => empty(q, user.id));
    },

    /** Limits for this order only. Allergens and diet can be added but not removed until the cart is cleared or ordered. */
    setLimits(user: User, input: LimitsInput) {
      return mutate(user, async (q, { cart }) => {
        const allergens = [...new Set([...cart.limit_allergens, ...normalizeAllergens(input.avoid_allergens ?? [])])];
        const diet = input.diet && cart.limit_diet ? stricterDiet(input.diet, cart.limit_diet) : input.diet ?? cart.limit_diet;
        await q.query('update carts set limit_allergens = $2, limit_diet = $3, limit_total = $4 where user_id = $1',
          [user.id, allergens, diet, input.max_total === undefined ? cart.limit_total : input.max_total || null]);
      });
    },

    async share(user: User) {
      const code = randomBytes(12).toString('base64url');
      const { rows } = await db.query<{ share_code: string }>(
        'update carts set share_code = coalesce(share_code, $2) where user_id = $1 returning share_code', [user.id, code]);
      return rows[0]!.share_code;
    },
    async ownerOfShare(code: string) {
      const { rows } = await db.query<{ user_id: string }>('select user_id from carts where share_code = $1', [code]);
      if (!rows[0]) throw new TwiggyError('NOT_FOUND', 'This group order link is no longer active.');
      return rows[0].user_id;
    },

    empty,
    untrackedAllergens: (rules: Rules) => rules.allergens.filter((a) => !isTracked(a)),
  };

  async function empty(q: Queryable, userId: string) {
    await q.query('delete from cart_items where user_id = $1', [userId]);
    await q.query(
      `update carts set restaurant_id = null, limit_allergens = '{}', limit_diet = null, limit_total = null, share_code = null where user_id = $1`,
      [userId]);
  }
}
export type CartService = ReturnType<typeof cartService>;
export type CartView = Awaited<ReturnType<CartService['get']>>;
