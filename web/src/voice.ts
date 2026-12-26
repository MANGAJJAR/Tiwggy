import { useCallback, useEffect, useRef, useState } from 'react';

const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
export const canListen = Boolean(Recognition);
const HINDI = /[\u0900-\u097F]/;
const HINGLISH = /\b(aap|aapka|hai|hain|mein|kar doon|ho gaya|lagbhag|yeh|nahi|chahiye)\b/i;
/** The longest message Genie takes. */
export const MAX_MESSAGE = 1000;

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'Allow microphone access in your browser to speak your order.', 'service-not-allowed': 'Allow microphone access in your browser to speak your order.',
  'audio-capture': 'No microphone was found. Plug one in, or type your order.', network: 'Voice input needs an internet connection. Type your order instead.',
};

/**
 * Speech to text with the browser's own engine: no audio passes through Twiggy's server.
 * It only writes. What was heard appears in the message box as it is spoken, and nothing is sent until the user sends it.
 */
export function useDictation(write: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState('');
  const rec = useRef<any>(null);
  const run = useRef(0); // a new number makes an older round's late results count for nothing
  const writeRef = useRef(write);
  writeRef.current = write;

  /** One round, up to a pause. Resolves to what was heard, '' for silence, or null when the microphone cannot be used. */
  const hear = useCallback((lang: string, partial: (text: string) => void) => new Promise<string | null>((resolve) => {
    const r = new Recognition();
    rec.current = r;
    r.lang = lang;
    r.interimResults = true;
    let text = '';
    let failed = false;
    r.onresult = (e: any) => { text = [...e.results].map((x: any) => x[0].transcript).join('').trim(); partial(text); };
    r.onerror = (e: any) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      failed = true;
      setProblem(PROBLEMS[e.error] ?? 'Voice input is not working right now. Type your order instead.');
    };
    r.onend = () => { if (rec.current === r) rec.current = null; resolve(failed ? null : text); };
    try { r.start(); } catch { resolve(null); }
  }), []);

  /** Keeps every word already in the box. */
  const stop = useCallback(() => {
    run.current++;
    rec.current?.abort();
    setListening(false);
    setProblem('');
  }, []);

  /** Listens until the user stops it or goes quiet, adding to what is already written. */
  const start = useCallback(async (lang: string, before: string) => {
    stop();
    window.speechSynthesis?.cancel(); // or it would write down Genie's own voice
    const mine = run.current;
    const alive = () => run.current === mine;
    let text = before.trim();
    const add = (more: string) => [text, more].filter(Boolean).join(' ').slice(0, MAX_MESSAGE);
    setListening(true);
    for (let round = 0; text.length < MAX_MESSAGE; round++) {
      const heard = await hear(lang, (more) => { if (alive()) writeRef.current(add(more)); });
      if (!alive()) return;
      if (heard === '' && round === 0) setProblem('I did not hear anything. Tap the mic and try again.');
      if (!heard) break;
      text = add(heard);
      writeRef.current(text);
    }
    setListening(false);
  }, [hear, stop]);

  useEffect(() => stop, [stop]);
  return { listening, problem, start, stop };
}

/** Text as a person would say it: no symbols, no ids, "Sweet Corner" and not "Sweet Corner 85" read as eighty-five rupees. */
const spoken = (text: string) => text.replace(/₹\s?([\d,]+)/g, (_, n) => `${n.replaceAll(',', '')} ${HINDI.test(text) ? 'रुपये' : 'rupees'}`)
  .replace(/(\d+) × /g, '$1 ').replace(/\((Large|Regular|Combo|Special)\)/g, '$1').replace(/[*_#]/g, '').replace(/\s+/g, ' ').trim();

export function speak(text: string) {
  const synth = window.speechSynthesis;
  if (!synth || !text) return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(spoken(text));
  u.lang = HINDI.test(text) ? 'hi-IN' : 'en-IN';
  const voices = synth.getVoices();
  // An Indian voice pronounces "Medu Vada" and Hinglish far better than the default one.
  u.voice = voices.find((v) => v.lang.replace('_', '-') === (HINGLISH.test(text) && !HINDI.test(text) ? 'hi-IN' : u.lang)) ?? voices.find((v) => /^(en|hi)[-_]IN/.test(v.lang)) ?? null;
  u.rate = 1.15;
  synth.speak(u);
}
