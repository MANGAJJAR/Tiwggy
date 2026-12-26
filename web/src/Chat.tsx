import { useEffect, useRef, useState, type ReactNode } from 'react';
import { rupees, type Cart, type Entry, type Me, type Order, type Preview, type Trace } from './api';
import { Icon, VegMark } from './bits';
import { Food } from './Food';
import { Options } from './Options';
import { OrderCard } from './OrderCard';
import { Suggestions } from './Suggestions';
import { canListen, MAX_MESSAGE, useDictation } from './voice';

const RUNNING: Record<string, string> = {
  search_restaurants: 'Searching restaurants', get_menu: 'Reading the menu', add_to_cart: 'Adding to your cart', update_cart_item: 'Changing your cart',
  set_order_limits: 'Setting limits for this order', view_cart: 'Checking your cart', clear_cart: 'Emptying your cart', preview_order: 'Preparing the preview',
  place_order: 'Placing your order', track_order: 'Checking on your order', cancel_order: 'Cancelling your order', get_usual_order: 'Looking up your usual', list_dishes: 'Reading every menu', get_suggestions: 'Checking the weather and the time', fact_check: 'Checking Genie’s words against the menu',
};

function Steps({ tools }: { tools: Trace[] }) {
  return (
    <ul className="steps" aria-label="What Genie did">
      {tools.map((t) => (
        <li key={t.id} className={t.running ? 'running' : t.ok ? '' : 'refused'}>
          <Icon name={t.running ? 'send' : t.by === 'guardrail' ? 'shield' : t.ok ? 'tick' : 'stop'} />
          <details>
            <summary>{RUNNING[t.tool] ?? t.tool}{!t.running && <span>{t.summary}</span>}</summary>
            <code>{t.tool} {JSON.stringify(t.args)}{!t.running && ` (${t.ms} ms)`}</code>
          </details>
        </li>
      ))}
    </ul>
  );
}

function PreviewCard({ preview, live, onSay }: { preview: Preview; live: boolean; onSay: (text: string) => void }) {
  const { cart } = preview;
  return (
    <div className="preview">
      <h3>{preview.second ? `This order is above ₹2,000. Place it anyway?` : `Order from ${cart.restaurant?.name}?`}</h3>
      <ul>{cart.items.map((i) => <li key={i.dish_id}><Food name={i.name} /><span>{i.quantity} × {i.name} <VegMark type={i.veg_type} /></span><span className="amount">{rupees(i.line_total)}</span></li>)}</ul>
      <p>About {cart.eta_minutes} minutes to {preview.deliver_to}</p>
      {preview.why?.map((w) => <p key={w.name} className="why"><strong>Why {cart.items.length > 1 ? w.name : 'this one'}?</strong> {w.reasons.map((r, n) => (n ? r[0]!.toLowerCase() + r.slice(1) : r)).join('; ')}</p>)}
      {preview.checks && (
        <ul className="checks" aria-label="Checked by Twiggy">
          {preview.checks.map((c) => <li key={c.label} className={c.ok ? '' : 'warn'}><Icon name={c.ok ? 'tick' : 'warn'} />{c.label}</li>)}
        </ul>
      )}
      {!preview.checks && cart.over_budget && <p className="over">{rupees(cart.total - cart.budget!)} over your usual budget</p>}
      {live
        ? <div className="preview-actions"><button className="primary" onClick={() => onSay('Yes, place the order')}>Place order, {rupees(cart.total)}</button><button onClick={() => onSay('No, not yet')}>Not yet</button></div>
        : <p className="hint">This preview is no longer active.</p>}
    </div>
  );
}

/** Openers that fit the hour and the profile, so an empty chat is never a blank page. */
function suggestions(me: Me): string[] {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(new Date()));
  const { diet, budget } = me.profile;
  const cap = Math.min(budget ?? 300, 500); // a budget can cover several dishes; an example is about one meal
  const meal = hour >= 5 && hour < 11 ? 'Idli or dosa for breakfast' : hour < 16 && hour >= 11 ? `A filling lunch under ₹${cap}` : hour < 19 && hour >= 16 ? 'Chaat for the evening' : hour < 23 && hour >= 19 ? `Dinner for two under ₹${cap * 2}` : 'Something light, it is late';
  return [meal, diet === 'jain' ? 'Light Jain food' : diet === 'nonveg' ? 'Chicken biryani for two' : 'Something spicy with paneer', 'Kuch meetha, 200 ke andar', 'My usual'];
}

