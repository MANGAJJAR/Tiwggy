import type { Db } from '../db.ts';
import { normalizeAllergens } from '../domain/food.ts';
import { authService, type User } from './auth.ts';
import { cartService } from './cart.ts';
import { catalogService, type SearchInput } from './catalog.ts';
import { orderService } from './orders.ts';
import { suggestService } from './suggest.ts';

export function createServices(db: Db) {
  const auth = authService(db);
  const catalog = catalogService(db);
  const carts = cartService(db, catalog);
  const orders = orderService(db, carts);
  return {
    db, auth, catalog, carts, orders, suggest: suggestService({ catalog, carts, orders }),
    async search(user: User, input: SearchInput) {
      const rules = await carts.rules(user);
      const allergens = [...new Set([...rules.allergens, ...normalizeAllergens(input.avoid_allergens ?? [])])];
      return catalog.search(user, input, { ...rules, allergens });
    },
  };
}
export type Services = ReturnType<typeof createServices>;
