import { useState } from 'react';
import { api, rupees, type Approval } from './api';
import { Icon, VegMark } from './bits';
import { Food } from './Food';

/** An outside assistant wants to order. Only a tap here places it; the assistant's own word is not enough. */
export function ApprovalCard({ ask, onDone }: { ask: Approval; onDone: (approved: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [second, setSecond] = useState(ask.second);
  async function answer(approve: boolean) {
    setBusy(true); setError('');
    try {
      const res = await api<{ second?: boolean }>(`/approvals/${ask.id}`, 'POST', { approve });
      if (res.second) setSecond(true); else onDone(approve);
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }
  return (
    <section className="approval" role="alertdialog" aria-label={`${ask.assistant} wants to order`}>
      <h2>{second ? `This is above ₹2,000. Approve ${rupees(ask.cart.total)}?` : `${ask.assistant} wants to order for you`}</h2>
      <p>{ask.cart.restaurant?.name}, to {ask.deliver_to}, in about {ask.cart.eta_minutes} minutes</p>
      <ul>{ask.cart.items.map((i) => <li key={i.dish_id}><Food name={i.name} /><span>{i.quantity} × {i.name} <VegMark type={i.veg_type} /></span><span className="amount">{rupees(i.line_total)}</span></li>)}</ul>
      <ul className="checks" aria-label="Checked by Twiggy">{ask.checks.map((c) => <li key={c.label} className={c.ok ? '' : 'warn'}><Icon name={c.ok ? 'tick' : 'warn'} />{c.label}</li>)}</ul>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="preview-actions">
        <button className="primary" disabled={busy} onClick={() => answer(true)}>Approve, {rupees(ask.cart.total)}</button>
        <button disabled={busy} onClick={() => answer(false)}>Decline</button>
      </div>
    </section>
  );
}
