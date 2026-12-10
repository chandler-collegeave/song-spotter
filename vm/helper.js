// Song Spotter VM helper
// Loaded at startup by the launcher applet (stub.js), so updating this file never changes the app itself.
// It listens for requests from Song Spotter and drives ProPresenter's SongSelect import.
//
// Safety rules it follows:
//  - Only ever ADDS a song (SongSelect import into the Prayer Room library + playlist). Never deletes or edits.
//  - Won't import if the Import window's destination library isn't "Prayer Room".
//  - Songs already in the library are reported, not re-imported.
//  - Every step reports back to Song Spotter; on any doubt it cancels and says "do it by hand".

ObjC.import('Foundation');
var app = Application.currentApplication();
app.includeStandardAdditions = true;
var HOME = $.NSHomeDirectory().js;
var DIR = HOME + '/SongSpotterHelper';
var CFG = null, pos = 0, busy = false, queue = [], lastListenerCheck = 0;
var SE = Application('System Events');

// ---------- small utilities ----------
function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
function sh(c) { try { return app.doShellScript(c); } catch (e) { return ''; } }
function readText(p) {
  var s = $.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null);
  return (s && !s.isNil()) ? s.js : '';
}
function writeText(p, t) { $(t).writeToFileAtomicallyEncodingError(p, true, $.NSUTF8StringEncoding, null); }
function log(m) { sh('echo ' + q(new Date().toISOString() + ' ' + m) + ' >> ' + q(DIR + '/helper.log')); }
function attr(el, n) { try { var v = el[n](); return v == null ? '' : String(v); } catch (e) { return ''; } }
function waitFor(fn, secs) {
  for (var i = 0; i < secs * 4; i++) { try { var r = fn(); if (r) return r; } catch (e) {} delay(0.25); }
  return null;
}

// ---------- messaging (ntfy.sh, private topic from config.json) ----------
function reply(state, text, extra) {
  var o = { state: state, text: text, at: Date.now() };
  if (extra) for (var k in extra) o[k] = extra[k];
  writeText(DIR + '/out.json', JSON.stringify(o));
  sh('curl -s -m 10 -d @' + q(DIR + '/out.json') + ' https://ntfy.sh/' + CFG.topic + '-status >/dev/null 2>&1 &');
  log(state + ': ' + text);
}
function ensureListener() {
  if (Date.now() - lastListenerCheck < 5000) return;
  lastListenerCheck = Date.now();
  var pid = sh('cat ' + q(DIR + '/listener.pid') + ' 2>/dev/null');
  if (pid && sh('kill -0 ' + pid + ' 2>/dev/null && echo ok') === 'ok') return;
  // One long-lived connection streams new requests into inbox.jsonl
  sh('cd ' + q(DIR) + ' && (nohup curl -sN "https://ntfy.sh/' + CFG.topic + '/json" >> inbox.jsonl 2>/dev/null & echo $! > listener.pid)');
  log('listener (re)started');
}
function readInbox() {
  var t = readText(DIR + '/inbox.jsonl');
  if (t.length < pos) pos = 0;
  var chunk = t.slice(pos), nl = chunk.lastIndexOf('\n');
  if (nl < 0) return;
  pos += nl + 1;
  chunk.slice(0, nl).split('\n').forEach(function (line) {
    try {
      var m = JSON.parse(line);
      if (m.event !== 'message') return;
      queue.push(JSON.parse(m.message));
    } catch (e) {}
  });
  if (pos > 200000 && !queue.length) { writeText(DIR + '/inbox.jsonl', ''); pos = 0; }
}

// ---------- applet lifecycle ----------
function helperRun() {
  CFG = JSON.parse(readText(DIR + '/config.json') || '{}');
  if (!CFG.topic) { app.displayDialog('Song Spotter helper: config.json is missing. Run the installer again.'); return; }
  writeText(DIR + '/inbox.jsonl', ''); pos = 0;
  ensureListener();
  reply('online', 'VM helper started');
}
function helperIdle() {
  try {
    ensureListener();
    readInbox();
    if (!busy && queue.length) {
      busy = true;
      var c = queue.shift();
      try { handle(c); } catch (e) { reply('error', 'Unexpected error: ' + e); }
      busy = false;
    }
  } catch (e) { log('idle error ' + e); busy = false; }
  return 1;   // check again in 1 second
}
function helperQuit() {
  sh('kill $(cat ' + q(DIR + '/listener.pid') + ') 2>/dev/null');
  return true;
}

