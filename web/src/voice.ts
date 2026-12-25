import { useCallback, useEffect, useRef, useState } from 'react';

const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
export const canListen = Boolean(Recognition);
const HINDI = /[\u0900-\u097F]/;
const HINGLISH = /\b(aap|aapka|hai|hain|mein|kar doon|ho gaya|lagbhag|yeh|nahi|chahiye)\b/i;
/** Said on its own, this ends a hands-free conversation. */
const STOP = /^\s*(stop|stop listening|bas|bas karo|band karo|that'?s all|bye|रुको|बस|बंद करो)\s*[.!।]?\s*$/i;

export type Phase = 'off' | 'listening' | 'thinking' | 'speaking';
/** What Genie said back, and whether an order went through, which ends the conversation. */
export interface Answer { text: string; ordered: boolean }

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'Allow microphone access in your browser to speak your order.', 'service-not-allowed': 'Allow microphone access in your browser to speak your order.',
  'audio-capture': 'No microphone was found. Plug one in, or type your order.', network: 'Voice input needs an internet connection. Type your order instead.',
};

/**
 * Speech in and out with the browser's own engines: no audio passes through Twiggy's server.
 * One tap takes one order. Hands-free keeps going: listen, answer aloud, listen again, until the order is placed,
 * the user says stop, or nobody speaks twice in a row.
 */
export function useVoice(ask: (text: string) => Promise<Answer>) {
  const [phase, setPhase] = useState<Phase>('off');
  const [handsFree, setHandsFree] = useState(false);
  const [interim, setInterim] = useState('');
  const [problem, setProblem] = useState('');
  const rec = useRef<any>(null);
  const run = useRef(0); // a new number makes any older loop stop at its next step
  const askRef = useRef(ask);
  askRef.current = ask;

  /** Resolves to what was heard, '' for silence, or null when the microphone cannot be used. */
  const hear = useCallback((lang: string) => new Promise<string | null>((resolve) => {
    const r = new Recognition();
    rec.current = r;
    r.lang = lang;
    r.interimResults = true;
    let text = '';
    let failed = false;
    r.onresult = (e: any) => { text = [...e.results].map((x: any) => x[0].transcript).join('').trim(); setInterim(text); };
    r.onerror = (e: any) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      failed = true;
      setProblem(PROBLEMS[e.error] ?? 'Voice input is not working right now. Type your order instead.');
    };
    r.onend = () => { if (rec.current === r) rec.current = null; setInterim(''); resolve(failed ? null : text); };
    try { r.start(); } catch { resolve(null); }
  }), []);

  const stop = useCallback(() => {
    run.current++;
    rec.current?.abort();
    window.speechSynthesis?.cancel();
    setPhase('off'); setHandsFree(false); setInterim('');
  }, []);

  const start = useCallback(async (lang: string, keepGoing: boolean) => {
    stop();
    const mine = run.current;
    const alive = () => run.current === mine;
    setProblem(''); setHandsFree(keepGoing);
    let silences = 0;
    do {
      setPhase('listening');
      const heard = await hear(lang);
      if (!alive()) return;
      if (heard === null) break;
      if (!heard) {
        if (!keepGoing || ++silences >= 2) { setProblem(keepGoing ? 'I stopped listening because it was quiet. Tap to start again.' : 'I did not hear anything. Tap the mic and try again.'); break; }
        continue;
      }
      silences = 0;
      if (keepGoing && STOP.test(heard)) break;
      setPhase('thinking');
      const answer = await askRef.current(heard);
      if (!alive()) return;
      if (keepGoing) {
        setPhase('speaking');
        await speak(answer.text);
        if (!alive()) return;
        if (answer.ordered) break;
      }
    } while (keepGoing);
    if (alive()) { setPhase('off'); setHandsFree(false); }
  }, [hear, stop]);

  useEffect(() => stop, [stop]);
  return { phase, handsFree, interim, problem, start, stop };
}

/** Text as a person would say it: no symbols, no ids, "Sweet Corner" and not "Sweet Corner 85" read as eighty-five rupees. */
export const spoken = (text: string) => text.replace(/₹\s?([\d,]+)/g, (_, n) => `${n.replaceAll(',', '')} ${HINDI.test(text) ? 'रुपये' : 'rupees'}`)
  .replace(/(\d+) × /g, '$1 ').replace(/\((Large|Regular|Combo|Special)\)/g, '$1').replace(/[*_#]/g, '').replace(/\s+/g, ' ').trim();

/** Speaks, and resolves when it has finished, so the microphone never hears Genie's own voice. */
export function speak(text: string): Promise<void> {
  const synth = window.speechSynthesis;
  if (!synth || !text) return Promise.resolve();
  synth.cancel();
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(spoken(text));
    u.lang = HINDI.test(text) ? 'hi-IN' : 'en-IN';
    const voices = synth.getVoices();
    // An Indian voice pronounces "Medu Vada" and Hinglish far better than the default one.
    u.voice = voices.find((v) => v.lang.replace('_', '-') === (HINGLISH.test(text) && !HINDI.test(text) ? 'hi-IN' : u.lang)) ?? voices.find((v) => /^(en|hi)[-_]IN/.test(v.lang)) ?? null;
    u.rate = 1.15;
    // Some browsers drop the end event; never wait longer than the sentence could take.
    const limit = setTimeout(resolve, 4000 + u.text.length * 110);
    u.onend = u.onerror = () => { clearTimeout(limit); resolve(); };
    synth.speak(u);
  });
}