export function Chat({ me, entries, busy, error, onSay, onCancel, needsKey, onAddKey, cart, onCart, children }: {
  me: Me; entries: Entry[]; busy: boolean; error: string; onSay: (text: string) => void; onCancel: (order: Order) => void; needsKey: boolean; onAddKey: () => void; cart: Cart | null; onCart: (c: Cart) => void; children?: ReactNode;
}) {
  const [text, setText] = useState('');
  const [lang, setLang] = useState(() => localStorage.getItem('voice-lang') ?? 'en-IN');
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const voice = useDictation(setText);
  const { listening } = voice;
  const say = (t: string) => { if (t.trim() && !busy) { voice.stop(); onSay(t.trim()); setText(''); } };
  // Grows with the message; the style sheet caps it at a few lines.
  useEffect(() => { const b = box.current!; b.style.height = 'auto'; b.style.height = `${b.scrollHeight}px`; if (listening) b.scrollTop = b.scrollHeight; }, [text, listening]);
  // With a keyboard at hand, Enter sends what was just dictated. On a phone, focus would open the on-screen keyboard.
  const wasListening = useRef(false);
  useEffect(() => { if (wasListening.current && !listening && matchMedia('(pointer: fine)').matches) box.current?.focus(); wasListening.current = listening; }, [listening]);
  const lastSaid = useRef<HTMLParagraphElement>(null);
  const choosing = Boolean(entries.at(-1)?.options && !entries.at(-1)?.preview);
  // A list to choose from is read from its top; everything else from the newest line.
  useEffect(() => {
    if (choosing) lastSaid.current?.scrollIntoView({ block: 'start' });
    else if (entries.length || error) end.current?.scrollIntoView({ block: 'end' });
  }, [entries.length, entries.at(-1)?.text, entries.at(-1)?.tools?.length, choosing, busy, error]);

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="log" role="log" aria-live="polite" aria-busy={busy}>
        {entries.length === 0 && (
          <div className="opening">
            <h1>What are we eating, {me.name.split(' ')[0]}?</h1>
            <Suggestions cart={cart} onCart={onCart} />
            <div className="chips">{suggestions(me).map((s) => <button key={s} onClick={() => say(s)}>{s}</button>)}</div>
          </div>
        )}
        {entries.map((e, i) => e.role === 'user' ? <p key={i} ref={i >= entries.length - 2 ? lastSaid : undefined} className="said">{e.text}</p> : (
          <div key={i} className="reply">
            {e.tools && e.tools.length > 0 && <Steps tools={e.tools} />}
            {e.text && <p className="reply-text">{e.text.replaceAll('**', '')}</p>}
            {e.failed && <p className="hint">Genie could not finish this reply. Nothing was ordered.</p>}
            {e.preview && <PreviewCard preview={e.preview} live={i === entries.length - 1 && !busy && Boolean(cart?.item_count)} onSay={say} />}
            {e.order && <OrderCard order={e.order} onCancel={() => onCancel(e.order!)} />}
            {e.options && <Options groups={e.options} open={!e.preview} cart={cart} onCart={onCart} />}
            {busy && i === entries.length - 1 && !e.text && !e.tools?.length && <p className="thinking">Thinking</p>}
          </div>
        ))}
        {error && <p className="error" role="alert">{error}</p>}
        {needsKey && entries.length === 0 && <div className="need-key" role="status"><p>Genie has no AI key here, so it understands plain orders only, such as “2 masala dosa” or “what dishes do you have?”. Add a key for a real conversation.</p><button onClick={onAddKey}>Add an AI key</button></div>}
        <div ref={end} />
      </div>
      {children}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); say(text); }}>
        {(listening || voice.problem) && <p className="hearing" role="status">{listening ? <><span className="pulse" aria-hidden="true"><i /><i /><i /></span>Listening. Nothing is sent until you send it.</> : voice.problem}</p>}
        <div className="field">
          {canListen && <button type="button" className="lang" aria-label={`Voice language: ${lang === 'hi-IN' ? 'Hindi' : 'English'}. Switch`} title="Language you speak" onClick={() => { voice.stop(); const next = lang === 'hi-IN' ? 'en-IN' : 'hi-IN'; setLang(next); localStorage.setItem('voice-lang', next); }}>{lang === 'hi-IN' ? 'हि' : 'En'}</button>}
          <textarea ref={box} rows={1} aria-label="Message Genie" placeholder="What would you like?" enterKeyHint="send" maxLength={MAX_MESSAGE} value={text}
            onChange={(e) => { if (listening) voice.stop(); setText(e.target.value); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); say(text); } }} />
          {canListen && text.trim() && !listening && <button type="button" className="add-voice" aria-label="Add more by voice" title="Add more by voice" onClick={() => void voice.start(lang, text)}><Icon name="mic" /></button>}
        </div>
        {/* One round button. While listening it only ever stops, so a tap can never send words the user has not read. */}
        {listening ? <button key="stop" type="button" className="round stop" aria-label="Stop listening" onClick={voice.stop}><span aria-hidden="true" /></button>
          : text.trim() || !canListen ? <button key="send" className="round" aria-label="Send" disabled={busy || !text.trim()}><Icon name="send" /></button>
            : <button key="mic" type="button" className="round" aria-label="Speak your message" onClick={() => void voice.start(lang, text)}><Icon name="mic" /></button>}
      </form>
    </section>
  );
}