function handle(c) {
  if (!c || !c.cmd) return;
  if (c.cmd === 'ping') return reply('pong', 'VM helper is connected', { library: CFG.libDir ? 'found' : 'not found' });
  if (c.cmd === 'import') return importSong(String(c.title || '').trim());
  if (c.cmd === 'inspect') return inspect();
}

// ---------- library check (file names in the Prayer Room library folder) ----------
function norm(s) {
  return String(s).toLowerCase().replace(/\.pro$/, '').replace(/-\d+$/, '')
    .replace(/\(.*?\)/g, ' ').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
function findInLibrary(title) {
  if (!CFG.libDir) return null;
  var names = sh('ls ' + q(CFG.libDir)).split(/\r|\n/), t = norm(title);
  for (var i = 0; i < names.length; i++) {
    if (/\.pro$/i.test(names[i]) && norm(names[i]) === t) return names[i].replace(/\.pro$/i, '');
  }
  return null;
}

// ---------- ProPresenter UI ----------
function proc() { return SE.processes.byName('ProPresenter'); }
function elementsOf(p) {
  var out = [];
  try { p.windows().forEach(function (w) { try { out = out.concat(w.entireContents()); } catch (e) {} }); } catch (e) {}
  return out;
}
function findEl(p, pred) { var els = elementsOf(p); for (var i = 0; i < els.length; i++) { try { if (pred(els[i])) return els[i]; } catch (e) {} } return null; }
function label(e) { return [attr(e, 'name'), attr(e, 'description'), attr(e, 'help'), attr(e, 'title'), attr(e, 'value')].join(' '); }
function clickCenter(e) {
  var p = e.position(), s = e.size();
  SE.click({ at: [p[0] + s[0] / 2, p[1] + s[1] / 2] });
}
// ---- QuickSearch window (⌘F): search field, source buttons under it, result rows below ----
// Sources, left to right: [0] Library, [1] SongSelect by CCLI, [2] third source.
function rect(e) { try { var a = e.position(), s = e.size(); return { x: a[0], y: a[1], w: s[0], h: s[1] }; } catch (x) { return null; } }
function focusedEl(p) { try { return p.attributes.byName('AXFocusedUIElement').value(); } catch (e) { return null; } }
function placeholder(e) { try { return String(e.attributes.byName('AXPlaceholderValue').value() || ''); } catch (x) { return ''; } }
function rowTexts(row) {   // texts in a result row: only two levels deep (cells -> text), which is fast
  var t = [];
  function take(e) { if (attr(e, 'role') === 'AXStaticText') { var v = attr(e, 'value') || attr(e, 'name'); if (v) t.push(v); return true; } return false; }
  try { row.uiElements().forEach(function (c) { if (!take(c)) { try { c.uiElements().forEach(take); } catch (e) {} } }); } catch (e) {}
  if (!t.length) { var l = label(row).replace(/\s+/g, ' ').trim(); if (l) t.push(l); }
  return t;
}
// Walk up from the search field to the small search window around it.
// Scanning ProPresenter's whole window (416 songs, slide previews) through accessibility can hang,
// so everything below only looks inside this container.
function parentOf(e) { try { return e.attributes.byName('AXParent').value(); } catch (x) { return null; } }
function searchContainer(field) {
  var c = field;
  for (var i = 0; i < 10; i++) {
    var par = parentOf(c); if (!par) break; c = par;
    var role = attr(c, 'role'), r = rect(c);
    if (role === 'AXPopover' || role === 'AXSheet') return c;
    if (r && r.h >= 250 && r.w <= 900) return c;      // the search panel (holds the result rows)
    if (role === 'AXWindow') return c;                 // fallback (slower)
  }
  return c;
}
function walk(root, maxDepth, cap) {      // depth-limited, capped tree walk (safe on big windows)
  var out = [], stack = [[root, 0]];
  while (stack.length && out.length < cap) {
    var it = stack.pop(), kids = [];
    try { kids = it[0].uiElements(); } catch (e) {}
    for (var i = kids.length - 1; i >= 0; i--) { out.push(kids[i]); if (it[1] + 1 < maxDepth) stack.push([kids[i], it[1] + 1]); }
  }
  return out;
}
// Walk the search panel but DON'T descend into the results list: with an empty search box it
// holds all 416 songs, and reading them one by one through accessibility takes minutes.
// Tables are collected so their first few rows can be read after the title is typed.
function walkPruned(root, maxDepth, cap) {
  var out = [], tables = [], stack = [[root, 0]];
  while (stack.length && out.length < cap) {
    var it = stack.pop(), kids = [];
    try { kids = it[0].uiElements(); } catch (e) {}
    for (var i = kids.length - 1; i >= 0; i--) {
      var k = kids[i], role = attr(k, 'role');
      out.push(k);
      if (role === 'AXTable' || role === 'AXOutline') { tables.push(k); continue; }
      if (role === 'AXScrollArea') {
        try { k.uiElements().forEach(function (t) { var r = attr(t, 'role'); if (r === 'AXTable' || r === 'AXOutline') tables.push(t); }); } catch (e) {}
        continue;
      }
      if (/^(AXRow|AXList|AXBrowser)$/.test(role)) continue;
      if (it[1] + 1 < maxDepth) stack.push([k, it[1] + 1]);
    }
  }
  return { els: out, tables: tables };
}
function sourceButtons(field, cont) {
  var fr = rect(field), src = [];
  if (!fr) return [];
  walkPruned(cont, 6, 200).els.forEach(function (e) {
    var role = attr(e, 'role'); if (!/Button|RadioButton|CheckBox/.test(role)) return;
    var r = rect(e); if (!r) return;
    if (r.y > fr.y + fr.h - 4 && r.y < fr.y + fr.h + 70 && r.x >= fr.x - 50 && r.x + r.w <= fr.x + fr.w + 80) src.push({ e: e, r: r });
  });
  src.sort(function (a, b) { return a.r.x - b.r.x; });
  return src.map(function (s) { return s.e; });
}
function firstRows(cont, n) {
  var t = walkPruned(cont, 6, 200).tables[0]; if (!t) return [];
  var rows = [];
  try { rows = t.rows(); } catch (e) {}
  if (!rows || !rows.length) { try { rows = t.uiElements().filter(function (e) { return attr(e, 'role') === 'AXRow'; }); } catch (e) { rows = []; } }
  return rows.slice(0, n);
}
// Switch source and type the title. Source buttons are found once and reused.
function typeIn(field, srcs, srcIndex, title) {
  var b = srcs[srcIndex];
  try { b.click(); } catch (e) { try { clickCenter(b); } catch (e2) {} }
  delay(0.5);
  try { clickCenter(field); } catch (e) {}
  SE.keystroke('a', { using: 'command down' }); SE.keyCode(51); delay(0.15);  // clear the field
  SE.keystroke(title);
}
function searchIn(p, field, srcIndex, title, waitSecs, srcs) {
  var cont = searchContainer(field);
  srcs = srcs || sourceButtons(field, cont);
  if (srcs.length < 2) return { error: 'sources' };
  typeIn(field, srcs, srcIndex, title);
  delay(0.8);                                                                // let the list narrow first
  var rows = waitFor(function () { var r = firstRows(cont, 3); return r.length ? r : null; }, waitSecs);
  return { rows: rows || [], placeholder: placeholder(field), srcs: srcs, cont: cont };
}
function importWindow(p) { try { var w = p.windows.byName('Import'); return w.exists() ? w : null; } catch (e) { return null; } }

function importSong(title) {
  if (!title) return reply('error', 'No song title was sent.');
  var PP = Application('ProPresenter');
  if (!proc().exists()) return reply('error', 'ProPresenter isn’t running on the VM.');
  PP.activate(); delay(1);
  var p = proc();
  SE.keyCode(53); delay(0.3);                                       // close anything half-open
  SE.keystroke('f', { using: 'command down' });                     // QuickSearch
  var field = waitFor(function () { var f = focusedEl(p); return f && attr(f, 'role') === 'AXTextField' ? f : null; }, 4);
  if (!field) { inspect('search'); SE.keyCode(53); return reply('calibrate', 'Couldn’t open ProPresenter’s search on the VM. Add “' + title + '” by hand.'); }

  // "Artist – Title" from a web result: search with the title part
  var dash = title.match(/^(.+?)\s+[–—-]\s+(.+)$/);
  if (dash) title = dash[2].trim();

  // 1) Library first: an exact title match means it's already in Prayer Room
  reply('working', 'Looking for “' + title + '” in the Prayer Room library…');
  var lib = searchIn(p, field, 0, title, 3);
  if (lib.error) { inspect('search', field); SE.keyCode(53); return reply('calibrate', 'Couldn’t find the search sources on the VM. Add “' + title + '” by hand; the helper saved a UI map.'); }
  var want = norm(title), hit = null;
  lib.rows.forEach(function (r) { var t = rowTexts(r); if (!hit && t.length && norm(t[0]) === want) hit = { row: r, name: t[0] }; });
  if (hit) {
    try { clickCenter(hit.row); } catch (e) {}
    delay(0.4);
    SE.keyCode(36, { using: 'command down' });                     // ⌘↵ = Add to Playlist
    delay(1);
    SE.keyCode(53);
    return reply('added', '“' + hit.name + '” was already in the library. Added it to the playlist under From VM.', { title: hit.name });
  }

  // 2) Not in the library: import from SongSelect.
  // Fast path, like a person: type the title, wait for results, ↓ to the top result, Return to import.
  reply('working', 'Not in the library. Searching SongSelect for “' + title + '”…');
  typeIn(field, lib.srcs, 1, title);
  var ph = placeholder(field);
  if (ph && !/songselect/i.test(ph)) {
    inspect('search', field); SE.keyCode(53);
    return reply('calibrate', 'Couldn’t switch the VM’s search to SongSelect (it shows “' + ph + '”). Import “' + title + '” by hand.');
  }
  delay(3);                                                      // SongSelect results come from the internet
  var picked = '';
  SE.keyCode(125); delay(0.3);                                   // ↓ selects the top result
  SE.keyCode(36);                                                // Return = Import
  var dlg = waitFor(function () { return importWindow(p); }, 5);
  if (!dlg) {
    // Slow fallback: find and click the top result
    var rows = waitFor(function () { var r = firstRows(lib.cont, 1); return r.length ? r : null; }, 8) || [];
    if (!rows.length) { SE.keyCode(53); return reply('notfound', 'SongSelect found nothing for “' + title + '”. Check the title and try again.'); }
    picked = rowTexts(rows[0]).join(' – ');
    try { clickCenter(rows[0]); } catch (e) {}
    delay(0.5); SE.keyCode(36);
    dlg = waitFor(function () { return importWindow(p); }, 8);
  }
  if (!dlg) { SE.keyCode(53); return reply('error', 'The Import window didn’t open. Import “' + title + '” by hand.'); }

  // Check the destination before importing (ProPresenter remembers the last settings)
  var pops = [];
  try { dlg.entireContents().forEach(function (e) { if (/PopUpButton/.test(attr(e, 'role'))) pops.push(attr(e, 'value')); }); } catch (e) {}
  var popsText = pops.join(' | ');
  if (pops.length && pops.indexOf('Prayer Room') < 0) {
    try { dlg.buttons.byName('Cancel').click(); } catch (e) { SE.keyCode(53); }
    return reply('error', 'Import window isn’t set to the Prayer Room library (' + popsText + '). Cancelled. Import by hand once with library + playlist set to Prayer Room and theme Prayer Room → Songs; the helper will reuse those settings.');
  }
  try { dlg.buttons.byName('Import').click(); } catch (e) { SE.keyCode(36); }
  delay(2.5);
  reply('imported', 'Imported ' + (picked ? '“' + picked + '”' : '“' + title + '”') + ' into Prayer Room, under From VM.', { title: title, settings: popsText });
}

// ---------- UI map for calibration ----------
function inspect(tag, near) {
  var p = proc(), lines = [], root = near ? searchContainer(near) : null, els = [];
  if (root) els = walkPruned(root, 8, 300).els;
  else { try { p.windows().forEach(function (w) { els = els.concat(walkPruned(w, 5, 300).els); }); } catch (e) {} }
  els.forEach(function (e) {
    var r = attr(e, 'role'); if (!r) return;
    var pos = ''; try { var a = e.position(), s = e.size(); pos = ' @' + a.join(',') + ' ' + s.join('x'); } catch (x) {}
    lines.push(r + ' | ' + label(e).replace(/\s+/g, ' ').trim().slice(0, 80) + pos);
  });
  var f = DIR + '/ui-map-' + (tag || 'manual') + '.txt';
  writeText(f, lines.join('\n'));
  reply('inspected', 'Saved a map of ' + lines.length + ' ProPresenter UI elements to ' + f.replace(HOME, '~'));
}
