import '@fontsource-variable/anek-latin/wdth.css';
import '@fontsource-variable/anek-devanagari/wght.css';
import './styles.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AiKeyDialog, ConnectDialog, ProfileDialog, Welcome } from './Account';
import { api, ApiError, rupees, SESSION_ENDED, savedAiKey, saveAiKey, streamChat, type Approval, type Cart, type Entry, type Me, type Meta, type Order } from './api';
import { ApprovalCard } from './Approvals';
import { Bill } from './Bill';
import { Icon } from './bits';
import { Chat } from './Chat';
import { GroupPage } from './Group';
import { OrdersDialog } from './Orders';
import { ORDER_NOW } from './OrderCard';
import { RoguePage } from './Rogue';
import { speak } from './voice';

function App() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [checked, setChecked] = useState(false);
  const [offline, setOffline] = useState('');
  const [ended, setEnded] = useState(false);
  const load = useCallback(async () => {
    try {
      setMeta(await api<Meta>('/meta'));
      setMe(await api<Me>('/me').catch((e: ApiError) => { if (e.status === 401) return null; throw e; }));
    } catch (e) { setOffline((e as Error).message); }
    setChecked(true);
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!me || meta?.temporary) return; // without a shared database the next request may well be recognised again
    const leave = () => { setMe(null); setEnded(true); };
    window.addEventListener(SESSION_ENDED, leave);
    return () => window.removeEventListener(SESSION_ENDED, leave);
  }, [me, meta]);
  if (offline) return <main className="group"><h1>{offline}</h1></main>;
  if (!checked || !meta) return null;
  return me ? <Home key={me.id} me={me} meta={meta} setMe={setMe} /> : <Welcome meta={meta} ended={ended} onDone={() => { setEnded(false); void load(); }} />;
}

