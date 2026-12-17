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
function sh(c) { try { return app.doShellScript(c).replace(/\r/g, '\n'); } catch (e) { return ''; } }   // doShellScript uses \r between lines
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
// Requests from Song Spotter arrive two ways, both appended to inbox.jsonl:
//  - ppng.io (piping server): ntfy.sh stopped accepting messages sent from web pages in Dec 2026, so Song Spotter
//    sends here. Each GET receives one message, so a small loop reconnects right away.
//  - ntfy.sh, kept in case it accepts browser messages again.
function listenerScript() {
  var t = CFG.topic;
  return '#!/bin/bash\ncd ' + q(DIR) + '\n' +
    'curl -sN "https://ntfy.sh/' + t + '/json" >> inbox.jsonl 2>/dev/null &\n' +
    'while true; do\n' +
    '  curl -s --max-time 3600 "https://ppng.io/' + t + '-cmd" >> inbox.jsonl 2>/dev/null\n' +
    '  printf "\\n" >> inbox.jsonl; sleep 0.5\n' +
    '  pgrep -f "ntfy.sh/' + t + '/json" >/dev/null || (curl -sN "https://ntfy.sh/' + t + '/json" >> inbox.jsonl 2>/dev/null &)\n' +
    'done\n';
}
function stopListener() {
  sh('pkill -f ' + q(DIR + '/listen.sh') + ' 2>/dev/null; pkill -f ' + q('ppng.io/' + CFG.topic) + ' 2>/dev/null; pkill -f ' + q('ntfy.sh/' + CFG.topic + '/json') + ' 2>/dev/null; true');
}
function ensureListener() {
  if (Date.now() - lastListenerCheck < 5000) return;
  lastListenerCheck = Date.now();
  if (sh('pgrep -f ' + q(DIR + '/listen.sh') + ' >/dev/null && echo ok') === 'ok') return;
  stopListener();
  writeText(DIR + '/listen.sh', listenerScript());
  sh('chmod +x ' + q(DIR + '/listen.sh') + ' && (nohup ' + q(DIR + '/listen.sh') + ' >/dev/null 2>&1 &)');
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
      if (m.cmd) return queue.push(m);                         // straight from ppng.io
      if (m.event !== 'message') return;
      queue.push(JSON.parse(m.message));                      // wrapped by ntfy.sh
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
  stopListener();
  return true;
}

function handle(c) {
  if (!c || !c.cmd) return;
  if (c.cmd === 'ping') return reply('pong', 'VM helper is connected', { library: CFG.libDir ? 'found' : 'not found' });
  if (c.cmd === 'import') return importSong(String(c.title || '').trim(), String(c.hint || ''), String(c.heard || ''));
  if (c.cmd === 'inspect') return inspect();
  if (c.cmd === 'dbinfo') return dbInfo();
  if (c.cmd === 'update') return selfUpdate();
  if (c.cmd === 'dbpeek') return dbPeek();
  if (c.cmd === 'libsync') return libSync();
  reply('error', 'This VM helper doesn’t know “' + c.cmd + '” yet. Re-run the install command on the VM to update it.');
}

