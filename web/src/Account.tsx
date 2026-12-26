import { useEffect, useState, type FormEvent } from 'react';
import { ALLERGENS, api, checkAiKey, DIET_LABEL, saveAiKey, type AiKey, type Me, type Meta, type Profile } from './api';
import { Dialog } from './bits';

type Draft = Omit<Profile, 'budget'> & { budget: string };
const toDraft = (p?: Profile): Draft => ({
  diet: p?.diet ?? 'veg', allergens: p?.allergens ?? [], city: p?.city ?? 'Bengaluru', address_line: p?.address_line ?? '', budget: p?.budget ? String(p.budget) : '',
});
const toBody = (d: Draft) => ({ ...d, budget: d.budget ? Number(d.budget) : null });

function ProfileFields({ meta, draft, set }: { meta: Meta; draft: Draft; set: (d: Draft) => void }) {
  const toggle = (a: string) => set({ ...draft, allergens: draft.allergens.includes(a) ? draft.allergens.filter((x) => x !== a) : [...draft.allergens, a] });
  return (
    <>
      <fieldset>
        <legend>What do you eat?</legend>
        <div className="options">
          {(['veg', 'jain', 'eggetarian', 'nonveg'] as const).map((d) => (
            <label key={d} className="option"><input type="radio" name="diet" checked={draft.diet === d} onChange={() => set({ ...draft, diet: d })} />{DIET_LABEL[d]}</label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Allergies</legend>
        <p className="hint">Genie can never add a dish that contains these.</p>
        <div className="options">
          {ALLERGENS.map(([id, label]) => (
            <label key={id} className="option"><input type="checkbox" checked={draft.allergens.includes(id)} onChange={() => toggle(id)} />{label}</label>
          ))}
        </div>
      </fieldset>
      <div className="row">
        <label>City<select value={draft.city} onChange={(e) => set({ ...draft, city: e.target.value })}>{meta.cities.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Usual budget (₹)<input type="number" min="50" max="100000" inputMode="numeric" placeholder="No limit" value={draft.budget} onChange={(e) => set({ ...draft, budget: e.target.value })} /></label>
      </div>
      <label>Delivery address<input value={draft.address_line} maxLength={200} autoComplete="street-address" placeholder="Flat, street, area" onChange={(e) => set({ ...draft, address_line: e.target.value })} /></label>
    </>
  );
}

export function Welcome({ meta, onDone }: { meta: Meta; onDone: () => void }) {
  const [mode, setMode] = useState<'signup' | 'login' | 'reset'>('signup');
  const [who, setWho] = useState({ name: '', email: '', password: '', recovery_code: '' });
  const [newCode, setNewCode] = useState('');
  const [draft, setDraft] = useState(toDraft());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const { name, email, password, recovery_code } = who;
      if (mode === 'login') { await api('/auth/login', 'POST', { email, password }); onDone(); return; }
      const made = mode === 'signup' ? await api<{ recovery_code: string }>('/auth/signup', 'POST', { name, email, password, profile: toBody(draft) })
        : await api<{ recovery_code: string }>('/auth/reset', 'POST', { email, recovery_code, password });
      setNewCode(made.recovery_code);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  async function demo() {
    setBusy(true); setError('');
    try { await api('/auth/demo', 'POST', {}); onDone(); } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  return (
    <main className="welcome">
      <section className="welcome-pitch">
        <p className="brand">Genie <span>by Twiggy</span></p>
        <h1>Say what you feel like eating.</h1>
        <p>“Something spicy under ₹300, here in 30 minutes, no peanuts.” Genie finds it, fills your cart and waits for your yes before ordering.</p>
        <a className="dare" href="/rogue">Watch a rogue AI try to break it</a>
      </section>
      {newCode ? (
        <section className="welcome-form saved-code">
          <h2>Save your recovery code</h2>
          <p>{mode === 'reset' ? 'Your password is changed and other devices and connected assistants are signed out. Your old code no longer works; this is the new one.' : 'If you forget your password, this code lets you set a new one.'} Keep it somewhere safe. It will not be shown again.</p>
          <RecoveryCode code={newCode} />
          <button className="primary" onClick={onDone}>I have saved it, continue</button>
        </section>
      ) : <form className="welcome-form" onSubmit={submit}>
        <div className="demo">
          <button type="button" className="primary" disabled={busy} onClick={demo}>Try the demo</button>
          <p className="hint">No sign-up. You get a vegetarian guest in Bengaluru with a peanut allergy and a ₹500 budget.</p>
          {meta.temporary && <p className="hint">This server has no database connected yet, so signing in and ordering can fail.</p>}
        </div>
        <h2>{{ signup: 'Create your account', login: 'Sign in', reset: 'Set a new password' }[mode]}</h2>
        {mode === 'signup' && <label>Name<input required maxLength={80} autoComplete="name" value={who.name} onChange={(e) => setWho({ ...who, name: e.target.value })} /></label>}
        <label>Email<input required type="email" autoComplete="email" value={who.email} onChange={(e) => setWho({ ...who, email: e.target.value })} /></label>
        {mode === 'reset' && <label>Recovery code<input required maxLength={60} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX" value={who.recovery_code} onChange={(e) => setWho({ ...who, recovery_code: e.target.value })} />
          <span className="hint">You got it when you signed up, or made one under Profile</span></label>}
        <label>{mode === 'reset' ? 'New password' : 'Password'}<input required type="password" minLength={mode === 'login' ? 1 : 8} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={who.password} onChange={(e) => setWho({ ...who, password: e.target.value })} />
          {mode !== 'login' && <span className="hint">At least 8 characters</span>}</label>
        {mode === 'signup' && <ProfileFields meta={meta} draft={draft} set={setDraft} />}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{{ signup: 'Create account', login: 'Sign in', reset: 'Change password' }[mode]}</button>
        {mode === 'login' && <button type="button" className="link" onClick={() => { setMode('reset'); setWho({ ...who, password: '' }); setError(''); }}>I forgot my password</button>}
        <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(''); }}>{{ signup: 'I already have an account', login: 'Create an account instead', reset: 'Back to sign in' }[mode]}</button>
      </form>}
    </main>
  );
}

function RecoveryCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="made">
      <p className="code">{code}</p>
      <button type="button" onClick={() => navigator.clipboard.writeText(code).then(() => setCopied(true), () => {})}>{copied ? 'Copied' : 'Copy code'}</button>
    </div>
  );
}

function NewRecoveryCode() {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  async function make(e: FormEvent) {
    e.preventDefault();
    setError('');
    try { setCode((await api<{ recovery_code: string }>('/me/recovery-code', 'POST', { password })).recovery_code); setPassword(''); } catch (err) { setError((err as Error).message); }
  }
  return (
    <section className="recovery">
      <h3>Recovery code</h3>
      <p className="hint">It lets you set a new password if you forget yours. Making a new one cancels the old one.</p>
      {code ? <><p>Save this now. It will not be shown again.</p><RecoveryCode code={code} /></> : (
        <form className="inline" onSubmit={make}>
          <label>Current password<input required type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <button>Make a new code</button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

export function ProfileDialog({ me, meta, onSaved, onClose }: { me: Me; meta: Meta; onSaved: (me: Me) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(toDraft(me.profile));
  const [error, setError] = useState('');
  async function save(e: FormEvent) {
    e.preventDefault();
    try { onSaved(await api<Me>('/me/profile', 'PUT', toBody(draft))); onClose(); } catch (err) { setError((err as Error).message); }
  }
  return (
    <Dialog title="Your profile" onClose={onClose}>
      <form onSubmit={save}>
        <ProfileFields meta={meta} draft={draft} set={setDraft} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary">Save profile</button>
      </form>
      {me.email && <NewRecoveryCode />}
    </Dialog>
  );
}

interface TokenRow { id: string; label: string; ask_first: boolean; created_at: string }
export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<TokenRow[]>([]);
  const [label, setLabel] = useState('');
  const [askFirst, setAskFirst] = useState(true);
  const [made, setMade] = useState('');
  const [error, setError] = useState('');
  const load = () => api<TokenRow[]>('/tokens').then(setRows, (e) => setError(e.message));
  useEffect(() => { void load(); }, []);
  async function create(e: FormEvent) {
    e.preventDefault();
    try { setMade((await api<{ token: string }>('/tokens', 'POST', { label, ask_first: askFirst })).token); setLabel(''); void load(); } catch (err) { setError((err as Error).message); }
  }
  const url = `${location.origin}/mcp`;
  return (
    <Dialog title="Use Twiggy from another assistant" onClose={onClose}>
      <p>Any assistant that speaks MCP can order for you, with the same diet and allergy rules. Give it this address and a token.</p>
      <p className="code">{url}</p>
      <form className="inline" onSubmit={create}>
        <label>Which assistant is it for?<input required maxLength={60} placeholder="Claude, Cursor…" value={label} onChange={(e) => setLabel(e.target.value)} /></label>
        <button className="primary">Create token</button>
        <label className="option ask-first"><input type="checkbox" checked={askFirst} onChange={(e) => setAskFirst(e.target.checked)} /><span>Ask me first<span className="hint">Its orders wait here in Twiggy until you tap Approve. Without this, Twiggy takes the assistant’s word that you said yes.</span></span></label>
      </form>
      {made && (
        <div className="made" role="status">
          <p>Copy this now. It will not be shown again.</p>
          <p className="code">{made}</p>
          <button onClick={() => navigator.clipboard.writeText(made)}>Copy token</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {rows.length > 0 && <ul className="tokens">{rows.map((r) => <li key={r.id}><span>{r.label}{r.ask_first ? <small>Asks you first</small> : <small>Orders directly</small>}</span><button className="link" onClick={() => api(`/tokens/${r.id}`, 'DELETE').then(load)}>Revoke</button></li>)}</ul>}
    </Dialog>
  );
}

const PROVIDERS: Record<string, { label: string; from: string; models: string[]; optional: boolean }> = {
  anthropic: { label: 'Claude (Anthropic)', from: 'platform.claude.com', models: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'], optional: true },
  google: { label: 'Gemini (Google)', from: 'aistudio.google.com/apikey', models: ['gemini-3.5-flash-lite', 'gemini-3-flash-preview'], optional: true },
  openai: { label: 'OpenAI', from: 'platform.openai.com/api-keys', models: [], optional: false },
  groq: { label: 'Groq', from: 'console.groq.com/keys', models: [], optional: false },
  openrouter: { label: 'OpenRouter', from: 'openrouter.ai/keys', models: [], optional: false },
};

export function AiKeyDialog({ current, hasServerKey, onChange, onClose }: { current: AiKey | null; hasServerKey: boolean; onChange: (k: AiKey | null) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<AiKey>({ provider: current?.provider ?? 'anthropic', key: '', model: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const p = PROVIDERS[draft.provider]!;
  const use = (k: AiKey | null) => { saveAiKey(k); onChange(k); };
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    const k = { ...draft, key: draft.key.trim(), model: draft.model.trim() };
    try { await checkAiKey(k); use(k); setDraft({ ...k, key: '', model: '' }); } catch (err) { setError((err as Error).message); }
    setBusy(false);
  }
  return (
    <Dialog title="Use your own AI key" onClose={onClose}>
      <p>Genie then thinks with your AI account, and that provider bills you for it. The key stays in this browser tab, is never saved on Twiggy’s server, and is forgotten when you close the tab.</p>
      {current && (
        <div className="made" role="status">
          <p>Working. Genie is using your {PROVIDERS[current.provider]!.label} key{current.model && ` with ${current.model}`}.</p>
          <button onClick={() => use(null)}>Remove my key</button>
        </div>
      )}
      <form onSubmit={submit}>
        <label>AI provider<select value={draft.provider} onChange={(e) => { setDraft({ ...draft, provider: e.target.value, model: '' }); setError(''); }}>{Object.entries(PROVIDERS).map(([id, x]) => <option key={id} value={id}>{x.label}</option>)}</select></label>
        <label>API key<input required type="password" autoComplete="off" spellCheck={false} maxLength={400} value={draft.key} onChange={(e) => setDraft({ ...draft, key: e.target.value })} />
          <span className="hint">Create one at {p.from}</span></label>
        <label>Model<input required={!p.optional} list="ai-models" maxLength={100} spellCheck={false} placeholder={p.models[0] ?? 'Exact model name from your provider'} value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
          <span className="hint">{p.optional ? 'Leave empty to use the one shown' : 'Pick one that supports tool calling'}</span></label>
        <datalist id="ai-models">{p.models.map((m) => <option key={m} value={m} />)}</datalist>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Checking the key' : 'Check and use this key'}</button>
      </form>
      {!current && hasServerKey && <p className="hint">You do not need this: Genie already has a key here. Use yours if that one has reached its limit.</p>}
    </Dialog>
  );
}