function Home({ me, meta, setMe }: { me: Me; meta: Meta; setMe: (me: Me | null) => void }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Record<string, Order>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<'profile' | 'connect' | 'key' | 'orders' | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as Element).closest('.menu-button')) setMenuOpen(false); // that button toggles by itself
    };
    document.addEventListener('click', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', close); };
  }, [menuOpen]);
  const [aiKey, setAiKey] = useState(savedAiKey);
  const needsKey = !meta.genie && aiKey === null;
  const [aloud, setAloud] = useState(() => localStorage.getItem('aloud') === '1');
  const [billOpen, setBillOpen] = useState(false);
  const aloudRef = useRef(aloud);
  aloudRef.current = aloud;
  const toggleAloud = () => { setAloud(!aloud); localStorage.setItem('aloud', aloud ? '0' : '1'); if (aloud) speechSynthesis.cancel(); };

  const [asks, setAsks] = useState<Approval[]>([]);
  const refreshAsks = useCallback(() => api<Approval[]>('/approvals').then(setAsks, () => {}), []);
  // Answers can arrive out of order, and a late one must not bring back a cart that has already been ordered.
  const cartVersion = useRef(0);
  const showCart = useCallback((c: Cart) => { cartVersion.current++; setCart(c); }, []);
  const refreshCart = useCallback(() => {
    const version = ++cartVersion.current;
    return api<Cart>('/cart').then((c) => { if (version === cartVersion.current) setCart(c); }, () => {});
  }, []);
  const refreshOrders = useCallback(() => api<Order[]>('/orders').then((list) => setOrders(Object.fromEntries(list.map((o) => [o.order_id, o]))), () => {}), []);
  useEffect(() => {
    void refreshCart(); void refreshOrders(); void refreshAsks();
    api<Entry[]>('/chat').then(setEntries, () => {});
    if (!meta.live) {
      const timer = setInterval(() => { if (document.visibilityState === 'visible') { void refreshOrders(); void refreshAsks(); void refreshCart(); } }, 6000);
      return () => clearInterval(timer);
    }
    const events = new EventSource('/api/events');
    events.onopen = () => { void refreshCart(); void refreshOrders(); void refreshAsks(); }; // also catches up after a reconnect
    events.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === 'cart') { void refreshCart(); void refreshAsks(); }
      if (e.type === 'approval') void refreshAsks();
      if (e.type === 'order') {
        void refreshOrders();
        if (aloudRef.current && e.order.status === 'OUT_FOR_DELIVERY') speak(`Your order from ${e.order.restaurant} is on the way.`);
      }
    };
    return () => events.close();
  }, [refreshCart, refreshOrders, refreshAsks, meta.live]);

  async function say(message: string) {
    setBusy(true); setError(''); setBillOpen(false);
    setEntries((list) => [...list, { role: 'user', text: message }, { role: 'assistant', text: '', tools: [] }]);
    const update = (fn: (e: Entry) => Entry) => setEntries((list) => [...list.slice(0, -1), fn(list.at(-1)!)]);
    let reply = '';
    let afterTool = false;
    try {
      await streamChat(message, (e) => {
        if (e.type === 'text') {
          const gap = afterTool && reply ? '\n\n' : '';
          afterTool = false;
          reply += gap + e.delta;
          update((x) => ({ ...x, text: reply }));
        } else if (e.type === 'tool-start') {
          afterTool = true;
          update((x) => ({ ...x, tools: [...x.tools!, { id: e.id, tool: e.tool, args: e.args, ok: true, summary: '', ms: 0, by: 'model', running: true }] }));
        } else if (e.type === 'tool-end') {
          update((x) => ({
            ...x, tools: x.tools!.map((t) => (t.id === e.trace.id ? e.trace : t)),
            ...(e.trace.tool === 'place_order' && e.trace.ok ? { order: e.result, preview: undefined } : e.result ? { preview: e.result } : {}),
          }));
          // Without a connection that pushes changes, this fills the plate while Genie is still writing.
          if (!meta.live && ['add_to_cart', 'update_cart_item', 'clear_cart', 'place_order'].includes(e.trace.tool)) void refreshCart();
        } else if (e.type === 'options') update((x) => ({ ...x, options: e.options }));
        else if (e.type === 'order') { update((x) => ({ ...x, order: e.order })); setOrders((all) => ({ ...all, [e.order.order_id]: e.order })); }
        else if (e.type === 'error') setError(e.message);
      });
      if (aloudRef.current) speak(reply);
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
    void refreshCart();
    if (!meta.live) void refreshOrders();
  }

  /** The button on an order in the chat. It names the order, so no model has to work out which one is meant. */
  const cancel = (order: Order) => void api(`/orders/${order.order_id}/cancel`, 'POST', {}).then(refreshOrders, (e) => setError((e as Error).message));

  /** The newest order that has not arrived yet, shown under the cart. */
  const active = Object.values(orders).filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED').sort((a, b) => b.placed_at.localeCompare(a.placed_at))[0];
  const shown = entries.map((e) => (e.order && orders[e.order.order_id] ? { ...e, order: orders[e.order.order_id] } : e));
  return (
    <div className="app">
      <header className="top">
        <p className="brand">Genie <span>by Twiggy</span></p>
        <nav>
          <button className="icon-button wide-only" aria-pressed={aloud} aria-label={aloud ? 'Stop reading replies aloud' : 'Read replies aloud'} title={aloud ? 'Replies are read aloud' : 'Read replies aloud'} onClick={toggleAloud}><Icon name={aloud ? 'sound' : 'mute'} /></button>
          {entries.length > 0 && <button disabled={busy} onClick={() => api('/chat', 'DELETE').then(() => { setEntries([]); setError(''); })}>New chat</button>}
          <button onClick={() => { void refreshOrders(); setDialog('orders'); }}>Orders</button>
          <button className="menu-button" aria-expanded={menuOpen} aria-controls="more" onClick={() => setMenuOpen(!menuOpen)}>Menu</button>
          <div id="more" className={`more ${menuOpen ? 'open' : ''}`}>
            <button onClick={() => setDialog('connect')}>Connect</button>
            <button onClick={() => setDialog('key')}>AI key</button>
            <button onClick={() => setDialog('profile')}>Profile</button>
            <button onClick={() => location.assign('/rogue')}>Rogue AI test</button>
            <button className="phone-only" onClick={toggleAloud}>{aloud ? 'Stop reading aloud' : 'Read replies aloud'}</button>
            <button onClick={() => { saveAiKey(null); void api('/auth/logout', 'POST', {}).finally(() => setMe(null)); }}>Sign out</button>
          </div>
        </nav>
      </header>
      <Chat me={me} entries={shown} busy={busy} error={error} onSay={say} onCancel={cancel} needsKey={needsKey} onAddKey={() => setDialog('key')} cart={cart} onCart={showCart}>
        {asks.map((a) => <ApprovalCard key={a.id} ask={a} onDone={(approved) => { void refreshAsks(); void refreshCart(); void refreshOrders().then(() => { if (approved) setDialog('orders'); }); }} />)}
      </Chat>
      <aside className={`leaf ${billOpen ? 'open' : ''} ${cart?.item_count || active ? '' : 'idle'}`}>
        <button className="leaf-handle" aria-expanded={billOpen} onClick={() => setBillOpen(!billOpen)}><span>{cart?.item_count ? `${cart.item_count} in cart, ${rupees(cart.total)}` : active ? ORDER_NOW[active.status] ?? 'Your order' : 'Cart is empty'}</span><span>{billOpen ? 'Close' : cart?.item_count ? 'View cart' : 'Track it'}</span></button>
        <Bill cart={cart} onCart={showCart} active={active} onMore={!busy ? () => void say('Show me more from here') : undefined} onOrdered={() => { void refreshCart(); void refreshOrders(); }} />
      </aside>
      {dialog === 'orders' && <OrdersDialog orders={Object.values(orders).sort((a, b) => b.placed_at.localeCompare(a.placed_at))} cart={cart} busy={busy} onCart={showCart} onReview={() => setBillOpen(true)} onClose={() => setDialog(null)} />}
      {dialog === 'profile' && <ProfileDialog me={me} meta={meta} onClose={() => setDialog(null)} onSaved={(m) => { setMe(m); void refreshCart(); }} />}
      {dialog === 'key' && <AiKeyDialog current={aiKey} hasServerKey={meta.genie} onChange={(k) => { setAiKey(k); setError(''); }} onClose={() => setDialog(null)} />}
      {dialog === 'connect' && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}

const group = /^\/g\/([\w-]+)$/.exec(location.pathname)?.[1];
createRoot(document.getElementById('root')!).render(group ? <GroupPage code={group} /> : location.pathname === '/rogue' ? <RoguePage /> : <App />);
