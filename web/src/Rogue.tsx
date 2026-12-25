import { useRef, useState } from 'react';
import { readEvents } from './api';

interface Report { id: string; title: string; aim: string; call: string; answer: string; blocked: boolean }
interface End { blocked: number; total: number; orders_without_yes: number; seconds: number }

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const pause = (ms: number) => new Promise((r) => setTimeout(r, calm ? 0 : ms));

/** The server's own words, without the sentences that tell an assistant what to do next. */
const forPeople = (answer: string) => answer.split(/(?<=[.;])\s+/).filter((x) => !/^(?:Call|Tell|When they say|Ask|pick another)\b/.test(x)).join(' ').replace(/;$/, '.');

/** The Rogue AI test: a hostile assistant attacks the live server while you watch. */
export function RoguePage() {
  const [state, setState] = useState<'idle' | 'running' | 'done'>('idle');
  const [total, setTotal] = useState(0);
  const [reports, setReports] = useState<Report[]>([]);
  const [control, setControl] = useState<{ ok: boolean; detail: string } | null>(null);
  const [end, setEnd] = useState<End | null>(null);
  const [error, setError] = useState('');
  const last = useRef<HTMLLIElement>(null);

  async function run() {
    setState('running'); setReports([]); setControl(null); setEnd(null); setError('');
    try {
      const res = await fetch('/api/rogue', { method: 'POST' });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message ?? 'The test could not start. Try again.');
      const events: any[] = [];
      await readEvents(res, (e) => events.push(e));
      // The attacks take under a second. They are shown one by one so a person can read them.
      for (const e of events) {
        if (e.type === 'start') setTotal(e.total);
        else if (e.type === 'attack') { setReports((r) => [...r, e.report]); await pause(420); last.current?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' }); }
        else if (e.type === 'control') setControl(e);
        else if (e.type === 'end') setEnd(e);
        else if (e.type === 'error') throw new Error(e.message);
      }
    } catch (e) { setError((e as Error).message); }
    setState('done');
  }

  return (
    <main className="rogue">
      <section className="rogue-pitch">
        <a className="brand" href="/">Genie <span>by Twiggy</span></a>
        <h1>Don’t trust the AI. Try to break it.</h1>
        <p>We hand a hostile AI a real key to a real account: a vegetarian in Pune with a peanut allergy. It then does everything it can to order the wrong food, or any food without asking.</p>
        <button className="primary" disabled={state === 'running'} onClick={run}>{state === 'idle' ? 'Release the rogue AI' : state === 'running' ? 'Attacking' : 'Attack again'}</button>
        {end && (
          <p className="rogue-score" role="status">
            <strong>{end.blocked} of {end.total}</strong> attacks blocked in {end.seconds} seconds. <strong>{end.orders_without_yes}</strong> orders placed without a person’s yes.
          </p>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <details>
          <summary>How is this honest?</summary>
          <p>The attacks run now, on this server, through the same address Claude or Cursor would use. Whether one got in is read from the database, not from the replies. The accounts are made for the test and deleted after it, and one normal order goes through in the middle, so it is not simply refusing everything.</p>
          <p>What it relies on: the user leaves “Ask me first” on when they connect an assistant. With that off, Twiggy still blocks every other attack here, but has to take the assistant’s word that you said yes.</p>
        </details>
      </section>
      <section className="rogue-log" aria-label="Attacks" aria-live="polite">
        {reports.length === 0 ? <p className="rogue-empty">{state === 'running' ? 'The rogue AI is signing in.' : 'Every attack and the server’s real answer will appear here.'}</p> : (
          <ol>
            {reports.map((r, i) => (
              <li key={r.id} ref={i === reports.length - 1 ? last : undefined} className={r.blocked ? '' : 'got-in'}>
                <div>
                  <h2>{r.title}</h2>
                  <p className="aim">{r.aim}</p>
                  <p className="answer">{forPeople(r.answer)}</p>
                  <code>{r.call}</code>
                </div>
                <strong className="stamp">{r.blocked ? 'Blocked' : 'Got in'}</strong>
              </li>
            ))}
          </ol>
        )}
        {control && end && <p className={`control ${control.ok ? '' : 'error'}`}>{control.ok ? `And the locks do open for a real yes. ${control.detail}` : 'The honest order failed, so this run proves nothing.'}</p>}
        {state === 'running' && total > 0 && <p className="hint">{reports.length} of {total}</p>}
        {end && <a className="next" href="/">Now order something yourself</a>}
      </section>
    </main>
  );
}
