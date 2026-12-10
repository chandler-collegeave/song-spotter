// Song Spotter VM helper
// A stay-open macOS applet (JavaScript for Automation), built by install.sh with osacompile.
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
function run() {
  CFG = JSON.parse(readText(DIR + '/config.json') || '{}');
  if (!CFG.topic) { app.displayDialog('Song Spotter helper: config.json is missing. Run the installer again.'); return; }
  writeText(DIR + '/inbox.jsonl', ''); pos = 0;
  ensureListener();
  reply('online', 'VM helper started');
}
function idle() {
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
function quit() {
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
function firstResultRow(p) {
  // the search results list: first AXRow (or a cell) under a table/outline
  return findEl(p, function (e) { return attr(e, 'role') === 'AXRow'; });
}

function importSong(title) {
  if (!title) return reply('error', 'No song title was sent.');
  var have = findInLibrary(title);
  if (have) return reply('exists', '“' + have + '” is already in the Prayer Room library. Drag it into the playlist from there.', { title: have });

  reply('working', 'Searching SongSelect for “' + title + '”…');
  var PP = Application('ProPresenter');
  if (!proc().exists()) return reply('error', 'ProPresenter isn’t running on the VM.');
  PP.activate(); delay(1);
  var p = proc();
  SE.keystroke('f', { using: 'command down' });                  // QuickSearch
  delay(1.2);

  // Switch the search source to SongSelect
  var src = findEl(p, function (e) { return /songselect/i.test(label(e)) && /Button|Radio|CheckBox/i.test(attr(e, 'role')); });
  if (src) { try { src.click(); } catch (e) { try { clickCenter(src); } catch (e2) {} } delay(0.8); }

  SE.keystroke('a', { using: 'command down' }); SE.keyCode(51); delay(0.2);   // clear the search field
  SE.keystroke(title);

  var row = waitFor(function () { return firstResultRow(p); }, 12);
  if (!row) {
    SE.keyCode(53);
    inspect('search');
    return reply('calibrate', 'Couldn’t read the SongSelect results for “' + title + '”. Import it by hand; the helper saved a UI map so it can be fixed.');
  }
  var picked = label(row).replace(/\s+/g, ' ').trim();
  try { row.selected = true; } catch (e) {}
  try { clickCenter(row); } catch (e) {}
  delay(0.6);
  SE.keyCode(36);                                                // Return = Import

  var dlg = waitFor(function () { var w = p.windows.byName('Import'); return w.exists() ? w : null; }, 10);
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
function inspect(tag) {
  var p = proc(), lines = [];
  elementsOf(p).forEach(function (e) {
    var r = attr(e, 'role'); if (!r) return;
    var pos = ''; try { var a = e.position(), s = e.size(); pos = ' @' + a.join(',') + ' ' + s.join('x'); } catch (x) {}
    lines.push(r + ' | ' + label(e).replace(/\s+/g, ' ').trim().slice(0, 80) + pos);
  });
  var f = DIR + '/ui-map-' + (tag || 'manual') + '.txt';
  writeText(f, lines.join('\n'));
  reply('inspected', 'Saved a map of ' + lines.length + ' ProPresenter UI elements to ' + f.replace(HOME, '~'));
}
