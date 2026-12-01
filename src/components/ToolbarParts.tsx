import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

const keep = (e: React.MouseEvent) => e.preventDefault(); // don't take focus (keeps the text selection)

/** A square toolbar button with an icon; the full name shows on hover. */
export function IconButton({ icon, title, onClick, active = false, disabled = false }: {
  icon: ReactNode; title: string; onClick: () => void; active?: boolean; disabled?: boolean;
}) {
  return (
    <button className={`ib${active ? ' on' : ''}`} title={title} aria-label={title} disabled={disabled}
      onMouseDown={keep} onClick={onClick}>{icon}</button>
  );
}

/** Button + small arrow that opens a menu below it (or just a button that opens the menu, when `main` is omitted). */
export function MenuButton({ icon, title, main, active = false, children, wide = false }: {
  icon: ReactNode; title: string; main?: () => void; active?: boolean; wide?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const close = () => setOpen(false);

  useLayoutEffect(() => {
    if (!open || !wrap.current) return;
    const r = wrap.current.getBoundingClientRect();
    const w = menu.current?.offsetWidth ?? 220;
    setPos({ left: Math.max(4, Math.min(r.left, window.innerWidth - w - 4)), top: r.bottom + 2 });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent | TouchEvent) => { if (!wrap.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', down); document.addEventListener('touchstart', down); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('touchstart', down); document.removeEventListener('keydown', key); };
  }, [open]);

  return (
    <span className={`split${main ? '' : ' only'}${active ? ' on' : ''}`} ref={wrap}>
      {main && <button className="ib" title={title} aria-label={title} onMouseDown={keep} onClick={main}>{icon}</button>}
      <button className={main ? 'caret' : 'ib'} title={main ? `${title} — more choices` : title} aria-label={main ? `${title} options` : title}
        onMouseDown={keep} onClick={() => setOpen((o) => !o)}>
        {main ? <ChevronDown size={12} /> : icon}
      </button>
      {open && (
        <div className={`tb-menu${wide ? ' wide' : ''}`} ref={menu} style={{ left: pos.left, top: pos.top }} onMouseDown={(e) => { if (!(e.target as HTMLElement).closest('input')) e.preventDefault(); }}>
          {children(close)}
        </div>
      )}
    </span>
  );
}

export function MenuItem({ children, onClick, active = false, disabled = false }: { children: ReactNode; onClick: () => void; active?: boolean; disabled?: boolean }) {
  return <button className={`mi${active ? ' on' : ''}`} disabled={disabled} onClick={onClick}>{children}</button>;
}

// ---------- colors (like Word / Excel) ----------
const THEME = ['#FFFFFF', '#000000', '#E7E6E6', '#44546A', '#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47'];
const STANDARD = ['#C00000', '#FF0000', '#FFC000', '#FFFF00', '#92D050', '#00B050', '#00B0F0', '#0070C0', '#002060', '#7030A0'];
// Word's highlighter pens
const HIGHLIGHT_PENS = ['#FFFF00', '#00FF00', '#00FFFF', '#FF00FF', '#0000FF', '#FF0000', '#000080', '#008080', '#008000', '#800080', '#800000', '#808000', '#808080', '#C0C0C0', '#000000'];

const hex = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
function mix(c: string, to: number, f: number): string {
  const v = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  return `#${v.map((x) => hex(x + (to - x) * f)).join('')}`.toUpperCase();
}
// Rows under each theme color: lighter 80/60/40 %, darker 25/50 % (black/white get grays)
function themeColumn(c: string): string[] {
  if (c === '#FFFFFF') return [c, '#F2F2F2', '#D9D9D9', '#BFBFBF', '#A6A6A6', '#808080'];
  if (c === '#000000') return [c, '#808080', '#595959', '#404040', '#262626', '#0D0D0D'];
  return [c, mix(c, 255, 0.8), mix(c, 255, 0.6), mix(c, 255, 0.4), mix(c, 0, 0.25), mix(c, 0, 0.5)];
}
const GRID = THEME.map(themeColumn);

export type ColorKind = 'text' | 'highlight';
const recentKey = (k: ColorKind) => `pn.recentColors.${k}`;
const lastKey = (k: ColorKind) => `pn.lastColor.${k}`;
export function recentColors(k: ColorKind): string[] { try { return JSON.parse(localStorage.getItem(recentKey(k)) ?? '[]') as string[]; } catch { return []; } }
export function lastColor(k: ColorKind): string { return localStorage.getItem(lastKey(k)) ?? (k === 'text' ? '#FF0000' : '#FFFF00'); }
function remember(k: ColorKind, c: string) {
  try {
    const up = c.toUpperCase();
    localStorage.setItem(recentKey(k), JSON.stringify([up, ...recentColors(k).filter((x) => x !== up)].slice(0, 10)));
    localStorage.setItem(lastKey(k), up);
  } catch { /* storage full or blocked: colors still apply */ }
}

function Swatch({ c, pick, title }: { c: string; pick: (c: string) => void; title?: string }) {
  return <button className="sw" style={{ background: c }} title={title ?? c} aria-label={title ?? c} onClick={() => pick(c)} />;
}

/** Word-style color menu: theme colors, standard colors, recent colors, and "More colors…". */
export function ColorMenu({ kind, close, apply }: { kind: ColorKind; close: () => void; apply: (c: string | null) => void }) {
  const [recent] = useState(() => recentColors(kind));
  const input = useRef<HTMLInputElement>(null);
  const pick = (c: string) => { remember(kind, c); apply(c); close(); };
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const done = () => pick(el.value); // only when the picker is closed, not on every drag
    el.addEventListener('change', done);
    return () => el.removeEventListener('change', done);
  });
  return (
    <div className="colors">
      <button className="mi" onClick={() => { apply(null); close(); }}>{kind === 'text' ? 'Automatic (no color)' : 'No highlight'}</button>
      {kind === 'highlight' && <><div className="ch">Highlighter</div><div className="row10">{HIGHLIGHT_PENS.slice(0, 10).map((c) => <Swatch key={c} c={c} pick={pick} />)}</div>
        <div className="row10">{HIGHLIGHT_PENS.slice(10).map((c) => <Swatch key={c} c={c} pick={pick} />)}</div></>}
      <div className="ch">Theme colors</div>
      <div className="grid10">{[0, 1, 2, 3, 4, 5].map((row) => GRID.map((col) => <Swatch key={`${row}${col[0]}`} c={col[row]} pick={pick} />))}</div>
      <div className="ch">Standard colors</div>
      <div className="row10">{STANDARD.map((c) => <Swatch key={c} c={c} pick={pick} />)}</div>
      {recent.length > 0 && <><div className="ch">Recent colors</div><div className="row10">{recent.map((c) => <Swatch key={c} c={c} pick={pick} />)}</div></>}
      <label className="mi more">More colors… <input ref={input} type="color" defaultValue={lastColor(kind).toLowerCase()} /></label>
    </div>
  );
}