// ---------- library check (file names in the Prayer Room library folder) ----------
function norm(s) {
  return String(s).toLowerCase().replace(/\.pro$/, '').replace(/-\d+$/, '')
    .replace(/\(.*?\)/g, ' ').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
// ---- Picking the right song when titles overlap ("Doxology (All Praise)" vs "Doxology (Old 100th)") ----
function normFull(s) {   // keeps the words in brackets
  return String(s).toLowerCase().replace(/\.pro(bundle)?$/, '').replace(/-\d+$/, '')
    .replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
function parenOf(s) { var m = String(s).match(/[(\[]([^)\]]*)[)\]]/); return m ? norm(m[1]) : ''; }
var NOISE = /^(lyrics?|chords?|songselect|ccli|praisecharts|youtube|official|video|live|acoustic|audio|music|worship|feat|ft|and|the|by|with|of|a|song|sheet|pdf|tabs?|multitracks?|com|www|genius|spotify|apple)$/;
function hintWords(hint, title) {   // likely artist words: the hint minus the title's own words and site noise
  var tw = {}; normFull(title).split(' ').forEach(function (w) { tw[w] = 1; });
  return normFull(hint).split(' ').filter(function (w) { return w.length > 2 && !tw[w] && !NOISE.test(w); });
}
// Score a result row (its texts: title, then artist/author/etc.) against the request.
// < 0: definitely a different song. 10: exact title. 5: same title without the bracket part. +3 artist found in the hint.
function splitRow(texts) {   // a SongSelect row can come back as one two-line text ("So Be It\nElevation Worship…")
  var out = [];
  texts.forEach(function (t) { String(t).split(/\r|\n|\u2028/).forEach(function (x) { x = x.trim(); if (x) out.push(x); }); });
  return out;
}
function rowScore(texts, req) {
  texts = splitRow(texts);
  if (!texts.length) return -1;
  var name = texts[0], score;
  // Text read as one run ("So Be It Elevation Worship…"): if it starts with the exact title, treat the rest as the artist
  var wantN = normFull(req.title);
  for (var ti = 1; ti < texts.length; ti++) if (normFull(texts[ti]) === wantN) { texts = [texts[ti]].concat(texts.slice(0, ti), texts.slice(ti + 1)); break; }  // title not first (icon label, number…)
  name = texts[0];
  var joined = normFull(texts.join(' '));
  if (normFull(name) !== wantN && norm(name) !== norm(req.title) && joined.indexOf(wantN + ' ') === 0) {
    texts = [req.title, joined.slice(wantN.length + 1)]; name = req.title;
  }
  if (normFull(name) === normFull(req.title)) score = 10;
  else if (norm(name) === norm(req.title)) {
    var a = parenOf(name), b = parenOf(req.title);
    if (a && b && a !== b) return -1;                  // Doxology (Old 100th) is not Doxology (All Praise)
    score = (b && !a) ? 2 : 5;                         // asked for "(All Praise)" but this one has no brackets: too weak to pick
  } else return -1;
  var rest = normFull(texts.slice(1).join(' ')), aw = (req.artistAll && req.artistAll.length) ? req.artistAll : req.artist;
  if (rest && aw.length) {
    var hits = aw.filter(function (w) { return (' ' + rest + ' ').indexOf(' ' + w + ' ') >= 0; }).length;
    score += hits ? 3 : -2;
  }
  return score;
}
function bestRow(rowsTexts, req) {    // index of the clear winner, or -1 (none) / -2 (can't tell them apart)
  var best = -1, bestS = -99, tie = false;
  rowsTexts.forEach(function (t, i) { var sc = rowScore(t, req); if (sc > bestS) { bestS = sc; best = i; tie = false; } else if (sc === bestS && sc >= 0) tie = true; });
  if (bestS < 5) return -1;
  if (tie && bestS < 10) return -2;
  return best;
}
function lyricOverlap(heard, songText) {   // share of the distinct sung words that are in the song
  var song = {}; normFull(songText).split(' ').forEach(function (w) { song[w] = 1; });
  var ws = {}; normFull(heard).split(' ').forEach(function (w) { if (w.length > 2) ws[w] = 1; });
  var k = Object.keys(ws); if (k.length < 8) return null;    // too little to judge
  return k.filter(function (w) { return song[w]; }).length / k.length;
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
function searchIn(p, field, srcIndex, title, waitSecs, srcs, nRows) {
  var cont = searchContainer(field);
  srcs = srcs || sourceButtons(field, cont);
  if (srcs.length < 2) return { error: 'sources' };
  typeIn(field, srcs, srcIndex, title);
  delay(0.8);                                                                // let the list narrow first
  var rows = waitFor(function () { var r = firstRows(cont, nRows || 3); return r.length ? r : null; }, waitSecs);
  return { rows: rows || [], placeholder: placeholder(field), srcs: srcs, cont: cont };
}
// Read result rows one at a time and stop at the first clear winner (reading each row through accessibility
// is the slow part, so don't read ten when the first one is right).
function scanRows(rows, req, filter) {
  var texts = [], best = -1, bestS = -99, tie = false;
  for (var i = 0; i < rows.length; i++) {
    var t = rowTexts(rows[i]); texts.push(t);
    var tt = filter ? filter(t) : t, sc = rowScore(tt, req);
    if (sc > bestS) { bestS = sc; best = i; tie = false; } else if (sc === bestS && sc >= 0) tie = true;
    var strong = sc >= 10 && (!(req.artist.length || (req.artistAll || []).length) || sc >= 13 || tt.length < 2);
    if (strong) return { idx: i, texts: texts };            // exact title (and the artist agrees, when we know it)
  }
  if (bestS < 5) return { idx: -1, texts: texts };
  if (tie && bestS < 10) return { idx: -2, texts: texts };
  return { idx: best, texts: texts };
}
function firstRowText(cont) { var r = firstRows(cont, 1); return r.length ? rowTexts(r[0]).join(' ') : ''; }
function importWindow(p) { try { var w = p.windows.byName('Import'); return w.exists() ? w : null; } catch (e) { return null; } }

function importSong(title, hint, heard) {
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
  // Brackets that describe a recording, not the song ("Noel (Live)", "(Acoustic)", "(feat. …)") aren't in SongSelect's title
  title = title.replace(/\s*[(\[](?:live|acoustic|radio (?:edit|version)|single version|official[^)\]]*|lyrics?[^)\]]*|audio|video|feat\.?[^)\]]*|ft\.?[^)\]]*|featuring[^)\]]*|with [^)\]]*|remix|reprise|spontaneous|piano version|studio version|demo)[)\]]/gi, '').trim() || title;
  var typedArtist = '';
  if (dash) { typedArtist = dash[1]; hint = dash[1] + ' ' + hint; title = dash[2].trim(); }
  // artist: words from the result title (first line); artistAll also counts the web snippet, for scoring only
  var req = { title: title, artist: hintWords(hint.split('\n')[0], title), heard: heard };
  req.artistAll = hintWords(hint, title);
  req.artistQuery = typedArtist ? hintWords(typedArtist, title) : req.artist;   // what gets added to the SongSelect search
  log('request: ' + title + ' | artist hints: ' + req.artist.join(' ') + ' | heard words: ' + normFull(heard).split(' ').length);

  // 1) Library first: an exact title match means it's already in Prayer Room
  reply('working', 'Looking for “' + title + '” in the Prayer Room library…');
  var baseTitle = title.replace(/\s*[(\[][^)\]]*[)\]]/g, '').trim() || title;
  var lib = searchIn(p, field, 0, baseTitle, 3, null, 6);
  if (lib.error) { inspect('search', field); SE.keyCode(53); return reply('calibrate', 'Couldn’t find the search sources on the VM. Add “' + title + '” by hand; the helper saved a UI map.'); }
  var onlyPrayerRoom = function (t) { t = splitRow(t); return t.length < 2 || /prayer\s*room/i.test(t.slice(1).join(' ')) ? [t[0]] : []; };
  var libScan = scanRows(lib.rows, { title: req.title, artist: [] }, onlyPrayerRoom);
  var libTexts = libScan.texts, libOk = libTexts.map(onlyPrayerRoom), k = libScan.idx;
  log('library rows: ' + libTexts.map(function (t) { return '[' + t.join(' · ') + ']'; }).join(' ') + ' → ' + k);
  if (k === -2) {
    SE.keyCode(53);
    var names = libOk.filter(function (t) { return rowScore(t, req) >= 5; }).map(function (t) { return t[0]; });
    return reply('error', 'More than one song in Prayer Room matches “' + title + '”: ' + names.join(', ') + '. Send the full title (e.g. with the part in brackets).');
  }
  if (k >= 0) {
    // Select with the arrow keys (same as a person would; clicking a row can move focus away from QuickSearch)
    try { clickCenter(field); } catch (e) {}
    delay(0.2);
    for (var d = 0; d <= k; d++) { SE.keyCode(125); delay(0.15); }  // ↓ to row k
    delay(0.3);
    SE.keyCode(36, { using: 'command down' });                     // ⌘↵ = Add to Playlist
    delay(1.2);
    log('library: added row ' + k + ' “' + libTexts[k][0] + '”');
    SE.keyCode(53);
    return reply('added', '“' + libTexts[k][0] + '” was already in Prayer Room. Added it to the playlist.', { title: libTexts[k][0] });
  }

  // 2) Not in the library: import from SongSelect.
  // Fast path, like a person: type the title, wait for results, ↓ to the top result, Return to import.
  reply('working', 'Not in the library. Searching SongSelect for “' + title + '”…');
  // SongSelect's search ranks loosely ("Doxology (All Praise)" doesn't put the Cody Carnes song near the top,
  // "doxology carnes" does), so try a few queries and read the results each time.
  var plain = title.replace(/[()\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  var queries = [];
  if (req.artistQuery.length) queries.push(baseTitle + ' ' + req.artistQuery.slice(0, 3).join(' '));   // title + artist
  queries.push(plain);
  if (baseTitle !== plain) queries.push(baseTitle);
  var picked = '', pickIdx = -1, pickRow = null, seenTexts = [], readable = false;
  for (var qi = 0; qi < queries.length && pickIdx < 0; qi++) {
    var before = qi === 0 ? '' : firstRowText(lib.cont);
    typeIn(field, lib.srcs, 1, queries[qi]);
    if (qi === 0) {
      var ph = placeholder(field);
      if (ph && !/songselect/i.test(ph)) {
        inspect('search', field); SE.keyCode(53);
        return reply('calibrate', 'Couldn’t switch the VM’s search to SongSelect (it shows “' + ph + '”). Import “' + title + '” by hand.');
      }
    }
    // SongSelect results come from the internet: wait until the list shows results for this query, not a fixed 3 s
    var t0 = Date.now();
    waitFor(function () { var f = firstRowText(lib.cont); return f && f !== before ? f : null; }, 6);
    delay(0.6);                                                  // let the rest of the list fill in
    var ssRows = firstRows(lib.cont, 10);
    var sc2 = scanRows(ssRows, req), ssTexts = sc2.texts;
    log('songselect “' + queries[qi] + '” (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s): ' + ssTexts.map(function (t) { return '[' + t.join(' · ') + ']'; }).join(' ') + ' → ' + sc2.idx);
    if (!ssTexts.some(function (t) { return t.length; })) continue;
    readable = true; seenTexts = seenTexts.concat(ssTexts);
    var k2 = sc2.idx;
    if (k2 === -2) { k2 = -1; for (var j = 0; j < ssTexts.length; j++) if (rowScore(ssTexts[j], req) >= 8) { k2 = j; break; } }
    if (k2 >= 0) { pickIdx = k2; pickRow = ssRows[k2]; picked = ssTexts[k2].join(' – '); }
  }
  if (pickIdx < 0) {
    SE.keyCode(53);
    if (!readable) return reply('error', 'Couldn’t read SongSelect’s results on the VM, so nothing was imported. Import “' + title + '” by hand.');
    return reply('notfound', 'SongSelect has no exact match for “' + title + '”' + (req.artist.length ? '' : ' (adding the artist helps, e.g. “Cody Carnes – Doxology (All Praise)”)') + '. Closest: ' + seenTexts.slice(0, 3).map(function (t) { return t.join(' – '); }).join('; ') + '.');
  }
  log('songselect pick ' + pickIdx + ': ' + picked);
  try { clickCenter(field); } catch (e) {}
  delay(0.2);
  for (var d2 = 0; d2 <= pickIdx; d2++) { SE.keyCode(125); delay(0.15); }  // ↓ to the chosen result
  delay(0.2);
  SE.keyCode(36);                                                // Return = Import
  var dlg = waitFor(function () { return importWindow(p); }, 5);
  if (!dlg) {
    // Slow fallback: find and click the top result
    if (!pickRow) { SE.keyCode(53); return reply('error', 'The Import window didn’t open. Import “' + title + '” by hand.'); }
    try { clickCenter(pickRow); } catch (e) {}           // the chosen result, never just the top one
    delay(0.5); SE.keyCode(36);
    dlg = waitFor(function () { return importWindow(p); }, 8);
  }
  if (!dlg) { SE.keyCode(53); return reply('error', 'The Import window didn’t open. Import “' + title + '” by hand.'); }

  // Raw SongSelect copy goes to the "VM Imports" library (emptied weekly), never Default or Prayer Room.
  var lib1 = choosePopup(dlg, isLibraryMenu, 'VM Imports', 'library');
  if (!lib1 || lib1.missing || !/^vm\s*imports?$/i.test(String(lib1.value || '').trim())) {
    try { dlg.buttons.byName('Cancel').click(); } catch (e) { SE.keyCode(53); }
    return reply('error', 'Couldn’t pick the “VM Imports” library in the Import window' + (lib1 && lib1.items ? ' (it lists: ' + lib1.items.filter(Boolean).join(', ') + ')' : '') + '. Cancelled; nothing was imported.');
  }
  var pl1 = choosePopup(dlg, isPlaylistMenu, 'No Playlist', 'playlist');
  try { dlg.buttons.byName('Import').click(); } catch (e) { SE.keyCode(36); }
  delay(2.5);
  reply('working', 'Imported from SongSelect. Formatting “' + title + '” for Prayer Room…');
  formatAndImport(p, title, req);
}

// ---------- Import window popups (Library / Playlist) ----------
function isLibraryMenu(items) { return items.indexOf('Prayer Room') >= 0 && items.indexOf('Default') >= 0 && items.indexOf('No Playlist') < 0; }
function isPlaylistMenu(items) { return items.indexOf('No Playlist') >= 0; }
function popupsOf(win) {
  var pops = [];
  try { win.entireContents().forEach(function (e) { if (attr(e, 'role') === 'AXPopUpButton') pops.push(e); }); } catch (e) {}
  if (!pops.length) pops = walk(win, 10, 400).filter(function (e) { return attr(e, 'role') === 'AXPopUpButton'; });
  pops.sort(function (x, y) { var a = rect(x), b = rect(y); return (a ? a.y : 0) - (b ? b.y : 0); });
  return pops;
}
function openMenuItems(pop) {
  var items = [];
  try { items = pop.menus[0].menuItems(); } catch (e) {}
  if (!items.length) try { pop.uiElements().forEach(function (m) { if (attr(m, 'role') === 'AXMenu') items = m.menuItems(); }); } catch (e) {}
  return items;
}
// which: 'library' | 'playlist'. The Import window's popups top→bottom: Slides delimited by, Size, Library, Playlist.
// Only the target popup is opened. If its menu can't be read, Escape closes it (or cancels the window): a safe failure.
function choosePopup(win, pred, value, which) {
  var want = new RegExp('^' + value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i');
  var pops = popupsOf(win);
  log('import window popups: ' + pops.map(function (p) { return attr(p, 'value'); }).join(' | '));
  if (pops.length < 2) return false;
  var pop = pops[pops.length - (which === 'library' ? 2 : 1)], items = [], names = [];
  try { pop.click(); delay(0.45); items = openMenuItems(pop); names = items.map(function (it) { return attr(it, 'name') || attr(it, 'title'); }); } catch (e) {}
  log('popup ' + which + ' menu: ' + names.join(' / '));
  if (!names.length || !pred(names)) { try { SE.keyCode(53); delay(0.3); } catch (e) {} return { pop: pop, value: attr(pop, 'value'), missing: true, items: names }; }
  var idx = -1; names.forEach(function (n, k) { if (idx < 0 && want.test(String(n || '').trim())) idx = k; });
  if (idx < 0) { SE.keyCode(53); delay(0.3); return { pop: pop, value: attr(pop, 'value'), missing: true, items: names }; }
  items[idx].click(); delay(0.5);
  return { pop: pop, value: attr(pop, 'value') };
}

// ---------- Format: export the raw import, rebuild it in the Prayer Room layout, import the result ----------
function menuItemsDeep(menu, depth) {
  var out = [];
  try {
    menu.menuItems().forEach(function (it) {
      out.push(it);
      if (depth > 0) { try { if (it.menus.length) out = out.concat(menuItemsDeep(it.menus[0], depth - 1)); } catch (e) {} }
    });
  } catch (e) {}
  return out;
}
function exportCurrentAsBundle(p) {
  var file = p.menuBars[0].menuBarItems.byName('File').menus[0], hit = null;
  // Fast path: the menu item found last time (reading the whole File menu through accessibility takes seconds)
  var cached = readText(DIR + '/export-menu.txt').trim().split('\n').filter(Boolean);
  try {
    if (cached.length === 1) hit = file.menuItems.byName(cached[0]);
    if (cached.length === 2) hit = file.menuItems.byName(cached[0]).menus[0].menuItems.byName(cached[1]);
    if (hit && !hit.exists()) hit = null;
  } catch (e) { hit = null; }
  if (!hit) {
    var names = [], parentName = '';
    file.menuItems().forEach(function (it) {
      var n = attr(it, 'name'); if (n) names.push(n);
      if (hit) return;
      if (/bundle/i.test(n)) { hit = it; writeText(DIR + '/export-menu.txt', n); return; }
      try { if (it.menus.length) it.menus[0].menuItems().forEach(function (sub) { var sn = attr(sub, 'name'); if (!hit && /bundle/i.test(sn)) { hit = sub; writeText(DIR + '/export-menu.txt', n + '\n' + sn); } }); } catch (e) {}
    });
    if (!hit) { log('File menu items: ' + names.join(' | ')); return { error: 'No “Export as Bundle” in the File menu (logged its items).' }; }
  }
  sh('touch ' + q(DIR + '/.export-stamp'));
  // open the containing submenu path by clicking the item (System Events handles nested items)
  try { hit.click(); } catch (e) { return { error: 'Couldn’t click ' + attr(hit, 'name') }; }
  // Wait for the save panel itself (it can take several seconds on the VM), then click its Export button.
  // Pressing Return after a fixed pause missed it when the panel was slow, leaving the panel stuck open.
  var exp = waitFor(function () { return dialogButton(p, /^(export|save)$/i); }, 10);
  if (!exp) { SE.keyCode(53); return { error: 'The export window didn’t open.' }; }
  delay(0.3);
  try { exp.click(); } catch (e) { SE.keyCode(36); }
  // "already exists — Replace?" confirmation, if it shows
  var rep = waitFor(function () { return dialogButton(p, /^replace$/i); }, 2);
  if (rep) { try { rep.click(); } catch (e) { SE.keyCode(36); } }
  var f = waitFor(function () {
    var r = sh('find ' + q(HOME + '/Documents') + ' ' + q(HOME + '/Desktop') + ' -maxdepth 1 -iname "*.probundle" -newer ' + q(DIR + '/.export-stamp') + ' 2>/dev/null | head -1');
    return r || null;
  }, 12);
  return f ? { file: f } : { error: 'The exported bundle never appeared in Documents.' };
}
// A button in a dialog or sheet: looks only at sheets/dialog windows and their first few levels (fast),
// never the main ProPresenter window's contents.
function dialogButton(p, re) {
  var found = null;
  try {
    p.windows().forEach(function (w) {
      if (found) return;
      var roots = [];
      try { roots = w.sheets(); } catch (e) {}
      roots.push(w);                                     // the panel can also be its own window; the walk is capped, so this stays fast
      roots.forEach(function (r) {
        if (found) return;
        walk(r, 4, 150).forEach(function (e) { if (!found && attr(e, 'role') === 'AXButton' && re.test((attr(e, 'name') || attr(e, 'title')).trim())) found = e; });
      });
    });
  } catch (e) {}
  return found;
}
function findReplace(p) {
  var found = null;
  try { p.windows().forEach(function (w) { walkPruned(w, 5, 120).els.forEach(function (e) { if (!found && attr(e, 'role') === 'AXButton' && /^replace$/i.test(attr(e, 'name') || attr(e, 'title'))) found = e; }); }); } catch (e) {}
  return found;
}
function loadStencil() {
  if (typeof ProStencil !== 'undefined') return true;
  try { (0, eval)(readText(DIR + '/pro-stencil.js')); } catch (e) { log('stencil load error ' + e); }
  return typeof ProStencil !== 'undefined';
}
// Hand the lyrics back to Song Spotter so it can recognise this song next time. Same text format as Song Spotter's
// library ("# Title", "% credits", "(label)" + lines). Goes over the private link code's status channel in pieces
// (ntfy messages are capped at 4 KB); Song Spotter puts them back together and adds the song.
function sendSongToSpotter(title, res) {
  try {
    var body = (res.secs || []).map(function (sec) { return (sec.label ? '(' + sec.label + ')\n' : '') + sec.lines.join('\n'); }).join('\n\n');
    if (!body) return;
    var song = JSON.stringify({ title: title, credits: (res.ccli || []).length ? [res.ccli.join(' · ')] : [], body: body });
    var id = String(Date.now()), size = 2500, total = Math.ceil(song.length / size);
    for (var i = 0; i < total; i++) {
      writeText(DIR + '/song.json', JSON.stringify({ state: 'song', id: id, part: i, total: total, data: song.slice(i * size, (i + 1) * size), at: Date.now() }));
      sh('curl -s -m 10 -d @' + q(DIR + '/song.json') + ' https://ntfy.sh/' + CFG.topic + '-status >/dev/null 2>&1');
    }
    log('sent “' + title + '” to Song Spotter (' + total + ' part' + (total > 1 ? 's' : '') + ')');
  } catch (e) { log('send to Song Spotter failed: ' + e); }
}
// Update in place: download the latest helper and formatter from this project's own site (fixed address,
// nothing else), check they parse, then load them over the running code. Saves re-running the installer.
function selfUpdate() {
  var base = 'https://chandler-collegeave.github.io/song-spotter';
  sh('cd ' + q(DIR) + ' && curl -fsSL "' + base + '/vm/helper.js?' + Date.now() + '" -o helper.new.js && curl -fsSL "' + base + '/pro-stencil.js?' + Date.now() + '" -o pro-stencil.new.js');
  var h = readText(DIR + '/helper.new.js'), st = readText(DIR + '/pro-stencil.new.js');
  if (h.length < 1000 || st.length < 1000) return reply('error', 'Update failed: couldn’t download the new helper.');
  try { new Function(h); new Function(st); } catch (e) { return reply('error', 'Update failed: the download didn’t check out (' + e.message + ').'); }
  sh('cd ' + q(DIR) + ' && mv -f helper.new.js helper.js && mv -f pro-stencil.new.js pro-stencil.js');
  var keep = { CFG: CFG, pos: pos, queue: queue, last: lastListenerCheck };
  (0, eval)(h);                                     // new functions replace the running ones…
  CFG = keep.CFG; pos = keep.pos; queue = keep.queue; lastListenerCheck = keep.last; busy = true;   // …but keep the running state
  (0, eval)(st);
  reply('updated', 'VM helper updated.');
}
// ---------- ProPresenter library database: READ-ONLY ----------
// Never opened in place: the database (and its -wal/-shm journal) is copied to a temp folder and the copy is read.
// Nothing here can change ProPresenter's data.
function workspaceDbs() {
  var base = HOME + '/Library/Application Support/RenewedVision/ProPresenter';
  return sh('find ' + q(base) + ' -name "workspace-v1.sqlite3" -o -name "*.sqlite3" 2>/dev/null | grep -v "/out/" | head -10').split('\n').filter(Boolean);
}
function dbCopy(db) {
  var tmp = DIR + '/dbcopy'; sh('rm -rf ' + q(tmp) + ' && mkdir -p ' + q(tmp));
  sh('cp ' + q(db) + ' ' + q(tmp + '/db.sqlite3') + ' 2>/dev/null; for x in -wal -shm; do [ -f ' + q(db) + '"$x" ] && cp ' + q(db) + '"$x" ' + q(tmp + '/db.sqlite3') + '"$x"; done; true');
  return tmp + '/db.sqlite3';
}
function sql(dbFile, query) { return sh('sqlite3 -readonly -separator "\t" ' + q(dbFile) + ' ' + q(query) + ' 2>&1'); }
function sendLong(state, text) {        // status channel messages are capped, so send long reports in pieces
  var id = String(Date.now()), size = 3000, total = Math.max(1, Math.ceil(text.length / size));
  for (var i = 0; i < total; i++) {
    writeText(DIR + '/long.json', JSON.stringify({ state: state, id: id, part: i, total: total, data: text.slice(i * size, (i + 1) * size), at: Date.now() }));
    sh('curl -s -m 10 -d @' + q(DIR + '/long.json') + ' https://ntfy.sh/' + CFG.topic + '-status >/dev/null 2>&1');
  }
}
// Structure only (tables, columns, row counts, value sizes): no lyrics are sent.
function dbInfo() {
  var dbs = workspaceDbs(), out = ['databases: ' + dbs.length];
  dbs.forEach(function (db) {
    out.push('== ' + db.replace(HOME, '~') + ' (' + sh('du -h ' + q(db) + ' | cut -f1') + ')');
    var f = dbCopy(db);
    sql(f, "select name from sqlite_master where type='table' order by name").split('\n').filter(Boolean).forEach(function (t) {
      var cols = sql(f, 'pragma table_info("' + t + '")').split('\n').map(function (l) { var c = l.split('\t'); return c[1] + ':' + c[2]; }).join(', ');
      var n = sql(f, 'select count(*) from "' + t + '"');
      out.push(t + ' [' + n + ' rows] ' + cols);
      var sizes = sql(f, 'pragma table_info("' + t + '")').split('\n').map(function (l) { return l.split('\t')[1]; }).filter(Boolean)
        .map(function (c) { return 'max(length("' + c + '"))'; }).join(',');
      if (sizes) out.push('   max sizes: ' + sql(f, 'select ' + sizes + ' from "' + t + '"'));
      var types = sql(f, 'select typeof(rowid) from "' + t + '" limit 0');
    });
  });
  sendLong('dbinfo', out.join('\n'));
  reply('inspected', 'Sent the library database layout (structure only).');
}
// Where songs live in the database: kinds, sample paths, and the first bytes of stored documents. No lyrics.
function dbPeek() {
  var db = workspaceDbs().filter(function (d) { return /workspace-v1/.test(d); })[0];
  if (!db) return reply('error', 'No ProPresenter workspace database found.');
  var f = dbCopy(db), out = [];
  out.push('kinds: ' + sql(f, "select kind, location_type, scope, count(*) from workspace_streams group by 1,2,3").replace(/\n/g, ' | '));
  out.push('paths: ' + sql(f, "select kind || ' ' || core_path from workspace_streams where core_path not like '%.pro' limit 15").replace(/\n/g, ' | '));
  out.push('pro paths: ' + sql(f, "select core_path from workspace_streams where core_path like '%.pro' limit 6").replace(/\n/g, ' | '));
  out.push('libraries: ' + sql(f, "select substr(core_path,1,instr(core_path,'/')) || ' ' || count(*) from workspace_streams group by substr(core_path,1,instr(core_path,'/'))").replace(/\n/g, ' | '));
  out.push('heads: ' + sql(f, "select kind || ' ' || byte_count || ' ' || hex(substr(snapshot,1,12)) from workspace_streams where snapshot is not null and length(snapshot) > 100 limit 8").replace(/\n/g, ' | '));
  out.push('search paths: ' + sql(f, "select path || ' / ' || name from presentation_search limit 6").replace(/\n/g, ' | '));
  // shape of the search text, as numbers only (no words): lines, characters, and whether group names appear
  out.push('content shape: ' + sql(f, "select length(content) || ' chars, ' || (length(content)-length(replace(content,char(10),''))) || ' newlines, ' || (length(content)-length(replace(content,char(13),''))) || ' CRs, verse=' || (instr(lower(content),'verse')>0) || ' chorus=' || (instr(lower(content),'chorus')>0) || ' title-in-content=' || (instr(lower(content),lower(name))>0) from presentation_search where path like 'Prayer Room/%' limit 8").replace(/\n/g, ' | '));
  out.push('counts: ' + sql(f, "select count(*), sum(length(content)>0), sum(length(content)>200), max(length(content)) from presentation_search where path like 'Prayer Room/%'"));
  out.push('search libs: ' + sql(f, "select substr(path,1,instr(path,'/')) || ' ' || count(*) from presentation_search group by 1").replace(/\n/g, ' | '));
  sendLong('dbinfo', out.join('\n'));
  reply('inspected', 'Sent where songs live in the database (no lyrics).');
}
// Send every Prayer Room song's title, author and words to Song Spotter, from ProPresenter's own search index
// (a read-only copy of the workspace database). Song Spotter is waiting on the -lib channel when it asks for this.
function libSync() {
  var db = workspaceDbs().filter(function (d) { return /workspace-v1/.test(d); })[0];
  if (!db) return reply('error', 'No ProPresenter workspace database found.');
  reply('working', 'Reading the Prayer Room library (read-only)…');
  var f = dbCopy(db), out = DIR + '/library.json';
  sh('sqlite3 -readonly -json ' + q(f) + ' ' + q("select name as title, author, content from presentation_search where path like 'Prayer Room/%' order by name") + ' > ' + q(out));
  var n = sh('grep -o \'"title":\' ' + q(out) + ' | wc -l').trim();
  if (!(+n > 0)) return reply('error', 'Couldn’t read the Prayer Room songs from the database.');
  var res = sh('curl -s -m 120 --data-binary @' + q(out) + ' "https://ppng.io/' + CFG.topic + '-lib" | tail -1');
  sh('rm -rf ' + q(DIR + '/dbcopy') + ' ' + q(out));
  log('libsync: ' + n + ' songs; ' + res);
  reply(/success/i.test(res) ? 'imported' : 'error', /success/i.test(res) ? 'Sent ' + n + ' Prayer Room songs to Song Spotter.' : 'Song Spotter wasn’t there to receive the library. Try Sync again.');
}
var T0 = 0;
function lap(what) { var n = Date.now(); log('⏱ ' + what + ': ' + ((n - T0) / 1000).toFixed(1) + ' s'); T0 = n; }
function formatAndImport(p, title, req) {
  T0 = Date.now();
  if (!loadStencil()) return reply('error', 'Imported, but the formatter didn’t load. The raw song is in the VM Imports library; format it by hand.');
  var ex = exportCurrentAsBundle(p); lap('export');
  if (ex.error) return reply('error', 'Imported to the VM Imports library, but formatting failed: ' + ex.error);
  var res, b64;
  try {
    b64 = sh('base64 -i ' + q(ex.file)).replace(/\s+/g, '');
    res = ProStencil.formatBundle(ProStencil.b64ToBytes(b64), title);
  } catch (e) { return reply('error', 'Imported to the VM Imports library, but couldn’t read the song to format it (' + e.message + ').'); }
  // Make sure SongSelect gave us the song that was asked for before it goes anywhere near Prayer Room.
  var got = res.name || '', why = '';
  if (got && rowScore([got], { title: title, artist: [] }) < 0) why = 'SongSelect gave “' + got + '”, not “' + title + '”';
  if (!why && req && req.artist.length) {
    var meta = ' ' + normFull(res.meta) + ' ';
    var aHits = req.artist.filter(function (w) { return meta.indexOf(' ' + w + ' ') >= 0; }).length;
    log('artist check: ' + aHits + '/' + req.artist.length + ' hint words in the song info');
  }
  var ov = req ? lyricOverlap(req.heard, res.text) : null;
  if (ov !== null) log('lyric check: ' + Math.round(ov * 100) + '% of sung words are in “' + got + '”');
  if (!why && ov !== null && ov < 0.3) why = 'its lyrics don’t match what was sung (' + Math.round(ov * 100) + '% of words)';
  if (why) { sh('rm -f ' + q(ex.file)); return reply('error', 'Stopped: ' + why + '. Nothing was added to Prayer Room (the raw copy is only in VM Imports).'); }
  // Use SongSelect's own title (its capitalization and punctuation), not what was typed or found on the web.
  // ProPresenter adds "-1" to a duplicate name in VM Imports; that's not part of the title.
  var ssTitle = String(got || '').replace(/-\d+$/, '').trim();
  if (ssTitle && ssTitle !== title) {
    try { res = ProStencil.formatBundle(ProStencil.b64ToBytes(b64), ssTitle); title = ssTitle; } catch (e) { log('retitle failed ' + e); }
  }
  lap('read + format'); var outDir = DIR + '/out'; sh('mkdir -p ' + q(outDir));
  var safe = title.replace(/[\/:*?"<>|\\]/g, '').trim() || 'Song';
  var outFile = outDir + '/' + safe + '.pro';
  writeText(DIR + '/out.b64', ProStencil.bytesToB64(res.bytes));
  sh('base64 -D -i ' + q(DIR + '/out.b64') + ' -o ' + q(outFile));
  sh('rm -f ' + q(ex.file));                                       // the temporary export bundle
  // Import the finished sheet into Prayer Room + playlist
  Application('ProPresenter').activate(); delay(0.5);
  sh('open -a ProPresenter ' + q(outFile));
  var win = waitFor(function () {
    var w = importWindow(p); if (w) return w;                      // fast: the window is called "Import"
    w = null;
    try { p.windows().forEach(function (x) { if (!w && walkPruned(x, 6, 150).els.some(function (e) { return attr(e, 'role') === 'AXPopUpButton'; }) && /import/i.test(attr(x, 'name') + ' ' + attr(x, 'title'))) w = x; }); } catch (e) {}
    return w;
  }, 8);
  lap('open finished file');
  if (win) {
    // The finished sheet must land in the Prayer Room library. If that can't be confirmed, cancel rather than guess.
    var libSel = choosePopup(win, isLibraryMenu, 'Prayer Room', 'library');
    if (!libSel || libSel.value !== 'Prayer Room') {
      var cancel = null;
      walkPruned(win, 6, 150).els.forEach(function (e) { if (!cancel && attr(e, 'role') === 'AXButton' && /^cancel$/i.test(attr(e, 'name') || attr(e, 'title'))) cancel = e; });
      try { cancel ? cancel.click() : SE.keyCode(53); } catch (e) { SE.keyCode(53); }
      return reply('error', 'Formatted “' + title + '” but couldn’t confirm the Prayer Room library in the Import window (it showed ' + (libSel ? '“' + libSel.value + '”' : 'no library choice') + '), so nothing was imported. The file is at ~/SongSpotterHelper/out/' + safe + '.pro.');
    }
    var plSel = choosePopup(win, isPlaylistMenu, 'Prayer Room', 'playlist');
    log('final import: library=' + libSel.value + ' playlist=' + (plSel ? plSel.value : '?'));
    var btn = null;
    walkPruned(win, 6, 150).els.forEach(function (e) { if (!btn && attr(e, 'role') === 'AXButton' && /^(import|ok|continue)$/i.test(attr(e, 'name') || attr(e, 'title'))) btn = e; });
    try { btn ? btn.click() : SE.keyCode(36); } catch (e) { SE.keyCode(36); }
    delay(1);
    lap('import into Prayer Room');
    sendSongToSpotter(title, res);
    return reply('imported', '“' + title + '” is ready under From VM: ' + res.pages + ' slide' + (res.pages > 1 ? 's' : '') + ' in the Prayer Room layout.', { title: title });
  }
  reply('error', 'Formatted “' + title + '” but ProPresenter didn’t show an Import window. The finished file is at ~/SongSpotterHelper/out/' + safe + '.pro; drag it into Prayer Room.');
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
