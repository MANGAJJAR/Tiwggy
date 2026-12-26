import { useState } from 'react';
import { rupees, type Cart, type OptionGroup } from './api';
import { AddButton } from './AddButton';
import { VegMark } from './bits';
import { Food } from './Food';

const FIRST = 4;
const HEAT = ['No spice', 'Mild', 'Mild', 'Medium', 'Spicy', 'Very spicy'];

function Group({ group, cart, onCart }: { group: OptionGroup; cart: Cart | null; onCart: (c: Cart) => void }) {
  const [all, setAll] = useState(false);
  const byCuisine = group.by === 'cuisine'; // the full list: every dish shows, each with its own restaurant
  const shown = all || byCuisine ? group.dishes : group.dishes.slice(0, FIRST);
  return (
    <section className="option-group" aria-label={group.title}>
      <h3>{group.title}{group.restaurant_id && cart?.restaurant?.restaurant_id === group.restaurant_id && <small>Your cart is from here</small>}</h3>
      <ul>
        {shown.map((d) => (
          <li key={d.dish_id}>
            <Food name={d.name} />
            <span className="option-name">{d.name} <VegMark type={d.veg_type} />
              <small>{[byCuisine ? d.restaurant : '', `rated ${d.rating}`, `about ${d.eta_minutes} min`, d.spice_level === null ? '' : HEAT[d.spice_level]!.toLowerCase(), d.allergens.length ? `contains ${d.allergens.join(', ').replaceAll('_', ' ')}` : ''].filter(Boolean).join(', ').replace(/^./, (c) => c.toUpperCase())}</small>
            </span>
            <span className="amount">{rupees(d.price)}</span>
            <AddButton dishId={d.dish_id} name={d.name} restaurant={d.restaurant} cart={cart} onCart={onCart} />
          </li>
        ))}
      </ul>
      {group.dishes.length > shown.length && <button className="link" onClick={() => setAll(true)}>Show all {group.dishes.length} from {group.title}</button>}
    </section>
  );
}

/** What Genie found, to choose from. Open when the user is choosing; folded away when Genie already picked something. */
export function Options({ groups, open, cart, onCart }: { groups: OptionGroup[]; open: boolean; cart: Cart | null; onCart: (c: Cart) => void }) {
  const list = groups.map((g) => <Group key={g.title} group={g} cart={cart} onCart={onCart} />);
  if (open) return <div className="options-found">{list}</div>;
  return <details className="options-found"><summary>See other options</summary>{list}</details>;
}
