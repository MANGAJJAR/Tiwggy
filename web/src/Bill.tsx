import { useEffect, useState } from 'react';
import { api, ApiError, DIET_LABEL, rupees, type Cart, type Order, type Preview } from './api';
import { Icon, VegMark } from './bits';
import { Food } from './Food';
import { OrderCard } from './OrderCard';
import { Thali } from './Thali';

/**
 * The live cart, printed as a restaurant bill, and the place to order from. It updates when any client changes the cart.
 * Ordering takes two taps here: "Order" asks the server for a preview of exactly this cart, "Place order" confirms that preview.
 */
export function Bill({ cart, onCart, active, onOrdered, onMore }: { cart: Cart | null; onCart: (c: Cart) => void; active: Order | undefined; onOrdered: () => void; /** absent while Genie is answering */ onMore?: () => void }) {
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState<{ total: number; max_total: number } | null>(null); // above the limit the user gave Genie for this order
  // A preview is for one exact cart. Any change, from anywhere, sends the user back to the cart.
  const contents = JSON.stringify([cart?.items.map((i) => [i.dish_id, i.quantity]), cart?.limits]);
  useEffect(() => { setPreview(null); setOver(null); }, [contents]);
  if (!cart) return null;

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true); setNote('');
    try { await work(); } catch (e) { setNote((e as Error).message); }
    setBusy(false);
  };
  const set = (id: string, quantity: number) => attempt(async () => onCart(await api<Cart>(`/cart/items/${id}`, 'PATCH', { quantity })));
  const review = () => attempt(async () => {
    try { setPreview(await api<Preview>('/orders/preview', 'POST', {})); } catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'OVER_LIMIT') throw e;
      setOver(e.details);
    }
  });
  const raise = () => attempt(async () => {
    onCart(await api<Cart>('/cart/limits', 'PUT', { max_total: over!.total }));
    setPreview(await api<Preview>('/orders/preview', 'POST', {}));
  });
  const place = () => attempt(async () => {
    try {
      await api<Order>('/orders', 'POST', { confirmation_id: preview!.confirmation_id });
      setPreview(null);
      onOrdered();
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.code === 'SECOND_CONFIRMATION_REQUIRED') { setPreview({ ...preview!, second: true, confirmation_id: e.details.confirmation_id }); return; }
      setPreview(null);
      throw new Error(e.code === 'CONFIRMATION_EXPIRED' ? 'That took a while, so please check the order again.' : e.message);
    }
  });
  const share = () => attempt(async () => {
    const { code } = await api<{ code: string }>('/cart/share', 'POST', {});
    const link = `${location.origin}/g/${code}`;
    await navigator.clipboard.writeText(link).then(() => setNote('Group link copied. Friends can add dishes; only you can order.'), () => setNote(link));
  });

  const { limits } = cart;
  const rules = [limits.diet !== 'nonveg' && DIET_LABEL[limits.diet], ...limits.avoid_allergens.map((a) => `No ${a.replace('_', ' ')}`), limits.max_total && `Up to ${rupees(limits.max_total)}`].filter(Boolean);
  return (
    <>
      {cart.items.length === 0 && <div className="cart-empty"><Thali dishes={[]} /><h2>Your plate is empty</h2><p>Add a dish, or tell Genie what you feel like.</p></div>}
      {cart.items.length > 0 && <Thali className="cart-plate" dishes={cart.items.map((i) => i.name)} />}
      <section className={`bill ${cart.items.length ? '' : 'bill-rules'}`} aria-label="Your cart">
        {cart.items.length > 0 && (
          <>
            <header><h2>{cart.restaurant!.name}</h2><p>{cart.restaurant!.cuisine}, arrives in about {cart.eta_minutes} min</p></header>
            <ul>
              {cart.items.map((i) => (
                <li key={i.dish_id}>
                  <Food name={i.name} />
                  <span className="bill-name">{i.name} <VegMark type={i.veg_type} />{i.added_by && <small>Added by {i.added_by}</small>}</span>
                  {preview ? <span className="amount">× {i.quantity}</span> : (
                    <span className="stepper">
                      <button disabled={busy} aria-label={`One less ${i.name}`} onClick={() => set(i.dish_id, i.quantity - 1)}>−</button>
                      <span aria-label="Quantity">{i.quantity}</span>
                      <button aria-label={`One more ${i.name}`} disabled={busy || i.quantity >= 20} onClick={() => set(i.dish_id, i.quantity + 1)}>+</button>
                    </span>
                  )}
                  <span className="amount">{rupees(i.line_total)}</span>
                </li>
              ))}
            </ul>
            {!preview && onMore && <button className="link more-here" onClick={onMore}>Add more from {cart.restaurant!.name}</button>}
            <p className="total"><span>Total</span><span>{rupees(cart.total)}</span></p>
            {!preview && cart.over_budget && <p className="over">{rupees(cart.total - cart.budget!)} over your usual {rupees(cart.budget!)}</p>}
            {preview ? (
              <div className="bill-confirm">
                <p>{preview.second ? <strong>This is above ₹2,000. Order it anyway?</strong> : <>To {preview.deliver_to}, in about {cart.eta_minutes} minutes</>}</p>
                {preview.checks && <ul className="checks" aria-label="Checked by Twiggy">{preview.checks.map((c) => <li key={c.label} className={c.ok ? '' : 'warn'}><Icon name={c.ok ? 'tick' : 'warn'} />{c.label}</li>)}</ul>}
                <button className="primary" disabled={busy} onClick={place}>Place order, {rupees(cart.total)}</button>
                <button className="link" disabled={busy} onClick={() => setPreview(null)}>Back to cart</button>
              </div>
            ) : (
              <>
                {over ? (
                  <div className="other-place" role="alert">
                    <span>{rupees(over.total)} is above the {rupees(over.max_total)} you set for this order.</span>
                    <span className="other-place-actions"><button className="primary" disabled={busy} onClick={raise}>Raise it to {rupees(over.total)}</button><button disabled={busy} onClick={() => setOver(null)}>Keep my limit</button></span>
                  </div>
                ) : <button className="primary" disabled={busy} onClick={review}>Order</button>}
                <div className="bill-actions"><button className="link" disabled={busy} onClick={share}>Order with friends</button><button className="link" disabled={busy} onClick={() => attempt(async () => onCart(await api<Cart>('/cart', 'DELETE')))}>Clear cart</button></div>
              </>
            )}
          </>
        )}
        {rules.length > 0 && !preview && <p className="rules">Always checked: {rules.join(', ')}</p>}
        {note && <p className="note" role="status">{note}</p>}
      </section>
      {active && <OrderCard order={active} onCancel={() => void api(`/orders/${active.order_id}/cancel`, 'POST', {}).then(onOrdered, (e) => setNote(e.message))} />}
    </>
  );
}
