import { rupees, type Order } from './api';
import { Food } from './Food';

const STAGES = [['PLACED', 'Placed'], ['ACCEPTED', 'Accepted'], ['PREPARING', 'Cooking'], ['OUT_FOR_DELIVERY', 'On the way'], ['DELIVERED', 'Delivered']] as const;

/** The same in one line, for the bar at the bottom of a phone. */
export const ORDER_NOW: Record<string, string> = { PLACED: 'Order placed', ACCEPTED: 'Order accepted', PREPARING: 'Your food is cooking', OUT_FOR_DELIVERY: 'Your order is on its way' };

/** One order and where it is now. The status is pushed from the server. */
export function OrderCard({ order, onCancel }: { order: Order; onCancel: () => void }) {
  const at = STAGES.findIndex(([s]) => s === order.status);
  return (
    <div className="order">
      <div className="order-head"><span className="stack">{order.items.slice(0, 3).map((i) => <Food key={i.name} name={i.name} />)}</span><h3>{order.restaurant}, {rupees(order.total)}</h3></div>
      <p>{order.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
      {order.status === 'CANCELLED' ? <p className="over">Cancelled</p> : (
        <ol className="track" aria-label="Order progress">
          {STAGES.map(([s, label], i) => <li key={s} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>{label}</li>)}
        </ol>
      )}
      {(order.status === 'PLACED' || order.status === 'ACCEPTED') && <button className="link" onClick={onCancel}>Cancel order</button>}
    </div>
  );
}
