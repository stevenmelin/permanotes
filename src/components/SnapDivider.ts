import { Node, type Editor } from '@tiptap/core';

// The "snap point" divider: a line in the note that the app scrolls to when the note is opened,
// and that the Snap button jumps back to. One per note — adding a new one moves it.
// Saved as <hr data-snap="1">, so older versions still show it as a plain line.
export const SnapDivider = Node.create({
  name: 'pnSnap',
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML() { return [{ tag: 'hr[data-snap]', priority: 60 }]; },
  renderHTML() { return ['hr', { 'data-snap': '1', class: 'snap-divider' }]; },
});

/** Put the snap divider where the cursor is (removing any other snap divider in the note). */
export function insertSnapDivider(editor: Editor) {
  const { state } = editor;
  const type = state.schema.nodes.pnSnap;
  let tr = state.tr;
  const old: number[] = [];
  state.doc.descendants((n, pos) => { if (n.type === type) old.push(pos); });
  for (const pos of old.reverse()) tr = tr.delete(tr.mapping.map(pos), tr.mapping.map(pos) + 1);
  // after the block the cursor is in
  const $pos = tr.doc.resolve(tr.mapping.map(state.selection.$to.pos));
  const at = $pos.depth > 0 ? $pos.after(1) : $pos.pos;
  tr = tr.insert(at, type.create());
  editor.view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
}

const EQUALS_LINE = /^\s*={10,}\s*$/;

/** The element to snap to: the snap divider, or else (older notes) a typed line of ==========. */
export function snapTarget(root: HTMLElement): HTMLElement | null {
  const hr = root.querySelector<HTMLElement>('hr[data-snap]');
  if (hr) return hr;
  for (const p of root.querySelectorAll<HTMLElement>('p')) if (EQUALS_LINE.test(p.textContent ?? '')) return p;
  return null;
}

/** Scroll the note so the snap point sits at the top of the view. Returns false if the note has none. */
export function scrollToSnap(scroller: HTMLElement, smooth: boolean): boolean {
  const t = snapTarget(scroller);
  if (!t) return false;
  const top = t.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 6;
  scroller.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
  return true;
}
