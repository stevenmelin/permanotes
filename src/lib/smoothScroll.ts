// Smooth, adjustable mouse-wheel scrolling (each wheel notch glides instead of jumping).
// Trackpads and touch screens already scroll smoothly, so they are left alone.

const PCT_KEY = 'pn.scrollPct';      // 1.0.19+: the slider's 1–100 %
const OLD_SPEED_KEY = 'pn.scrollSpeed'; // 1.0.17–1.0.18: a 0.3×–3× multiplier
const SMOOTH_KEY = 'pn.smoothScroll';
// 50 % = the 0.3× setting Steven picked in 1.0.18; the scale is linear, so 100 % = 0.6×, 1 % = 0.006×
export const PCT_MIN = 1, PCT_MAX = 100, PCT_FACTORY = 40;
const DEFAULT_KEY = 'pn.scrollPctDefault'; // "Use as my default" in the scroll menu
const MULT_PER_PCT = 0.3 / 50;

export function getScrollPct(): number {
  const raw = localStorage.getItem(PCT_KEY);
  if (raw != null) {
    const v = Math.round(Number(raw));
    if (Number.isFinite(v) && v >= PCT_MIN && v <= PCT_MAX) return v;
  }
  const old = Number(localStorage.getItem(OLD_SPEED_KEY)); // carry a 1.0.17/1.0.18 setting over
  if (localStorage.getItem(OLD_SPEED_KEY) != null && Number.isFinite(old) && old > 0) {
    return Math.min(PCT_MAX, Math.max(PCT_MIN, Math.round(old / MULT_PER_PCT)));
  }
  return getDefaultPct();
}
export function setScrollPct(v: number) {
  try { localStorage.setItem(PCT_KEY, String(Math.min(PCT_MAX, Math.max(PCT_MIN, Math.round(v))))); } catch { /* blocked storage: lasts this session */ }
  emit();
}
/** The default this device resets to: the user's own (if set) or 40 %. */
export function getDefaultPct(): number {
  const v = Math.round(Number(localStorage.getItem(DEFAULT_KEY)));
  return Number.isFinite(v) && v >= PCT_MIN && v <= PCT_MAX ? v : PCT_FACTORY;
}
export function setDefaultPct(v: number | null) {
  try { if (v == null) localStorage.removeItem(DEFAULT_KEY); else localStorage.setItem(DEFAULT_KEY, String(Math.round(v))); } catch { /* ignore */ }
  emit();
}
/** Distance multiplier applied to each wheel step. */
export const getScrollSpeed = () => getScrollPct() * MULT_PER_PCT;
export function getSmoothScroll(): boolean { return localStorage.getItem(SMOOTH_KEY) !== 'off'; }
export function setSmoothScroll(on: boolean) {
  try { localStorage.setItem(SMOOTH_KEY, on ? 'on' : 'off'); } catch { /* ignore */ }
  emit();
}
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };
export const onScrollPrefs = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** True on devices with a mouse (so the speed control is worth showing). */
export const hasMouse = () => typeof matchMedia !== 'undefined' && matchMedia('(any-pointer: fine)').matches;

// Decide whether an event is a scroll-wheel step (smooth it) or a trackpad/touch stream (already smooth: leave it).
// 1.0.17 only accepted the standard 120-unit wheel step, which missed wheels whose driver sends other sizes
// (Kensington trackball scroll rings, high-resolution wheels) — so the setting seemed to do nothing for them.
export type WheelKind = 'wheel' | 'trackpad';
let lastAt = 0;
let lastKind: WheelKind | null = null;
export const lastWheelKind = () => lastKind;
function classify(e: WheelEvent): WheelKind {
  const now = performance.now();
  const gap = now - lastAt;
  lastAt = now;
  if (e.deltaMode === 1 || e.deltaMode === 2) return 'wheel';
  const legacy = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
  if (typeof legacy === 'number' && legacy !== 0 && legacy % 120 === 0) return 'wheel';
  // Mac trackpads: the legacy value is exactly 3× the delta
  if (typeof legacy === 'number' && legacy !== 0 && Math.abs(Math.abs(legacy) - Math.abs(e.deltaY) * 3) < 1) return 'trackpad';
  // A steady stream of small steps is a trackpad (or a driver that already smooths); separate bigger steps are a wheel
  if (Math.abs(e.deltaY) < 16 && gap < 40) return 'trackpad';
  if (!Number.isInteger(e.deltaY) && Math.abs(e.deltaY) < 16) return 'trackpad';
  return 'wheel';
}
function scrollableParent(el: Element | null, dy: number): HTMLElement | null {
  for (let n = el as HTMLElement | null; n && n !== document.body; n = n.parentElement) {
    const st = getComputedStyle(n);
    if (!/(auto|scroll|overlay)/.test(st.overflowY) || n.scrollHeight <= n.clientHeight + 1) continue;
    if (n instanceof HTMLSelectElement || n instanceof HTMLTextAreaElement) return null; // let them scroll natively
    const room = dy > 0 ? n.scrollHeight - n.clientHeight - n.scrollTop : n.scrollTop;
    if (room > 0.5) return n;
  }
  return null;
}

type Anim = { target: number; raf: number };
const anims = new WeakMap<HTMLElement, Anim>();

function glide(el: HTMLElement, by: number) {
  const max = el.scrollHeight - el.clientHeight;
  let a = anims.get(el);
  if (!a) { a = { target: el.scrollTop, raf: 0 }; anims.set(el, a); }
  a.target = Math.max(0, Math.min(max, a.target + by));
  if (a.raf) return;
  const step = () => {
    const cur = el.scrollTop;
    const diff = a!.target - cur;
    if (Math.abs(diff) < 0.6) { el.scrollTop = a!.target; a!.raf = 0; anims.delete(el); return; }
    el.scrollTop = cur + diff * 0.2; // ease out: ~200 ms per notch
    if (el.scrollTop === cur) { a!.raf = 0; anims.delete(el); return; } // hit an edge
    a!.raf = requestAnimationFrame(step);
  };
  a.raf = requestAnimationFrame(step);
}

let installed = false;
export function installSmoothScroll() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('wheel', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || !e.deltaY) return;
    lastKind = classify(e);
    emit();
    if (lastKind !== 'wheel') return;
    const speed = getScrollSpeed();
    const smooth = getSmoothScroll();
    const el = scrollableParent(e.target as Element, e.deltaY);
    if (!el) return;
    e.preventDefault();
    const px = (e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY) * speed;
    if (smooth) glide(el, px);
    else el.scrollTop += px;
  }, { passive: false });
}
