import { useEffect, useState } from 'react';
import { AddButton } from './AddButton';
import { api, rupees, type Cart, type Suggested } from './api';
import { VegMark } from './bits';
import { Food } from './Food';

/** Real dishes for this weather, this hour and this person, each ready to add. Nothing is ordered until the user orders the cart. */
export function Suggestions({ cart, onCart }: { cart: Cart | null; onCart: (c: Cart) => void }) {
  const [data, setData] = useState<Suggested | null>(null);
  useEffect(() => { api<Suggested>('/suggestions').then(setData, () => {}); }, []);
  if (!data?.ideas.length) return null;
  return (
    <section className="ideas" aria-label="Suggestions for right now">
      <h2>{data.headline}</h2>
      <ul>
        {data.ideas.map((i) => (
          <li key={i.dish_id}>
            <Food name={i.name} />
            <span className="idea-title">{i.title}</span>
            <span className="idea-dish">{i.name} <VegMark type={i.veg_type} /></span>
            <span className="hint">{i.restaurant}. {i.reason}.</span>
            <span className="idea-foot"><span className="amount">{rupees(i.price)}</span><AddButton dishId={i.dish_id} name={i.name} restaurant={i.restaurant} cart={cart} onCart={onCart} /></span>
          </li>
        ))}
      </ul>
      {data.weather && <p className="hint">Weather from <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a></p>}
    </section>
  );
}
