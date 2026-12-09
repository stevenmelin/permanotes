import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor as TEditor } from '@tiptap/react';
import { Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { BulletList, TaskItem, TaskList } from '@tiptap/extension-list';
import { TextStyleKit } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import { Placeholder } from '@tiptap/extensions';
import { AttachmentNode } from './AttachmentNode';
import { Indent, indentLess, indentMore } from './Indent';
import { EmojiFontCleanup } from './EmojiFont';
import { ListJoin, canJoinListAbove, canSplitList, joinListAbove, splitListHere } from './ListJoin';
import { TextSelection } from '@tiptap/pm/state';
import { isDesktop } from '../lib/platform';
import { askText } from './Prompt';
import { getNoteZoom, onNoteZoom } from '../lib/viewprefs';
import { getScroll, restoreScroll, saveScroll } from '../lib/scrollmem';
import { rememberUrl, resolveHtml, unresolveHtml } from '../lib/attachments';
import { addAttachment, updateNote } from '../lib/store';
import type { Note } from '../lib/types';
import { pickFiles } from '../lib/platform';
import { errText } from '../lib/util';
import { ArrowDownToLine, Bold, Gauge, Image as ImageIcon, IndentDecrease, IndentIncrease, Italic, Link, List, ListOrdered, ListTodo, Paperclip, Plus, Redo2, Save, Strikethrough, Table, Underline, Undo2 } from 'lucide-react';
import { ColorMenu, IconButton, MenuButton, MenuItem, lastColor } from './ToolbarParts';
import { SnapDivider, insertSnapDivider, scrollToSnap } from './SnapDivider';
import { PCT_FACTORY, PCT_MAX, PCT_MIN, getDefaultPct, getScrollPct, setDefaultPct, getSmoothScroll, hasMouse, lastWheelKind, onScrollPrefs, setScrollPct, setSmoothScroll } from '../lib/smoothScroll';

// Bullet lists remember their marker (disc, circle, square, dash, none) like OneNote.
export const BULLET_STYLES = ['disc', 'circle', 'square', 'dash', 'none'] as const;
const StyledBulletList = BulletList.extend({
  addAttributes() {
    return {
      bullet: {
        default: null,
        parseHTML: (el: HTMLElement) => el.getAttribute('data-bullet'),
        renderHTML: (a: { bullet?: string | null }) => (a.bullet ? { 'data-bullet': a.bullet } : {}),
      },
    };
  },
});

// Word's keys for bigger / smaller text (the A+ / A− buttons were folded into the size list)
const FontSizeKeys = Extension.create({
  name: 'pnFontSizeKeys',
  addKeyboardShortcuts() {
    const step = (dir: 1 | -1) => () => {
      const ed = this.editor;
      const n = Number(sizeValue(ed.getAttributes('textStyle').fontSize as string | undefined)) || 11;
      const next = dir > 0 ? SIZES.find((x) => x > n) ?? n : [...SIZES].reverse().find((x) => x < n) ?? n;
      return next === 11 ? ed.chain().focus().unsetFontSize().run() : ed.chain().focus().setFontSize(`${next}pt`).run();
    };
    return { 'Mod-Shift->': step(1), 'Mod-Shift-.': step(1), 'Mod-Shift-<': step(-1), 'Mod-Shift-,': step(-1) };
  },
});

export const editorExtensions = [
  StarterKit.configure({ link: { openOnClick: true, autolink: true }, bulletList: false }),
  StyledBulletList,
  TextStyleKit,
  Highlight.configure({ multicolor: true }),
  TableKit.configure({ table: { resizable: true } }),
  TaskList,
  TaskItem.configure({ nested: true }),
  Image.configure({ allowBase64: false }),
  AttachmentNode,
  Indent,
  EmojiFontCleanup,
  ListJoin,
  SnapDivider,
  FontSizeKeys,
  Placeholder.configure({ placeholder: 'Start writing…' }),
];

const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];
const FONTS = ['Arial', 'Aptos', 'Segoe UI', 'Verdana', 'Georgia', 'Times New Roman', 'Courier New', 'Comic Sans MS'];
// "20pt" -> "20", "16px" -> "12", nothing -> "11" (the default)
function sizeValue(fs?: string): string {
  if (!fs) return '11';
  const n = parseFloat(fs);
  if (Number.isNaN(n)) return '11';
  return String(Math.round((fs.endsWith('px') ? n * 0.75 : n) * 2) / 2);
}
function fontFamilyValue(ff?: string): string {
  if (!ff) return 'default';
  const first = ff.split(',')[0].replace(/['"]/g, '').trim();
  return /^calibri$/i.test(first) ? 'default' : first;
}

const ICON = 16;
const snappedThisSession = new Set<string>();

function blockStyle(editor: TEditor): string {
  for (const l of [1, 2, 3]) if (editor.isActive('heading', { level: l })) return `h${l}`;
  return 'p';
}

const BULLET_CHOICES: [string, string][] = [['disc', '●  Bullet'], ['circle', '○  Circle'], ['square', '▪  Square'], ['dash', '–  Dash'], ['none', '    No bullet']];
function setBullet(editor: TEditor, v: string) {
  const ch = editor.chain().focus();
  if (!editor.isActive('bulletList')) ch.toggleBulletList();
  ch.updateAttributes('bulletList', { bullet: v === 'disc' ? null : v }).run();
}

const NUMBER_CHOICES: [string, string][] = [['1', '1, 2, 3'], ['a', 'a, b, c'], ['A', 'A, B, C'], ['i', 'i, ii, iii'], ['I', 'I, II, III']];
const numType = (editor: TEditor) => ((editor.getAttributes('orderedList').type as string | null) ?? '1');
/** Numbered (1, 2, 3) and lettered (a, b, c) buttons: turn the list on in that style, switch style, or turn it off if it's already that style. */
function setNumbering(editor: TEditor, v: string) {
  const ch = editor.chain().focus();
  if (editor.isActive('orderedList')) {
    if (numType(editor) === v) { ch.toggleOrderedList().run(); return; }
  } else ch.toggleOrderedList();
  ch.updateAttributes('orderedList', { type: v === '1' ? null : v }).run();
}

function ListSplitJoin({ editor, close }: { editor: TEditor; close: () => void }) {
  const split = canSplitList(editor), join = canJoinListAbove(editor);
  if (!split && !join) return null;
  return <>
    <div className="ch">List</div>
    {split && <MenuItem onClick={() => { close(); editor.commands.focus(); splitListHere(editor); }}>Split list here (numbering restarts)</MenuItem>}
    {join && <MenuItem onClick={() => { close(); editor.commands.focus(); joinListAbove(editor); }}>Join with the list above</MenuItem>}
  </>;
}

function ScrollSpeedMenu() {
  const [speed, setSpeed] = useState(getScrollPct);
  const [smooth, setSmooth] = useState(getSmoothScroll);
  const [def, setDef] = useState(getDefaultPct);
  const [kind, setKind] = useState(lastWheelKind);
  useEffect(() => onScrollPrefs(() => { setSpeed(getScrollPct()); setDef(getDefaultPct()); setSmooth(getSmoothScroll()); setKind(lastWheelKind()); }), []);
  return (
    <div className="scroll-speed">
      <div className="ch">Mouse-wheel scrolling (this device)</div>
      <div className="ss-row"><span>Slow</span>
        <input type="range" min={PCT_MIN} max={PCT_MAX} step={1} value={speed} aria-label="Scroll speed"
          onChange={(e) => setScrollPct(Number(e.target.value))} />
        <span>Fast</span></div>
      <div className="ss-val">{speed}%{speed !== def && <button className="mi" onClick={() => setScrollPct(def)}>Reset to {def}%</button>}</div>
      <label className="mi"><input type="checkbox" checked={speed === def}
        onChange={(e) => setDefaultPct(e.target.checked ? speed : null)} /> {speed === def ? `${def}% is your default` : `Make ${speed}% my default`}</label>
      <div className="ss-test">{kind === 'wheel' ? '✓ Your scroll wheel is detected — scrolling is smoothed.'
        : kind === 'trackpad' ? 'Last scroll looked like a trackpad (already smooth, left as is).'
        : 'Turn your scroll wheel over the note to test.'}</div>
      <label className="mi"><input type="checkbox" checked={smooth} onChange={(e) => setSmoothScroll(e.target.checked)} /> Smooth (glide instead of jumping)</label>
    </div>
  );
}

function noteHasSnap(editor: TEditor): boolean {
  let found = false;
  editor.state.doc.descendants((n) => {
    if (found) return false;
    if (n.type.name === 'pnSnap' || (n.type.name === 'paragraph' && /^\s*={10,}\s*$/.test(n.textContent))) found = true;
    return !found;
  });
  return found;
}

// Square-button icons that lucide doesn't have
function ColorIcon({ kind, color }: { kind: 'text' | 'highlight'; color: string }) {
  return (
    <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      {kind === 'text' ? <path d="M6 16 12 3l6 13M8.5 11h7" /> : <><path d="m9 11-5 5v2h4l5-5" /><path d="m21 5-3-3-9 9 3 3z" /></>}
      <rect x="2" y="19" width="20" height="4" rx="1" fill={color} stroke={color === '#FFFFFF' ? '#999' : color} />
    </svg>
  );
}
function AbcIcon() {
  return (
    <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
      <text x="1" y="9" fontSize="8.5" fontWeight="700" fill="currentColor" stroke="none" fontFamily="Arial, sans-serif">a.</text>
      <text x="1" y="21" fontSize="8.5" fontWeight="700" fill="currentColor" stroke="none" fontFamily="Arial, sans-serif">b.</text>
      <path d="M12 6h10M12 18h10" />
    </svg>
  );
}
function DividerIcon() {
  return (
    <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round">
      <path d="M2 10h20M2 14h20" /><path d="M12 2v4M12 18v4" strokeWidth={1.6} />
    </svg>
  );
}

async function insertFiles(editor: TEditor, noteId: string, files: File[]) {
  for (const f of files) {
    const a = await addAttachment(f, f.name, f.type || 'application/octet-stream', noteId);
    if (f.type.startsWith('image/') && !/emf|wmf|tiff/.test(f.type)) {
      editor.chain().focus().setImage({ src: rememberUrl(a.id, f) }).run();
    } else {
      editor.chain().focus().insertContent({ type: 'pnAttachment', attrs: { id: a.id, name: a.name, mime: a.mime } }).run();
    }
  }
}

export function Editor({ note, onError, onExport, showToolbar, textWidth, onTextWidth }: {
  note: Note; onError: (m: string) => void; onExport: () => void;
  showToolbar: boolean; textWidth: number | null; onTextWidth: (w: number | null) => void;
}) {
  const [title, setTitle] = useState(note.title);
  const [tags, setTags] = useState(note.tags.join(', '));
  const [loadIssues, setLoadIssues] = useState<string[]>([]);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [noteZoom, setNoteZoomState] = useState(getNoteZoom);
  useEffect(() => onNoteZoom(setNoteZoomState), []);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHtml = useRef<string>(note.html);
  const noteId = useRef(note.id);
  const ready = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const firstLoad = useRef(true);
  const restoring = useRef(false);

  const editor = useEditor({
    extensions: editorExtensions,
    shouldRerenderOnTransaction: true, // keep toolbar (bold/size/list buttons) in step with the cursor
    content: '',
    editorProps: {
      handlePaste: (_v, ev) => {
        const files = [...(ev.clipboardData?.files ?? [])];
        if (!files.length || !editor) return false;
        void insertFiles(editor, noteId.current, files).catch((e) => onError(`Paste failed: ${errText(e)}`));
        return true;
      },
      handleDrop: (_v, ev) => {
        const files = [...((ev as DragEvent).dataTransfer?.files ?? [])];
        if (!files.length || !editor) return false;
        if (files.every((f) => f.name.toLowerCase().endsWith('.pn'))) return false; // let the app open .pn files
        ev.preventDefault();
        void insertFiles(editor, noteId.current, files).catch((e) => onError(`Drop failed: ${errText(e)}`));
        return true;
      },
    },
    onUpdate: () => { if (ready.current) scheduleSave(); },
  });

  const save = () => {
    if (!editor) return;
    try {
      const html = unresolveHtml(editor.getHTML());
      lastHtml.current = html;
      void updateNote(noteId.current, { html }).catch((e) => onError(`Saving failed: ${errText(e)}`));
    } catch (e) { onError(`Saving failed: ${errText(e)}`); }
  };
  const flush = () => {
    if (!saveTimer.current) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = null;
    save();
  };
  const scheduleSave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { saveTimer.current = null; save(); }, 600);
  };

  // Load content when the note changes (or arrives from another device while not being edited).
  useEffect(() => {
    if (!editor) return;
    const switching = noteId.current !== note.id;
    if (switching) flush();
    if (!switching && ready.current && (note.html === lastHtml.current || saveTimer.current)) return;
    noteId.current = note.id;
    lastHtml.current = note.html;
    ready.current = false;
    let cancelled = false;
    void resolveHtml(note.html).then(({ html, failures }) => {
      if (cancelled) return;
      editor.commands.setContent(html, { emitUpdate: false });
      setLoadIssues(failures);
      ready.current = true;
      // Opening the app / a note: jump to its snap divider (first time this session), otherwise back to
      // where it was last scrolled on this device.
      if (switching || firstLoad.current) {
        firstLoad.current = false;
        const el = scroller.current;
        if (el) {
          const snap = !snappedThisSession.has(note.id);
          snappedThisSession.add(note.id);
          restoring.current = true;
          let userMoved = false;
          const stop = () => { userMoved = true; };
          el.addEventListener('wheel', stop, { once: true, passive: true });
          el.addEventListener('touchstart', stop, { once: true, passive: true });
          const place = () => {
            if (userMoved) return;
            if (!(snap && scrollToSnap(el, false))) restoreScroll(el, getScroll(`note:${note.id}`));
          };
          requestAnimationFrame(place);
          setTimeout(place, 250); // again once pictures above it have loaded and pushed it down
          setTimeout(() => { place(); restoring.current = false; el.removeEventListener('wheel', stop); el.removeEventListener('touchstart', stop); }, 900);
        }
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, note.id, note.html]);

  useEffect(() => { setTitle(note.title); setTags(note.tags.join(', ')); }, [note.id, note.title, note.tags]);
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!editor) return null;
  const c = () => editor.chain().focus();
  const hasSnap = editor.state.doc.content.size > 0 && noteHasSnap(editor);
  const askLink = () => {
    const prev = editor.getAttributes('link').href as string | undefined;
    void askText('Link address (leave empty to remove the link)', prev ?? 'https://').then((url) => {
      if (url === null) return;
      if (url === '') c().unsetLink().run(); else c().extendMarkRange('link').setLink({ href: url }).run();
    });
  };

  return (
    <div className="editor">
      <input className="title" value={title} placeholder="Title"
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => { if (title !== note.title) void updateNote(note.id, { title }).catch((e) => onError(errText(e))); }}
        onKeyDown={(e) => { if (e.key === 'Enter') { (e.target as HTMLInputElement).blur(); editor.commands.focus('start'); } }} />
      <input className="tags" value={tags} placeholder="Tags (comma separated)"
        onChange={(e) => setTags(e.target.value)}
        onBlur={() => {
          const t = [...new Set(tags.split(',').map((x) => x.trim()).filter(Boolean))];
          if (t.join(',') !== note.tags.join(',')) void updateNote(note.id, { tags: t }).catch((e) => onError(errText(e)));
        }} />
      {showToolbar && <div className="toolbar">
        <select className="tbsel para" title="Text style" value={blockStyle(editor)}
          onChange={(e) => { const v = e.target.value; if (v === 'p') c().setParagraph().run(); else c().setHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 }).run(); }}>
          <option value="p">Paragraph</option><option value="h1">Heading 1</option><option value="h2">Heading 2</option><option value="h3">Heading 3</option>
        </select>
        <select className="tbsel" title="Font" value={fontFamilyValue(editor.getAttributes('textStyle').fontFamily as string | undefined)}
          onChange={(e) => { const v = e.target.value; if (v === 'default') c().unsetFontFamily().run(); else c().setFontFamily(v).run(); }}>
          <option value="default">Calibri</option>
          {FONTS.map((f) => <option key={f} value={f} style={{ fontFamily: f }}>{f}</option>)}
          {!['default', ...FONTS].includes(fontFamilyValue(editor.getAttributes('textStyle').fontFamily as string | undefined)) && <option value={fontFamilyValue(editor.getAttributes('textStyle').fontFamily as string | undefined)}>{fontFamilyValue(editor.getAttributes('textStyle').fontFamily as string | undefined)}</option>}
        </select>
        <select className="tbsel size" title="Font size (Ctrl+Shift+> bigger, Ctrl+Shift+< smaller)" value={sizeValue(editor.getAttributes('textStyle').fontSize as string | undefined)}
          onChange={(e) => { const v = e.target.value; if (v === '11') c().unsetFontSize().run(); else c().setFontSize(`${v}pt`).run(); }}>
          {SIZES.map((n) => <option key={n} value={String(n)}>{n}</option>)}
          {!SIZES.map(String).includes(sizeValue(editor.getAttributes('textStyle').fontSize as string | undefined)) && <option value={sizeValue(editor.getAttributes('textStyle').fontSize as string | undefined)}>{sizeValue(editor.getAttributes('textStyle').fontSize as string | undefined)}</option>}
        </select>
        <span className="tb-group">
          <IconButton icon={<Bold size={ICON} />} title="Bold (Ctrl+B)" onClick={() => c().toggleBold().run()} active={editor.isActive('bold')} />
          <IconButton icon={<Italic size={ICON} />} title="Italic (Ctrl+I)" onClick={() => c().toggleItalic().run()} active={editor.isActive('italic')} />
          <IconButton icon={<Underline size={ICON} />} title="Underline (Ctrl+U)" onClick={() => c().toggleUnderline().run()} active={editor.isActive('underline')} />
          <IconButton icon={<Strikethrough size={ICON} />} title="Strikethrough" onClick={() => c().toggleStrike().run()} active={editor.isActive('strike')} />
        </span>
        <span className="tb-group">
          <MenuButton wide title={`Text color (click to use ${lastColor('text')})`} icon={<ColorIcon kind="text" color={lastColor('text')} />}
            main={() => c().setColor(lastColor('text')).run()}>
            {(close) => <ColorMenu kind="text" close={close} apply={(v) => (v ? c().setColor(v).run() : c().unsetColor().run())} />}
          </MenuButton>
          <MenuButton wide title={`Highlight (click to use ${lastColor('highlight')})`} icon={<ColorIcon kind="highlight" color={lastColor('highlight')} />}
            main={() => c().setHighlight({ color: lastColor('highlight') }).run()}>
            {(close) => <ColorMenu kind="highlight" close={close} apply={(v) => (v ? c().setHighlight({ color: v }).run() : c().unsetHighlight().run())} />}
          </MenuButton>
        </span>
        <span className="tb-group">
          <MenuButton title="Bullet list" icon={<List size={ICON} />} active={editor.isActive('bulletList')} main={() => c().toggleBulletList().run()}>
            {(close) => <>
              {BULLET_CHOICES.map(([v, label]) => <MenuItem key={v} active={editor.isActive('bulletList') && ((editor.getAttributes('bulletList').bullet as string | null) ?? 'disc') === v}
                onClick={() => { close(); setBullet(editor, v); }}>{label}</MenuItem>)}
              <ListSplitJoin editor={editor} close={close} />
            </>}
          </MenuButton>
          <MenuButton title="Numbered list (1, 2, 3)" icon={<ListOrdered size={ICON} />} active={editor.isActive('orderedList') && numType(editor) !== 'a'} main={() => setNumbering(editor, '1')}>
            {(close) => <>
              {NUMBER_CHOICES.map(([v, label]) => <MenuItem key={v} active={editor.isActive('orderedList') && numType(editor) === v} onClick={() => { close(); setNumbering(editor, v); }}>{label}</MenuItem>)}
              <ListSplitJoin editor={editor} close={close} />
            </>}
          </MenuButton>
          <IconButton icon={<AbcIcon />} title="Lettered list (a, b, c)" onClick={() => setNumbering(editor, 'a')} active={editor.isActive('orderedList') && numType(editor) === 'a'} />
          <IconButton icon={<ListTodo size={ICON} />} title="Checklist" onClick={() => c().toggleTaskList().run()} active={editor.isActive('taskList')} />
          <IconButton icon={<IndentDecrease size={ICON} />} title="Outdent — move back (Shift+Tab)" onClick={() => { editor.commands.focus(); indentLess(editor); }} />
          <IconButton icon={<IndentIncrease size={ICON} />} title="Indent — move in (Tab)" onClick={() => { editor.commands.focus(); indentMore(editor); }} />
        </span>
        <span className="tb-group">
          <MenuButton title="Insert" icon={<Plus size={ICON} />} active={editor.isActive('table')}>
            {(close) => <>
              <MenuItem onClick={() => { close(); c().insertTable({ rows: 3, cols: 3, withHeaderRow: false }).run(); }}><Table size={14} /> Table</MenuItem>
              <MenuItem onClick={() => { close(); askLink(); }} active={editor.isActive('link')}><Link size={14} /> {editor.isActive('link') ? 'Edit link' : 'Link'}</MenuItem>
              <MenuItem onClick={() => { close(); void pickFiles('image/*', true).then((f) => insertFiles(editor, note.id, f)).catch((e) => onError(errText(e))); }}><ImageIcon size={14} /> Picture</MenuItem>
              <MenuItem onClick={() => { close(); void pickFiles('*/*', true).then((f) => insertFiles(editor, note.id, f)).catch((e) => onError(errText(e))); }}><Paperclip size={14} /> File or audio</MenuItem>
              {editor.isActive('table') && <>
                <div className="ch">Table</div>
                <MenuItem onClick={() => { close(); c().addRowAfter().run(); }}>Add row</MenuItem>
                <MenuItem onClick={() => { close(); c().addColumnAfter().run(); }}>Add column</MenuItem>
                <MenuItem onClick={() => { close(); c().deleteRow().run(); }}>Delete row</MenuItem>
                <MenuItem onClick={() => { close(); c().deleteColumn().run(); }}>Delete column</MenuItem>
                <MenuItem onClick={() => { close(); c().deleteTable().run(); }}>Delete table</MenuItem>
              </>}
              {!isDesktop && <><div className="ch">Note</div><MenuItem onClick={() => { close(); onExport(); }}><Save size={14} /> Save this note as .pn</MenuItem></>}
            </>}
          </MenuButton>
          <IconButton icon={<DividerIcon />} title="Add snap divider here — the note opens at this line, and the Snap button jumps back to it (one per note: adding it again moves it)" onClick={() => insertSnapDivider(editor)} />
          <IconButton icon={<ArrowDownToLine size={ICON} />} title={hasSnap ? 'Snap — jump back to the snap divider' : 'Snap — this note has no snap divider yet (add one with the divider button)'}
            disabled={!hasSnap} onClick={() => { if (scroller.current) scrollToSnap(scroller.current, true); }} />
        </span>
        {(isDesktop || hasMouse()) && <span className="tb-group">
          <MenuButton title="Mouse-wheel scrolling — speed and smoothness" icon={<Gauge size={ICON} />}>
            {() => <ScrollSpeedMenu />}
          </MenuButton>
        </span>}
        <span className="tb-group">
          <IconButton icon={<Undo2 size={ICON} />} title="Undo (Ctrl+Z)" onClick={() => c().undo().run()} disabled={!editor.can().undo()} />
          <IconButton icon={<Redo2 size={ICON} />} title="Redo (Ctrl+Y)" onClick={() => c().redo().run()} disabled={!editor.can().redo()} />
        </span>
      </div>}
      {loadIssues.length > 0 && <div className="warn">Some attachments couldn't be loaded: {loadIssues.join(' · ')}</div>}
      {ctxMenu && (
        <div className="ctx-back" onClick={() => setCtxMenu(null)} onContextMenu={(e) => { e.preventDefault(); setCtxMenu(null); }}>
          <div className="ctx-menu" style={{ left: ctxMenu.x, top: ctxMenu.y }} onClick={(e) => e.stopPropagation()}>
            {canSplitList(editor) && <button onClick={() => { setCtxMenu(null); editor.commands.focus(); splitListHere(editor); }}>✂ Split list here</button>}
            {canJoinListAbove(editor) && <button onClick={() => { setCtxMenu(null); editor.commands.focus(); joinListAbove(editor); }}>⤒ Join with list above</button>}
            <hr />
            <button onClick={() => { setCtxMenu(null); editor.commands.focus(); document.execCommand('cut'); }}>Cut</button>
            <button onClick={() => { setCtxMenu(null); editor.commands.focus(); document.execCommand('copy'); }}>Copy</button>
            {isDesktop && <button onClick={() => { setCtxMenu(null); editor.commands.focus(); document.execCommand('paste'); }}>Paste</button>}
            <button onClick={() => { setCtxMenu(null); indentMore(editor); }}>⇥ Indent</button>
            <button onClick={() => { setCtxMenu(null); indentLess(editor); }}>⇤ Outdent</button>
          </div>
        </div>
      )}
      <div className="content" ref={scroller}
        onContextMenu={(e) => {
          // In a list: our menu (with Split / Join). Elsewhere: the normal right-click menu (spelling, cut, copy, paste).
          const hit = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
          if (!hit) return;
          const { from, to } = editor.state.selection;
          if (hit.pos < from || hit.pos > to) editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, hit.pos)));
          if (!canSplitList(editor) && !canJoinListAbove(editor)) return;
          e.preventDefault();
          setCtxMenu({ x: Math.min(e.clientX, window.innerWidth - 230), y: Math.min(e.clientY, window.innerHeight - 260) });
        }} onScroll={(e) => { if (!restoring.current) saveScroll(`note:${noteId.current}`, (e.target as HTMLElement).scrollTop); }}>
        <div className="page" style={textWidth ? { width: textWidth } : undefined}>
          <div className="note-zoom" style={{ zoom: noteZoom }}><EditorContent editor={editor} /></div>
          <div className="width-handle" title="Drag to make the text narrower or wider. Double-click to fill the window."
            onDoubleClick={() => onTextWidth(null)}
            onPointerDown={(e) => {
              e.preventDefault();
              const page = (e.currentTarget.parentElement as HTMLElement);
              const left = page.getBoundingClientRect().left;
              const max = (page.parentElement as HTMLElement).clientWidth - 8;
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              const move = (ev: PointerEvent) => onTextWidth(Math.max(220, Math.min(max, Math.round(ev.clientX - left))));
              const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
              window.addEventListener('pointermove', move);
              window.addEventListener('pointerup', up);
            }} />
        </div>
      </div>
    </div>
  );
}
