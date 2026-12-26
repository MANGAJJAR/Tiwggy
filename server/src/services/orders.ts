import { config } from '../config.ts';
import type { Db, Queryable } from '../db.ts';
import { violations } from '../domain/food.ts';
import { TwiggyError } from '../errors.ts';
import { publish } from '../events.ts';
import { newId, type User } from './auth.ts';
import type { CartService, LoadedCart } from './cart.ts';

export const LIFECYCLE = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type OrderStatus = (typeof LIFECYCLE)[number] | 'CANCELLED';
/** How long the simulator keeps an order in each status, in seconds. */
const STAGE_SECONDS: Partial<Record<OrderStatus, number>> = { PLACED: 30, ACCEPTED: 30, PREPARING: 60, OUT_FOR_DELIVERY: 90 };
const CANCELLABLE: OrderStatus[] = ['PLACED', 'ACCEPTED'];

interface OrderRow {
  id: string; user_id: string; restaurant_id: string; status: OrderStatus; total: number; eta_minutes: number;
  deliver_to: string; placed_at: Date; status_at: Date; restaurant: string;
}
const iso = (d: Date | string) => new Date(d).toISOString();

export function orderService(db: Db, carts: CartService) {
  /** Everything that must be true of a cart, checked at preview and again when the order is placed. */
  function assertCheckout(user: User, loaded: LoadedCart) {
    if (!loaded.items.length || !loaded.restaurant) throw new TwiggyError('EMPTY_CART', 'The cart is empty. Add a dish first.');
    for (const item of loaded.items) carts.assertOrderable(user, item, loaded.restaurant, loaded.rules);
    const max = loaded.cart.limit_total;
    if (max !== null && loaded.total > max) {
      throw new TwiggyError('OVER_LIMIT', `The total is ₹${loaded.total}, above the ₹${max} limit the user set for this order. Choose something cheaper, or ask the user whether to raise the limit.`,
        { total: loaded.total, max_total: max });
    }
  }

  /** What was verified, for people to read. Call it only after assertCheckout: every "ok" is a rule that has just passed. */
  function safetyChecks(user: User, loaded: LoadedCart): { label: string; ok: boolean }[] {
    const { diet, allergens } = loaded.rules;
    const unverified = carts.untrackedAllergens(loaded.rules);
    const { budget } = user.profile;
    const max = loaded.cart.limit_total;
    const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
    return [
      ...(diet === 'nonveg' ? [] : [{ label: { jain: 'Jain-friendly', veg: 'Vegetarian', eggetarian: 'No meat or fish' }[diet], ok: true }]),
      ...allergens.map((a) => (unverified.includes(a) ? { label: `Menu data does not cover ${a}`, ok: false } : { label: `No ${a.replace('_', ' ')} listed`, ok: true })),
      ...(max === null ? [] : [{ label: `Within your ${rupees(max)} limit`, ok: true }]),
      ...(budget === null ? [] : [loaded.total > budget
        ? { label: `${rupees(loaded.total - budget)} over your usual budget`, ok: false } : { label: `Within your ${rupees(budget)} budget`, ok: true }]),
      { label: 'Restaurant is open', ok: true },
    ];
  }

  async function issueConfirmation(q: Queryable, user: User, loaded: LoadedCart, stage: 1 | 2) {
    // Only the newest preview counts: older ids die as soon as a new one exists.
    await q.query('update confirmations set expires_at = now() where user_id = $1 and used_at is null and expires_at > now()', [user.id]);
    const id = newId('conf', 16);
    const expires = new Date(Date.now() + config.confirmationTtlMs);
    await q.query('insert into confirmations (id, user_id, stage, cart_hash, total, expires_at) values ($1,$2,$3,$4,$5,$6)',
      [id, user.id, stage, loaded.hash, loaded.total, expires]);
    return { confirmation_id: id, expires_at: expires.toISOString() };
  }

  async function describe(row: OrderRow, q: Queryable = db) {
    const items = (await q.query('select dish_id, name, unit_price, quantity from order_items where order_id = $1 order by dish_id', [row.id])).rows;
    const events = (await q.query<{ status: OrderStatus; at: Date }>('select status, at from order_events where order_id = $1 order by at', [row.id])).rows;
    const elapsed = (Date.now() - new Date(row.placed_at).getTime()) / 60_000;
    const done = row.status === 'DELIVERED' || row.status === 'CANCELLED';
    return {
      order_id: row.id, status: row.status, restaurant: row.restaurant, items, total: row.total, currency: 'INR' as const,
      deliver_to: row.deliver_to, eta_minutes: row.eta_minutes, minutes_remaining: done ? 0 : Math.max(1, Math.ceil(row.eta_minutes - elapsed)),
      placed_at: iso(row.placed_at), can_cancel: CANCELLABLE.includes(row.status),
      history: events.map((e) => ({ status: e.status, at: iso(e.at) })),
    };
  }

  const SELECT = 'select o.*, r.name as restaurant from orders o join restaurants r on r.id = o.restaurant_id';

  async function find(user: User, orderId: string | undefined, q: Queryable = db) {
    const { rows } = orderId
      ? await q.query<OrderRow>(`${SELECT} where o.user_id = $1 and o.id = $2`, [user.id, orderId])
      : await q.query<OrderRow>(`${SELECT} where o.user_id = $1 order by o.placed_at desc limit 1`, [user.id]);
    if (!rows[0]) throw new TwiggyError('NOT_FOUND', orderId ? 'No such order for this user.' : 'This user has no orders yet.');
    return rows[0];
  }

  /**
   * Moves every due order forward. Status is a function of elapsed time, so orders catch up
   * after a restart, and the `status = $2` guard makes concurrent runs harmless.
   */
  async function advance() {
    const { rows } = await db.query<OrderRow>(`${SELECT} where o.status not in ('DELIVERED','CANCELLED')`);
    for (const row of rows) {
      let status = row.status;
      let since = new Date(row.status_at).getTime();
      while (STAGE_SECONDS[status] !== undefined) {
        const due = since + (STAGE_SECONDS[status]! * 1000) / config.simulatorSpeed;
        if (due > Date.now()) break;
        const next: OrderStatus = LIFECYCLE[LIFECYCLE.indexOf(status as never) + 1]!;
        const moved = await db.tx(async (q) => {
          const res = await q.query('update orders set status = $3, status_at = $4 where id = $1 and status = $2 returning id', [row.id, status, next, new Date(due)]);
          if (res.rows.length) await q.query('insert into order_events (order_id, status, at) values ($1,$2,$3) on conflict do nothing', [row.id, next, new Date(due)]);
          return res.rows.length > 0;
        });
        if (!moved) break;
        status = next;
        since = due;
        publish(row.user_id, { type: 'order', order: { id: row.id, status, restaurant: row.restaurant } });
      }
    }
  }

  type Confirmation = { stage: 1 | 2; cart_hash: string; expires_at: Date; used_at: Date | null };
  /** The id exists, is this user's, is unused and fresh, and the cart is still exactly what was previewed. */
  async function checkConfirmation(q: Queryable, user: User, confirmationId: string, loaded: LoadedCart): Promise<Confirmation> {
    const { rows } = await q.query<Confirmation>('select stage, cart_hash, expires_at, used_at from confirmations where id = $1 and user_id = $2 for update', [confirmationId, user.id]);
    const conf = rows[0];
    if (!conf) throw new TwiggyError('CONFIRMATION_INVALID', 'Unknown confirmation_id. Call preview_order, show the preview, and use the id it returns.');
    if (conf.used_at) throw new TwiggyError('CONFIRMATION_USED', 'This confirmation_id was already used. Call preview_order for a new order.');
    if (new Date(conf.expires_at).getTime() <= Date.now()) throw new TwiggyError('CONFIRMATION_EXPIRED', 'This confirmation_id has expired or was replaced by a newer preview. Call preview_order again and ask the user again.');
    if (conf.cart_hash !== loaded.hash) throw new TwiggyError('CART_CHANGED', 'The cart or address changed after this preview. Call preview_order again and ask the user again.');
    assertCheckout(user, loaded);
    return conf;
  }

  const service = {
    advance,

    async preview(user: User) {
      return db.tx(async (q) => {
        const loaded = await carts.load(user, q, true);
        assertCheckout(user, loaded);
        const cart = carts.view(user, loaded);
        const confirmation = await issueConfirmation(q, user, loaded, 1);
        const unverified = carts.untrackedAllergens(loaded.rules);
        const warnings = [
          cart.over_budget && `The total ₹${cart.total} is above the user's usual budget of ₹${cart.budget}. Point this out.`,
          cart.needs_second_confirmation && `The total is above ₹${config.highValueThreshold}, so the user will be asked to confirm twice.`,
          unverified.length && `The menu data has no information about: ${unverified.join(', ')}. Tell the user this could not be checked.`,
        ].filter((w): w is string => Boolean(w));
        return {
          ...confirmation, cart, deliver_to: user.profile.address_line, checks: safetyChecks(user, loaded), warnings,
          next_step: 'Show this preview to the user and wait for a clear yes. Only then call place_order with this confirmation_id.',
        };
      });
    },

    async place(user: User, confirmationId: string) {
      const outcome = await db.tx(async (q) => {
        // The cart lock serialises concurrent attempts by the same user.
        const loaded = await carts.load(user, q, true);
        const conf = await checkConfirmation(q, user, confirmationId, loaded);

        await q.query('update confirmations set used_at = now() where id = $1', [confirmationId]);
        if (loaded.total > config.highValueThreshold && conf.stage === 1) {
          return { second: await issueConfirmation(q, user, loaded, 2), total: loaded.total };
        }

        const cart = carts.view(user, loaded);
        const id = newId('ord');
        await q.query('insert into orders (id, user_id, restaurant_id, confirmation_id, status, total, eta_minutes, deliver_to) values ($1,$2,$3,$4,$5,$6,$7,$8)',
          [id, user.id, loaded.restaurant!.id, confirmationId, 'PLACED', loaded.total, cart.eta_minutes, user.profile.address_line]);
        for (const i of loaded.items) {
          await q.query('insert into order_items (order_id, dish_id, name, unit_price, quantity) values ($1,$2,$3,$4,$5)', [id, i.id, i.name, i.price, i.quantity]);
        }
        await q.query(`insert into order_events (order_id, status) values ($1, 'PLACED')`, [id]);
        await carts.empty(q, user.id);
        return { order: await describe(await find(user, id, q), q) };
      });

      // Raised outside the transaction so the second-stage id it carries is committed.
      if (outcome.second) {
        throw new TwiggyError('SECOND_CONFIRMATION_REQUIRED',
          `NOT placed yet. The total is ₹${outcome.total}, above ₹${config.highValueThreshold}. Tell the user the total and ask again. Only after a second yes, call place_order with the new confirmation_id in this response.`,
          { ...outcome.second, total: outcome.total });
      }
      const order = outcome.order!;
      publish(user.id, { type: 'cart' });
      publish(user.id, { type: 'order', order: { id: order.order_id, status: order.status, restaurant: order.restaurant } });
      return order;
    },

    /**
     * An assistant with an "ask first" token gets this instead of `place`. The server cannot see whether the assistant
     * asked anyone, so the order waits until the user approves it in Twiggy. Calling again with the same id reports the answer.
     */
    async placeWithApproval(user: User, confirmationId: string) {
      const asked = (await db.query<{ status: string; order_id: string | null }>('select status, order_id from approvals where requested_id = $1 and user_id = $2', [confirmationId, user.id])).rows[0];
      if (asked?.order_id) return service.track(user, asked.order_id);
      if (asked?.status === 'declined') throw new TwiggyError('APPROVAL_DECLINED', 'The user declined this order in Twiggy. Nothing was ordered. Ask what they would like instead.');
      if (!asked) {
        await db.tx(async (q) => {
          await checkConfirmation(q, user, confirmationId, await carts.load(user, q, true));
          await q.query('insert into approvals (id, user_id, requested_id, confirmation_id, assistant) values ($1,$2,$3,$3,$4)', [newId('apr'), user.id, confirmationId, user.via?.label || 'An assistant']);
        });
        publish(user.id, { type: 'approval' });
      }
      throw new TwiggyError('APPROVAL_PENDING',
        'NOT placed yet. The order is waiting in the user\'s Twiggy app, and only they can approve it there. Tell them to open Twiggy and approve it. When they say they have, call place_order again with the same confirmation_id to get the result.');
    },

    /** Requests the user can still answer, each with exactly what would be ordered. */
    async approvals(user: User) {
      const loaded = await carts.load(user);
      const { rows } = await db.query<{ id: string; assistant: string; created_at: Date; expires_at: Date; stage: number }>(
        `select a.id, a.assistant, a.created_at, c.expires_at, c.stage from approvals a join confirmations c on c.id = a.confirmation_id
         where a.user_id = $1 and a.status = 'pending' and c.used_at is null and c.expires_at > now() and c.cart_hash = $2 order by a.created_at desc limit 1`, [user.id, loaded.hash]);
      return rows.map((a) => ({
        id: a.id, assistant: a.assistant, asked_at: iso(a.created_at), expires_at: iso(a.expires_at), second: a.stage === 2,
        cart: carts.view(user, loaded), deliver_to: user.profile.address_line, checks: safetyChecks(user, loaded),
      }));
    },

    /** The user's own answer. Above the high-value threshold one tap is not enough: `second` asks for another. */
    async answerApproval(user: User, id: string, approve: boolean) {
      const { rows } = await db.query<{ confirmation_id: string }>(`select confirmation_id from approvals where id = $1 and user_id = $2 and status = 'pending'`, [id, user.id]);
      if (!rows[0]) throw new TwiggyError('NOT_FOUND', 'This request was already answered.');
      if (!approve) {
        await db.query(`update approvals set status = 'declined' where id = $1 and status = 'pending'`, [id]);
        await db.query('update confirmations set expires_at = now() where id = $1 and used_at is null', [rows[0].confirmation_id]);
        publish(user.id, { type: 'approval' });
        return { declined: true };
      }
      try {
        const order = await service.place(user, rows[0].confirmation_id);
        await db.query(`update approvals set status = 'approved', order_id = $2 where id = $1`, [id, order.order_id]);
        publish(user.id, { type: 'approval' });
        return { order };
      } catch (err) {
        if (!(err instanceof TwiggyError) || err.code !== 'SECOND_CONFIRMATION_REQUIRED') throw err;
        await db.query('update approvals set confirmation_id = $2 where id = $1', [id, err.details.confirmation_id]);
        return { second: true, total: err.details.total };
      }
    },

    async track(user: User, orderId?: string) {
      await advance();
      return describe(await find(user, orderId));
    },

    async list(user: User, limit = 10) {
      await advance();
      const { rows } = await db.query<OrderRow>(`${SELECT} where o.user_id = $1 order by o.placed_at desc limit $2`, [user.id, limit]);
      return Promise.all(rows.map((r) => describe(r)));
    },

    async reorder(user: User, orderId: string) {
      const past = await describe(await find(user, orderId));
      return carts.refill(user, past.items as { dish_id: string; quantity: number }[]);
    },

    async cancel(user: User, orderId: string) {
      await advance();
      const row = await find(user, orderId);
      const cancelled = await db.tx(async (q) => {
        const res = await q.query(
          `update orders set status = 'CANCELLED', status_at = now() where id = $1 and user_id = $2 and status = any($3) returning id`,
          [orderId, user.id, CANCELLABLE]);
        if (res.rows.length) await q.query(`insert into order_events (order_id, status) values ($1, 'CANCELLED')`, [orderId]);
        return res.rows.length > 0;
      });
      if (!cancelled) {
        throw new TwiggyError('NOT_CANCELLABLE', row.status === 'CANCELLED' ? 'This order is already cancelled.'
          : `This order is ${row.status}. Orders can be cancelled only until the restaurant starts preparing them.`);
      }
      publish(user.id, { type: 'order', order: { id: orderId, status: 'CANCELLED', restaurant: row.restaurant } });
      return describe(await find(user, orderId));
    },

    /** What this user usually orders, with each dish re-checked against today's rules and opening status. */
    async usual(user: User, restaurantName?: string) {
      const rules = await carts.rules(user);
      const { rows } = await db.query(
        `select d.id as dish_id, d.name, d.price, d.veg_type, d.jain_friendly, d.allergens, r.id as restaurant_id, r.name as restaurant,
                r.is_open, r.city, count(*)::int as times_ordered,
                mode() within group (order by i.quantity) as usual_quantity
         from orders o join order_items i on i.order_id = o.id join dishes d on d.id = i.dish_id join restaurants r on r.id = d.restaurant_id
         where o.user_id = $1 and o.status <> 'CANCELLED' and ($2::text is null or r.name ilike '%' || $2 || '%')
         group by d.id, r.id order by times_ordered desc, max(o.placed_at) desc limit 5`,
        [user.id, restaurantName?.replace(/[%_\\]/g, '') || null]);
      return rows.map((r: any) => ({
        dish_id: r.dish_id, name: r.name, price: r.price, restaurant_id: r.restaurant_id, restaurant: r.restaurant,
        times_ordered: r.times_ordered, usual_quantity: Number(r.usual_quantity),
        available: r.is_open && r.city === user.profile.city && violations(r, rules).length === 0,
      }));
    },
  };
  return service;
}
export type OrderService = ReturnType<typeof orderService>;
