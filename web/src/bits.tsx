import { useEffect, useRef, type ReactNode } from 'react';

/** India's mandatory food marks: green dot for veg, brown triangle for non-veg. Egg gets its own yellow dot. */
export function VegMark({ type }: { type: string }) {
  const label = type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian';
  return (
    <svg className={`mark mark-${type}`} viewBox="0 0 16 16" role="img" aria-label={label}>
      <title>{label}</title>
      <rect x="1" y="1" width="14" height="14" rx="1.5" fill="#fff" stroke="currentColor" strokeWidth="1.6" />
      {type === 'nonveg' ? <path d="M8 4.2 12 11.5H4Z" fill="currentColor" /> : <circle cx="8" cy="8" r="3.4" fill="currentColor" />}
    </svg>
  );
}

const PATHS: Record<string, ReactNode> = {
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></>,
  talk: <><path d="M4 12v-1a8 8 0 0 1 16 0v1" /><rect x="3" y="12" width="4.5" height="7" rx="2" /><rect x="16.5" y="12" width="4.5" height="7" rx="2" /></>,
  send: <path d="M4 12h15M13 6l6 6-6 6" />,
  sound: <path d="M4 10v4h4l5 4V6L8 10H4ZM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11" />,
  mute: <path d="M4 10v4h4l5 4V6L8 10H4ZM17 10l4 4M21 10l-4 4" />,
  tick: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  stop: <path d="M7 7l10 10M17 7 7 17" />,
  warn: <path d="M12 4 3 20h18L12 4ZM12 10v4.5M12 17.2v.1" />,
  shield: <path d="M12 3.5 5 6v5.5c0 4.2 2.9 7.4 7 9 4.1-1.6 7-4.8 7-9V6l-7-2.5Z" />,
};
export const Icon = ({ name }: { name: string }) => (
  <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
);

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="dialog" aria-label={title} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <div className="dialog-body">
        <header><h2>{title}</h2><button className="icon-button" aria-label="Close" onClick={() => ref.current?.close()}><Icon name="stop" /></button></header>
        {children}
      </div>
    </dialog>
  );
}
