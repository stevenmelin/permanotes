#!/usr/bin/env node
// Static audit: needs only Node itself (no npm install). Checks that things are WIRED UP, not just that they compile.
// Run: node tools/audit.mjs
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const r = (p) => readFileSync(join(ROOT, p), 'utf8');
const rb = (p) => readFileSync(join(ROOT, p));
const problems = [];
let checks = 0;
const check = (ok, msg) => { checks++; if (!ok) problems.push(msg); };
const walk = (d, out = []) => {
  for (const f of readdirSync(join(ROOT, d))) {
    if (f === 'node_modules' || f === '.git' || f === 'dist' || f === 'release') continue;
    const p = join(d, f);
    if (statSync(join(ROOT, p)).isDirectory()) walk(p, out); else out.push(p.replace(/\\/g, '/'));
  }
  return out;
};
const files = walk('.').map((f) => f.replace(/^\.\//, ''));
const pkg = JSON.parse(r('package.json'));

// 1. Windows batch files must be CRLF (cmd.exe breaks on LF-only goto labels)
for (const f of files.filter((f) => f.endsWith('.bat'))) {
  const b = rb(f).toString('latin1');
  check(!/[^\r]\n/.test(b) && b.includes('\r\n'), `${f}: must use CRLF line endings`);
}
// .gitattributes must keep them CRLF on checkout
check(/\*\.bat\s+text\s+eol=crlf/.test(r('.gitattributes')), '.gitattributes: *.bat must be eol=crlf');

// 2. .command scripts: executable in git, LF endings, bash shebang
for (const f of files.filter((f) => f.endsWith('.command'))) {
  const b = r(f);
  check(b.startsWith('#!/bin/bash'), `${f}: must start with #!/bin/bash`);
  check(!b.includes('\r'), `${f}: must use LF line endings`);
  let mode = '';
  try { mode = execSync(`git ls-files -s -- "${f}"`, { cwd: ROOT }).toString().slice(0, 6); } catch { /* not a git checkout */ }
  if (mode) check(mode === '100755', `${f}: not executable in git (run: git update-index --chmod=+x "${f}")`);
  else check((statSync(join(ROOT, f)).mode & 0o111) !== 0, `${f}: not executable`);
}

// 3. Required build scripts exist (two per platform: app, then package-only)
for (const f of ['mac/Build Mac App.command', 'mac/Build Mac DMG.command', 'windows/Build Windows App.bat', 'windows/Build Windows Installer.bat', 'installer/permanotes.iss'])
  check(existsSync(join(ROOT, f)), `missing ${f}`);
for (const f of ['START HERE - Windows.txt', 'START HERE - Mac.txt', 'START HERE - iPhone.txt', 'SETUP SYNC.txt', 'docs/README.txt'])
  check(existsSync(join(ROOT, f)), `missing ${f}`);

// 4. Package-only scripts must NOT rebuild the app
check(!/electron-builder|npm (ci|run build)/.test(r('mac/Build Mac DMG.command')), 'Build Mac DMG.command must not rebuild the app');
check(!/electron-builder|npm (ci|run build)/.test(r('windows/Build Windows Installer.bat')), 'Build Windows Installer.bat must not rebuild the app');

// 5. README ships INSIDE the DMG and the installer
const iss = r('installer/permanotes.iss');
check(/\[Files\][\s\S]*Source:\s*"\.\.\\docs\\README\.txt"/.test(iss), 'installer: README.txt missing from [Files]');
check(/\[Icons\][\s\S]*README[\s\S]*Filename:\s*"\{app\}\\README\.txt"/.test(iss), 'installer: README Start-menu shortcut missing');
check(/cp "docs\/README\.txt" "\$STAGE\//.test(r('mac/Build Mac DMG.command')), 'DMG: README.txt not staged next to the app');
check(/ln -s \/Applications/.test(r('mac/Build Mac DMG.command')), 'DMG: Applications shortcut missing');

// 6. Installer paths line up with what electron-builder produces
check(iss.includes('release\\win-unpacked\\*') && r('windows/Build Windows Installer.bat').includes('release\\win-unpacked\\PermaNotes.exe'), 'installer/bat paths do not match electron-builder win-unpacked output');
check(r('mac/Build Mac App.command').includes('release/mac-universal/PermaNotes.app') && r('mac/Build Mac DMG.command').includes('release/mac-universal/PermaNotes.app'), 'mac scripts disagree on the .app path');
check(pkg.build?.productName === 'PermaNotes', 'package.json build.productName must be PermaNotes (exe/app names depend on it)');
check(existsSync(join(ROOT, 'build/icon.png')) && existsSync(join(ROOT, 'build/icon.ico')), 'build/icon.png and build/icon.ico are required');

// 7. .pn file association everywhere
check(pkg.build?.fileAssociations?.some((a) => a.ext === 'pn'), 'package.json: .pn fileAssociation missing (Mac)');
for (const a of pkg.build?.fileAssociations ?? []) if (a.icon) check(existsSync(join(ROOT, 'build', a.icon + '.icns')) && existsSync(join(ROOT, 'build', a.icon + '.ico')), `fileAssociations icon "${a.icon}" needs build/${a.icon}.icns AND .ico (Mac build fails otherwise)`);
check(/Software\\Classes\\\.pn/.test(iss) && /"%1"/.test(iss), 'installer: .pn association missing (Windows)');
const main = r('electron/main.cjs');
check(/app\.on\('open-file'/.test(main), 'electron: macOS open-file handler missing');
check(/second-instance/.test(main) && /filesFromArgv\(process\.argv\)/.test(main), 'electron: Windows .pn argv handling missing');

// 8. IPC: every channel the preload calls has a handler, and every bridge method the app uses exists
const pre = r('electron/preload.cjs');
const invoked = [...pre.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]);
const handled = new Set([...main.matchAll(/ipcMain\.handle\('([^']+)'/g)].map((m) => m[1]));
for (const c of invoked) check(handled.has(c), `IPC channel ${c} is invoked in preload but has no ipcMain.handle`);
check(/webContents\.send\('pn:open-file'/.test(main) && /ipcRenderer\.on\('pn:open-file'/.test(pre), 'IPC pn:open-file not wired both ways');
const bridgeMethods = new Set([...pre.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]));
const platform = r('src/lib/platform.ts');
const iface = platform.slice(platform.indexOf('interface DesktopBridge'), platform.indexOf('}', platform.indexOf('interface DesktopBridge')));
for (const m of iface.matchAll(/^\s+(\w+)\(/gm)) check(bridgeMethods.has(m[1]), `DesktopBridge.${m[1]} is declared but preload does not expose it`);

// window.prompt does not exist in the desktop app (Electron) — 1.0.1 shipped New Folder/Rename/Link broken on PC
for (const f of files.filter((f) => f.startsWith('src/') && /\.(ts|tsx)$/.test(f))) check(!/window\.prompt\(|[^.\w]prompt\(/.test(r(f).replace(/askText|PromptHost/g, '')), `${f}: uses prompt(), which silently does nothing in the desktop app — use askText()`);

// 1.0.3: Tab/Shift+Tab indent must be registered and must not steal Tab from tables
check(/\bIndent,/.test(r('src/components/Editor.tsx')) && /Tab:/.test(r('src/components/Indent.ts')) && /'Shift-Tab':/.test(r('src/components/Indent.ts')), 'Tab/Shift+Tab indent extension not registered in the editor');
check((r('src/components/Indent.ts').match(/isActive\('table'\)\) return false/g) ?? []).length === 2, 'Indent must leave Tab/Shift+Tab to tables');
check(/indentMore\(editor\)/.test(r('src/components/Editor.tsx')) && /indentLess\(editor\)/.test(r('src/components/Editor.tsx')), 'Indent/Outdent toolbar buttons missing');
// toolbar must wrap (never hide buttons behind sideways scrolling)
check(!/\.toolbar[^{]*\{[^}]*(flex-wrap:\s*nowrap|overflow-x:\s*auto)/.test(r('src/styles.css')), 'toolbar must wrap onto more rows, not scroll sideways');
check(/syncToDevices/.test(r('src/App.tsx')) && /export async function syncToDevices/.test(r('src/lib/sync.ts')), 'Sync to Devices button not wired');

// 1.0.4: closing must quit every process, and Setup must close a running copy itself
check(/app\.on\('window-all-closed', \(\) => app\.quit\(\)\)/.test(main), 'closing the window must quit PermaNotes on every platform');
check(/before-quit[\s\S]*app\.exit\(0\)/.test(main), 'missing forced-exit safety net on quit');
check(/CloseApplications=no/.test(iss) && /function PrepareToInstall[\s\S]*CloseRunningPermaNotes/.test(iss) && /taskkill\.exe'\), '\/F \/IM PermaNotes\.exe/.test(iss), 'installer must close a running PermaNotes itself (no "applications are using files" page)');
check(/function InitializeUninstall[\s\S]*CloseRunningPermaNotes/.test(iss), 'uninstaller must close a running PermaNotes');

// 1.0.5: toolbar state (B on/off, font size box) must follow the cursor
check(/shouldRerenderOnTransaction: true/.test(r('src/components/Editor.tsx')), 'editor must re-render on transactions or toolbar states go stale');
check(/setFontSize/.test(r('src/components/Editor.tsx')) && /title="Font size/.test(r('src/components/Editor.tsx')), 'font size control missing from toolbar');

// per-device note text size: zoom only the note (not menus), stored locally, iPhone pinch hooked up
check(/className="note-zoom" style=\{\{ zoom: noteZoom \}\}/.test(r('src/components/Editor.tsx')), 'note text size must zoom the note area only');
check(/gesturechange/.test(r('src/lib/viewprefs.ts')) && /installPinchToTextSize\(\)/.test(r('src/main.tsx')), 'iPhone pinch-to-text-size not installed');
check(!/noteZoom/.test(r('src/lib/sync.ts')) && /localStorage/.test(r('src/lib/viewprefs.ts')), 'note text size must stay on this device (never synced)');

// 9. Every relative import in src resolves
for (const f of files.filter((f) => f.startsWith('src/') && /\.(ts|tsx)$/.test(f))) {
  for (const m of r(f).matchAll(/from\s+'(\.[^']+)'/g)) {
    const base = join(dirname(f), m[1]);
    const ok = ['', '.ts', '.tsx', '/index.ts', '/index.tsx', '.css'].some((ext) => existsSync(join(ROOT, base + ext)));
    check(ok, `${f}: import '${m[1]}' does not resolve`);
  }
}

// 10. Supabase: tables/bucket the code uses exist in schema.sql, with RLS, realtime and server timestamps
const sql = r('supabase/schema.sql');
const sync = r('src/lib/sync.ts');
const tables = new Set([...sync.matchAll(/\.from\('(\w+)'\)/g)].map((m) => m[1]));
const tableConst = /TABLES = \[([^\]]+)\]/.exec(sync)?.[1].match(/'(\w+)'/g)?.map((s) => s.replace(/'/g, '')) ?? [];
for (const t of [...tables, ...tableConst]) {
  check(new RegExp(`create table if not exists public\\.${t}\\b`).test(sql), `schema.sql: table ${t} used by sync.ts is not created`);
  check(new RegExp(`alter table public\\.${t} enable row level security`).test(sql), `schema.sql: RLS not enabled on ${t}`);
  check(new RegExp(`supabase_realtime add table public\\.${t}`).test(sql), `schema.sql: ${t} not added to realtime`);
  check(new RegExp(`create trigger ${t}_touch`).test(sql), `schema.sql: ${t} has no server timestamp trigger`);
}
const bucket = /BUCKET = '(\w+)'/.exec(sync)?.[1];
check(!!bucket && sql.includes(`values ('${bucket}'`), `schema.sql: storage bucket '${bucket}' not created`);
// every column the client sends must exist
const types = r('src/lib/types.ts');
const localOnly = new Set(['dirty', 'synced_at', 'has_blob', 'conflicts', 'stuck']);
for (const [iface2, table] of [['Folder', 'folders'], ['Note', 'notes'], ['AttachmentMeta', 'attachments']]) {
  const body = types.slice(types.indexOf(`interface ${iface2} `), types.indexOf('}', types.indexOf(`interface ${iface2} `)));
  const cols = [...body.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1]).filter((c) => !localOnly.has(c));
  const tdef = sql.slice(sql.indexOf(`public.${table} (`), sql.indexOf(');', sql.indexOf(`public.${table} (`)));
  for (const c of cols) check(new RegExp(`\\n\\s+${c}\\s`).test(tdef), `schema.sql: ${table}.${c} is sent by the app but the column does not exist`);
}
check(/strip\(/.test(sync) && /dirty: _d, synced_at: _s, has_blob: _h/.test(sync), 'sync.ts must strip local-only fields before upload');

// 11. Editor understands every block the OneNote importer produces
const on = r('src/lib/onenote.ts');
const att = r('src/components/AttachmentNode.ts');
const ed = r('src/components/Editor.tsx');
if (on.includes('data-pn-att')) check(att.includes("tag: 'div[data-pn-att]'") && ed.includes('AttachmentNode'), 'importer emits data-pn-att blocks but the editor has no parser for them');
if (on.includes('data-type="taskList"')) check(/TaskList/.test(ed) && /TaskItem/.test(ed), 'importer emits task lists but the editor lacks TaskList/TaskItem');
if (on.includes('<table>')) check(/TableKit/.test(ed), 'importer emits tables but the editor lacks table support');
if (on.includes('<img')) check(/Image\.configure/.test(ed), 'importer emits images but the editor lacks Image');
// Formatting the importer produces must survive in the editor (1.0.1: formatting was being dropped)
if (on.includes('<mark data-color')) check(/Highlight\.configure\(\{ multicolor: true \}\)/.test(ed), 'importer emits highlights but the editor lacks multicolor Highlight');
if (on.includes('<span style=')) check(/TextStyleKit/.test(ed), 'importer emits colored/sized text but the editor lacks TextStyleKit (color, font, size)');
if (on.includes('data-bullet')) {
  check(/StyledBulletList/.test(ed) && /bulletList: false/.test(ed), 'importer emits bullet styles but the editor bullet list does not keep data-bullet');
  const css = r('src/styles.css');
  for (const m of new Set([...on.matchAll(/'(disc|circle|square|dash|none)'/g)].map((x) => x[1]))) if (m !== 'disc') check(css.includes(`ul[data-bullet="${m}"]`), `styles.css has no rule for bullet style "${m}"`);
}
// Every desktop menu command is handled by the app
const appSrc = r('src/App.tsx');
for (const m of new Set([...main.matchAll(/send\('([\w-]+)'\)/g)].map((x) => x[1]))) check(appSrc.includes(`case '${m}':`), `menu command '${m}' (electron/main.cjs) is not handled in App.tsx`);
check(/Menu\.setApplicationMenu/.test(main), 'desktop File menu is not installed');
// 1.0.2: one-way IPC (zoom) needs a listener in main
for (const c of [...pre.matchAll(/ipcRenderer\.send\('([^']+)'/g)].map((m) => m[1])) check(main.includes(`ipcMain.on('${c}'`), `IPC ${c} is sent from preload but main has no ipcMain.on`);
check(/addEventListener\('wheel'[\s\S]*ctrlKey[\s\S]*preventDefault/.test(pre), 'Ctrl+wheel zoom listener missing in preload');
check(/savePrefs\(\)/.test(main) && /setZoomFactor\(prefs\.zoom\)/.test(main) && /did-finish-load/.test(main), 'zoom is not persisted/re-applied on launch');
const minW = Number(/minWidth:\s*(\d+)/.exec(main)?.[1] ?? 9999);
check(minW <= 200, `window minWidth is ${minW}; it must be able to shrink to a narrow strip`);
// fractional custom order + pins need these column types; old databases need the upgrade lines
check(/sort double precision/.test(sql.slice(sql.indexOf('public.notes ('))) && /alter table public\.notes alter column sort type double precision/.test(sql), 'notes.sort must be double precision (drag reorder uses fractions), with an upgrade line for old databases');
check(/alter table public\.notes add column if not exists pinned/.test(sql), 'schema.sql: missing upgrade line for notes.pinned');
check(r('electron/preload.cjs').includes("ipcRenderer.on('pn:menu'") && main.includes("webContents.send('pn:menu'"), 'pn:menu IPC not wired both ways');
check(r('src/lib/util.ts').includes('data-pn-att="'), 'attachmentIdsIn must find data-pn-att blocks (else .pn exports drop attachments)');

// 12. iPhone web app: manifest + service worker wired
check(r('index.html').includes('manifest.webmanifest') && existsSync(join(ROOT, 'public/manifest.webmanifest')), 'web app manifest not linked');
check(r('public/sw.js').includes('__PN_FILES__') && r('vite.config.ts').includes('__PN_FILES__'), 'service worker file list is not injected at build');
check(r('src/main.tsx').includes("serviceWorker.register"), 'service worker is never registered');

// 13. Exporter (OneNote) is shipped and writes what the importer reads
check(existsSync(join(ROOT, 'onenote-exporter/Export-OneNote.ps1')), 'onenote-exporter missing');
const ps = r('onenote-exporter/Export-OneNote.ps1');
check(ps.includes("'pages.json'") && r('src/lib/onenoteImport.ts').includes("'pages.json'"), 'exporter/importer disagree about pages.json');
check(ps.includes("SetAttribute('exportedFile'") && on.includes("getAttribute('exportedFile')"), 'exporter/importer disagree about exportedFile');
check(ps.includes('hierarchy.xml') && r('src/lib/onenoteImport.ts').includes('hierarchy.xml'), 'exporter/importer disagree about hierarchy.xml');

// 14. CI workflow references real scripts
const wf = r('.github/workflows/build.yml');
for (const m of wf.matchAll(/"((?:mac|windows)\/[^"]+\.(?:command|bat))"/g)) check(existsSync(join(ROOT, m[1])), `workflow references missing ${m[1]}`);

// Account-wide artifact quota blocked builds once: deliver via Releases/gh-pages, never Actions artifacts
check(!/upload-artifact|upload-pages-artifact/.test(wf), 'workflow must not use Actions artifacts (account storage quota) - upload to the release instead');
check(/gh release upload[^\n]*Windows-Setup\.exe/.test(wf) && /gh release upload[^\n]*Mac\.dmg/.test(wf), 'workflow must attach both installers to the release');

// 15. Electron origin
check(r('electron/main.cjs').includes("loadURL('app://permanotes/index.html')"), 'electron must load the app:// URL (IndexedDB needs a stable origin)');

// 1.0.6: server timestamps must be compared as times, not text (caused a conflict copy on every save)
check(!/l\.updated_at [<>]=? r\.updated_at|r\.updated_at === l\.synced_at|l\.updated_at !== r\.updated_at/.test(sync), 'sync.ts compares server/app timestamps as text — use normTime/sameTime/newer');
check(/decideNote\(/.test(sync) && /normTime\(r\.updated_at\)/.test(sync), 'pull must normalise server timestamps and use decideNote');
check(!/\(conflict copy\)`/.test(sync), 'sync must not create separate "(conflict copy)" notes — keep conflicts inside the note');
check(/conflicts: _c/.test(sync) && /conflicts: _c/.test(r('src/lib/pnfile.ts')), 'local-only conflicts must not be uploaded or written to .pn files');
check(/mergeOldConflictCopies/.test(r('src/App.tsx')), 'old conflict copies are never merged');
check(/pn\.last/.test(r('src/App.tsx')), 'last opened note is not remembered');

// 1.0.8: reopen at the same scroll position (per device, per note)
check(/ref=\{scroller\}[\s\S]{0,1500}onScroll=\{/.test(r('src/components/Editor.tsx')) && /restoreScroll\(el, getScroll\(`note:/.test(r('src/components/Editor.tsx')), 'note scroll position is not saved/restored');
check(/pagehide/.test(r('src/lib/scrollmem.ts')) && /visibilitychange/.test(r('src/lib/scrollmem.ts')), 'scroll position must be flushed when the app closes or goes to background (iPhone)');

// 1.0.10: emoji fonts from OneNote leaked into the text typed after an emoji
check(/EmojiFontCleanup,/.test(r('src/components/Editor.tsx')), 'emoji font cleanup is not registered in the editor');
check(/emoji\|segoe ui symbol/i.test(r('src/lib/onenote.ts')), 'OneNote importer must drop emoji-only fonts');

// 1.0.11: adjacent same-style lists must join so numbering continues after deleting a line
check(/ListJoin,/.test(r('src/components/Editor.tsx')), 'list joining (continuous numbering) is not registered in the editor');
check(/sameList[\s\S]*b\.attrs\.split/.test(r('src/components/ListJoin.ts')) && /addGlobalAttributes/.test(r('src/components/ListJoin.ts')), 'split lists must be kept apart by the auto-join (data-split attribute on every list type)');
check(/splitListHere\(editor\)/.test(r('src/components/Editor.tsx')) && /onContextMenu=/.test(r('src/components/Editor.tsx')), 'Split list is missing from the toolbar or the right-click menu');

// 1.0.12: tabs, note windows, custom folders
const app2 = r('src/App.tsx'), store2 = r('src/lib/store.ts'), nl = r('src/components/NoteList.tsx');
check(/localStorage\.setItem\('pn\.tabs'/.test(app2) && /className="tabs"/.test(app2), 'note tabs missing or not remembered');
check(/onAuxClick/.test(nl) && /onOpenNewTab/.test(nl), 'middle-click / Open in new tab missing in the note list');
check(/onDraggedOut\(ids\)/.test(nl) && /dragEnded\(ids\)/.test(app2) && /getCursorScreenPoint/.test(main), 'dragging a note out must be decided by the real mouse position (page drop coordinates are 0 on Mac — 1.0.12 bug)');
check(!/setData\('text\/plain'/.test(nl), 'note drags must not carry plain text (Finder makes a text clipping instead of a note window)');
check(/draggable=\{!!n/.test(app2) && /dragEnded\(\[n\.id\]\)/.test(app2), 'tabs must be draggable out into their own window');
check(/new BroadcastChannel\('permanotes-store'\)/.test(store2) && /channel\?\.postMessage/.test(store2), 'note windows would not see each other\'s edits (no BroadcastChannel)');
check(/if \(SOLO_NOTE\) return;\s*\n?\s*await startSync\(\)/.test(r('src/main.tsx').replace(/\/\/[^\n]*\n/g, '')), 'note windows must not run their own sync (the main window syncs)');
check(/win\.on\('closed', \(\) => \{ win = null; app\.quit\(\); \}\)/.test(main), 'closing the main window must close note windows too');
check(/deleteFolder\(id: string, keepNotes/.test(store2) && /askChoice\(`Delete the folder/.test(app2), 'deleting a folder must offer keep-notes vs delete-notes');
check(/Add to folder/.test(nl) && /addToFolder/.test(app2), 'right-click › Add to folder missing');
check(/const folder_id: string \| null = null;/.test(r('src/lib/onenoteImport.ts')), 'OneNote import must not create Notebook/Section folders any more');
check(/IMPORT_FOLDER_CUTOFF/.test(store2), 'old OneNote import folders are never flattened');

// 1.0.15: an iPhone picture failed to upload every minute (400) and turned the whole sync button red
const dbsrc = r('src/lib/db.ts');
check(/pnBytes/.test(dbsrc) && /blob\.arrayBuffer\(\)/.test(dbsrc), 'attachment data must be stored as raw bytes (Safari loses Blobs kept in IndexedDB)');
check(/db\.getBytes\(a\.id\)/.test(sync) && /upload\(`\$\{userId\}\/\$\{a\.id\}`, data\.bytes/.test(sync), 'attachments must upload raw bytes, not a Blob (Safari sends an empty multipart body)');
check(/filter\(\(a\) => a\.dirty && !a\.stuck\)/.test(sync) && /stuck: `\$\{where\}/.test(sync), 'an attachment whose data is gone must be parked, not retried (and failed) every minute');
check(/stuck: _k/.test(sync), 'the local-only "stuck" field must never be sent to Supabase');
check(/retryStuck\(\)/.test(r('src/components/Settings.tsx')) && /dropStuck/.test(r('src/components/Settings.tsx')), 'Settings must offer Retry / Stop trying for stuck uploads');
check(/sync\.warnings\.length/.test(app2), 'the sync button must show stuck uploads separately from real sync failures');

// 1.0.16: simpler toolbar, Word-style colors, a,b,c lists, snap divider
const ed16 = r('src/components/Editor.tsx'), tp = r('src/components/ToolbarParts.tsx'), snap = r('src/components/SnapDivider.ts');
check(!/>Save \.pn</.test(ed16) && /'save-note'/.test(main), 'Save .pn belongs in the File menu, not the note toolbar');
check(!/>H1<|>H2</.test(ed16) && /<option value="p">Paragraph<\/option>/.test(ed16), 'headings must live in the Paragraph style list');
check(/title="Lettered list \(a, b, c\)"/.test(ed16) && /setNumbering\(editor, 'a'\)/.test(ed16), 'a, b, c list button missing');
check(/recentColors/.test(tp) && /type="color"/.test(tp) && /Theme colors/.test(tp) && /Standard colors/.test(tp), 'color menus need theme, standard, recent and custom colors');
check((ed16.match(/<ColorMenu kind="(text|highlight)"/g) || []).length === 2, 'both text color and highlight must use the full color menu');
check(/aria-label=\{title\}/.test(tp) && /title=\{title\}/.test(tp), 'toolbar buttons must show their full name on hover');
check(/SnapDivider,/.test(ed16) && /hr\[data-snap\]/.test(snap), 'snap divider is not registered in the editor');
check(/insertSnapDivider\(editor\)/.test(ed16) && /scrollToSnap\(scroller\.current, true\)/.test(ed16), 'divider and Snap buttons must be wired');
check(/snappedThisSession/.test(ed16) && /scrollToSnap\(el, false\)/.test(ed16), 'opening a note must jump to its snap divider');
check(/={10,}/.test(snap), 'notes without a snap divider should snap to a typed ========== line');
check(/<Strikethrough /.test(ed16), 'strikethrough needs the S-with-a-line icon');

// 1.0.17: smooth, adjustable mouse-wheel scrolling
const ss = r('src/lib/smoothScroll.ts');
check(/installSmoothScroll\(\);/.test(r('src/main.tsx')), 'smooth scrolling is never installed');
check(/passive: false/.test(ss) && /e\.preventDefault\(\)/.test(ss) && /classify\(e\)/.test(ss), 'wheel notches must be taken over (and trackpads left alone)');
check(!/% 120 === 0\) return 'trackpad'/.test(ss) && /return 'wheel';\r?\n\}/.test(ss), 'any wheel that is not clearly a trackpad must be smoothed (1.0.17 missed Kensington trackball scroll rings)');
check(/ss-test/.test(ed16) && /lastWheelKind/.test(ed16), 'the scroll menu must show whether the wheel was detected');
check(/PCT_MIN = 1, PCT_MAX = 100, PCT_FACTORY = 40/.test(ss) && /0\.3 \/ 50/.test(ss), 'scroll speed is 1–100 % (50 % = the old 30 %, 0.3×), default 40 %');
check(/setDefaultPct\(e\.target\.checked \? speed : null\)/.test(ed16) && /setScrollPct\(def\)/.test(ed16), 'scroll menu needs "make this my default" and Reset must go to that default');
check(/OLD_SPEED_KEY/.test(ss), 'a speed chosen in 1.0.17/1.0.18 must carry over to the new scale');
check(/e\.ctrlKey/.test(ss), 'Ctrl+wheel must stay zoom, not scroll');
check(/<ScrollSpeedMenu \/>/.test(ed16) && /setScrollPct\(/.test(ed16) && /isDesktop \|\| hasMouse\(\)/.test(ed16), 'scroll speed control missing from the ribbon');
check(!/notes\.some\(\(n\) => !n\.tags\.includes\('onenote'\)\)\) continue/.test(store2), 'one non-OneNote note must not block removing the OneNote folders (1.0.12 bug)');
check(/\(desktop \|\| !narrow/.test(app2), 'tabs must show in a narrow desktop window (1.0.12 hid them)');

const rel = relative(process.cwd(), ROOT) || '.';
if (problems.length) {
  console.error(`\nAUDIT FAILED — ${problems.length} problem(s) in ${checks} checks (${rel}):`);
  for (const p of problems) console.error(`  ✗ ${p}`);
  process.exit(1);
}
console.log(`Audit passed: ${checks} checks.`);
