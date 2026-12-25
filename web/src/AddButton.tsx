import { useState } from 'react';
import { api, ApiError, type Cart } from './api';

/** "Add to cart", and once it is there, how many. Works without any AI; the server checks diet, allergies and opening on every tap. */
export function AddButton({ dishId, name, restaurant, cart, onCart }: { dishId: string; name: string; restaurant: string; cart: Cart | null; onCart: (c: Cart) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [otherPlace, setOtherPlace] = useState(false);
  const quantity = cart?.items.find((i) => i.dish_id === dishId)?.quantity ?? 0;

  async function run(request: () => Promise<Cart>) {
    setBusy(true); setProblem(''); setOtherPlace(false);
    try { onCart(await request()); } catch (e) {
      if (e instanceof ApiError && e.code === 'DIFFERENT_RESTAURANT') setOtherPlace(true); else setProblem((e as Error).message);
    }
    setBusy(false);
  }
  const add = (replace_cart = false) => run(() => api<Cart>('/cart/items', 'POST', { dish_id: dishId, quantity: 1, replace_cart }));
  const set = (n: number) => run(() => api<Cart>(`/cart/items/${dishId}`, 'PATCH', { quantity: n }));

  if (otherPlace) {
    return (
      <span className="other-place" role="alert">
        <span>Your cart is from {cart?.restaurant?.name}. One order comes from one restaurant.</span>
        <span className="other-place-actions"><button className="primary" disabled={busy} onClick={() => add(true)}>Start a new cart from {restaurant}</button><button disabled={busy} onClick={() => setOtherPlace(false)}>Keep my cart</button></span>
      </span>
    );
  }
  return (
    <span className="add">
      {quantity === 0 ? <button className="add-button" disabled={busy} aria-label={`Add ${name} from ${restaurant} to cart`} onClick={() => add()}>Add to cart</button> : (
        <span className="stepper">
          <button disabled={busy} aria-label={`One less ${name}`} onClick={() => set(quantity - 1)}>−</button>
          <span aria-live="polite" aria-label={`${quantity} in cart`}>{quantity}</span>
          <button disabled={busy || quantity >= 20} aria-label={`One more ${name}`} onClick={() => set(quantity + 1)}>+</button>
        </span>
      )}
      {problem && <span className="error" role="alert">{problem}</span>}
    </span>
  );
}
