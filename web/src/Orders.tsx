import { useState } from 'react';
import { api, rupees, type Cart, type Order } from './api';
import { Dialog } from './bits';

const STATUS: Record<string, string> = { PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Cooking', OUT_FOR_DELIVERY: 'On the way', DELIVERED: 'Delivered', CANCELLED: 'Cancelled' };
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Past orders. "Order again" fills the cart at today's prices; ordering still takes a preview and a yes. */
export function OrdersDialog({ orders, cart, busy, onCart, onReview, onClose }: { orders: Order[]; cart: Cart | null; busy: boolean; onCart: (c: Cart) => void; onReview: () => void; onClose: () => void }) {
  const [asking, setAsking] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [skipped, setSkipped] = useState<{ name: string; reason: string }[]>([]);
  const review = () => { onClose(); onReview(); };
  async function again(id: string) {
    if (cart?.item_count && asking !== id) { setAsking(id); return; }
    setWorking(true); setError(''); setSkipped([]); setAsking('');
    try {
      const res = await api<{ cart: Cart; skipped: { name: string; reason: string }[] }>(`/orders/${id}/reorder`, 'POST', {});
      onCart(res.cart);
      if (res.skipped.length) setSkipped(res.skipped); else review();
    } catch (e) { setError((e as Error).message); }
    setWorking(false);
  }
  return (
    <Dialog title="Your orders" onClose={onClose}>
      {error && <p className="error" role="alert">{error}</p>}
      {skipped.length > 0 && (
        <div className="made" role="status">
          <p>Left out: {skipped.map((s) => `${s.name}, which ${s.reason}`).join('; ')}. The rest is in your cart.</p>
          <button className="primary" disabled={busy} onClick={review}>Go to cart</button>
        </div>
      )}
      {orders.length === 0 ? <p>No orders yet. Tell Genie what you want, and your orders will be listed here.</p> : (
        <ul className="past">
          {orders.map((o) => (
            <li key={o.order_id}>
              <div>
                <h3>{o.restaurant}, {rupees(o.total)}</h3>
                <p>{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
                <p className="hint">{when(o.placed_at)}, {STATUS[o.status]?.toLowerCase()}</p>
              </div>
              <button disabled={busy || working} onClick={() => again(o.order_id)}>{asking === o.order_id ? 'Replace your cart?' : 'Order again'}</button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
