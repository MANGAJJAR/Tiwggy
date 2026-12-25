/** A dish some tool returned this turn, with the restaurant it comes from. */
export interface Candidate { dish_id: string; name: string; price: number; veg_type: string; rating: number; spice_level: number | null; allergens: string[]; eta_minutes: number; restaurant_id: string; restaurant: string; /** set when the list is one of each kind */ cuisine?: string }
export interface OptionGroup { title: string; by: 'restaurant' | 'cuisine'; restaurant_id: string | null; dishes: Candidate[] }

/** Collects dishes the user may have. Everything here already passed the diet and allergy rules inside the tool. */
export function addCandidates(into: Candidate[], tool: string, body: any) {
  const add = (d: any, restaurant_id: string, restaurant: string, cuisine?: string) => {
    if (into.some((c) => c.dish_id === d.dish_id)) return;
    into.push({
      dish_id: d.dish_id, name: d.name, price: d.price, veg_type: d.veg_type, rating: d.rating, spice_level: d.spice_level ?? null,
      allergens: d.allergens ?? [], eta_minutes: d.eta_minutes, restaurant_id, restaurant, ...(cuisine ? { cuisine } : {}),
    });
  };
  if (tool === 'search_restaurants') {
    for (const r of body.restaurants) for (const d of r.dishes) add(d, r.restaurant_id, r.name);
    for (const a of body.alternatives) add(a, a.restaurant_id, a.restaurant);
  } else if (tool === 'get_menu' && body.can_order) {
    for (const d of body.dishes) if (d.allowed) add(d, body.restaurant.restaurant_id, body.restaurant.name);
  } else if (tool === 'list_dishes') for (const d of body.dishes) add(d, d.restaurant_id, d.restaurant, d.cuisine);
  else if (tool === 'get_suggestions') for (const i of body.ideas) add(i, i.restaurant_id, i.restaurant);
}

const MAX_RESTAURANTS = 5, MAX_DISHES = 25;
/**
 * Grouped by restaurant, because one order comes from one restaurant, with the one already in the cart first.
 * A list of every kind of dish is grouped by cuisine instead: there the question is what exists, not where.
 */
export function toOptions(candidates: Candidate[], opts: { first?: string; without: string[] }): OptionGroup[] {
  const kinds = candidates.filter((c) => c.cuisine);
  if (kinds.length) {
    return [...Map.groupBy(kinds, (c) => c.cuisine!)].map(([title, dishes]) => ({ title, by: 'cuisine' as const, restaurant_id: null, dishes }));
  }
  return [...Map.groupBy(candidates.filter((c) => !opts.without.includes(c.dish_id)), (c) => c.restaurant_id)]
    .sort(([a], [b]) => Number(b === opts.first) - Number(a === opts.first))
    .slice(0, MAX_RESTAURANTS)
    .map(([restaurant_id, list]) => ({ title: list[0]!.restaurant, by: 'restaurant' as const, restaurant_id, dishes: list.slice(0, MAX_DISHES) }));
}
