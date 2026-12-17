// pro-stencil.js — builds ProPresenter song files (.pro) in the Prayer Room layout.
// Plain JavaScript, no dependencies: runs in Song Spotter (Chrome) and in the VM helper (macOS JavaScript).
//
// It uses a real Prayer Room "Template" presentation (exported from ProPresenter 22.1, placeholder text only)
// as a stencil: everything is kept byte-for-byte (theme, box positions, fonts, colours, slide size) except
//   - the Title / Left / Middle / Right text in each slide,
//   - one slide per page of the song (long songs get more slides),
//   - fresh IDs for the presentation, group, slides and boxes,
// and the size markers around anything that changed are recomputed.
(function (root) {
  'use strict';

  // ---------- protobuf wire format (schema-less) ----------
  function readVarint(b, p) { var r = 0, s = 0, x; do { x = b[p++]; r += (x & 0x7f) * Math.pow(2, s); s += 7; } while (x & 0x80); return [r, p]; }
  function writeVarint(n, out) { do { var x = n % 128; n = Math.floor(n / 128); out.push(n > 0 ? x | 0x80 : x); } while (n > 0); }
  var UUID_RE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
  function bytesToStr(b) { var s = ''; for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s; }   // ASCII/RTF only
  function strToBytes(s) { var b = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff; return b; }

  // Parse a byte range as a message; null if it isn't a clean one.
  function parseMsg(b, start, end) {
    var out = [], p = start;
    try {
      while (p < end) {
        var kr = readVarint(b, p), key = kr[0]; p = kr[1];
        var fn = Math.floor(key / 8), wt = key % 8, s = p;
        if (fn < 1 || fn > 5000) return null;
        if (wt === 0) { p = readVarint(b, p)[1]; out.push({ fn: fn, wt: 0, raw: b.slice(s, p) }); }
        else if (wt === 1) { p += 8; out.push({ fn: fn, wt: 1, raw: b.slice(s, p) }); }
        else if (wt === 5) { p += 4; out.push({ fn: fn, wt: 5, raw: b.slice(s, p) }); }
        else if (wt === 2) { var lr = readVarint(b, p), len = lr[0]; p = lr[1]; if (p + len > end) return null; out.push({ fn: fn, wt: 2, s: p, e: p + len }); p += len; }
        else return null;
      }
    } catch (e) { return null; }
    return p === end ? out : null;
  }
  function isTextBlob(b, s, e) {
    if (e - s === 36 && UUID_RE.test(bytesToStr(b.slice(s, e)))) return true;
    return e - s > 5 && b[s] === 0x7b && b[s + 1] === 0x5c && b[s + 2] === 0x72 && b[s + 3] === 0x74 && b[s + 4] === 0x66;   // "{\rtf"
  }
  function decode(b, start, end) {
    var fields = parseMsg(b, start, end);
    if (!fields) throw new Error('not a message');
    return fields.map(function (f) {
      if (f.wt !== 2) return f;
      if (f.e > f.s && !isTextBlob(b, f.s, f.e)) {
        var sub = parseMsg(b, f.s, f.e);
        if (sub) return { fn: f.fn, wt: 2, kids: decode(b, f.s, f.e) };
      }
      return { fn: f.fn, wt: 2, data: b.slice(f.s, f.e) };
    });
  }
  function encodeTo(nodes, out) {
    nodes.forEach(function (n) {
      writeVarint(n.fn * 8 + n.wt, out);
      if (n.wt !== 2) { for (var i = 0; i < n.raw.length; i++) out.push(n.raw[i]); return; }
      var body = n.kids ? encode(n.kids) : n.data;
      writeVarint(body.length, out);
      for (var j = 0; j < body.length; j++) out.push(body[j]);
    });
  }
  function encode(nodes) { var out = []; encodeTo(nodes, out); return new Uint8Array(out); }
  function clone(nodes) { return nodes.map(function (n) { var c = { fn: n.fn, wt: n.wt }; if (n.raw) c.raw = n.raw; if (n.data) c.data = n.data; if (n.kids) c.kids = clone(n.kids); return c; }); }
  function find(nodes, fn) { for (var i = 0; i < nodes.length; i++) if (nodes[i].fn === fn) return nodes[i]; return null; }
  function walk(nodes, fnVisit) { nodes.forEach(function (n) { fnVisit(n); if (n.kids) walk(n.kids, fnVisit); }); }

  // ---------- IDs ----------
  function newUuid() {
    var h = '0123456789ABCDEF', s = '';
    for (var i = 0; i < 32; i++) {
      var v = Math.floor(Math.random() * 16);
      if (i === 12) v = 4; if (i === 16) v = 8 + (v % 4);
      s += h[v]; if (i === 7 || i === 11 || i === 15 || i === 19) s += '-';
    }
    return s;
  }
  function remapUuids(nodes, map) {            // every UUID inside `nodes` gets a fresh one (consistently via `map`)
    walk(nodes, function (n) {
      if (!n.data || n.data.length !== 36) return;
      var u = bytesToStr(n.data); if (!UUID_RE.test(u)) return;
      if (!map[u]) map[u] = newUuid();
      n.data = strToBytes(map[u]);
    });
  }

  // ---------- RTF text ----------
  function rtfEscape(text) {
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var c = text.charAt(i), code = text.charCodeAt(i);
      if (c === '\\' || c === '{' || c === '}') out += '\\' + c;
      else if (c === '\n') out += '\\\n';                          // new line / paragraph in Cocoa RTF
      else if (code > 126) out += '\\uc0\\u' + (code > 32767 ? code - 65536 : code) + ' ';
      else out += c;
    }
    return out;
  }
  var PLACEHOLDER = /(Left|Middle|Right|Title)\}\s*$/;
  function slotOf(rtf) { var m = rtf.match(PLACEHOLDER); return m ? m[1] : null; }
  function setRtf(rtf, text) { return rtf.replace(PLACEHOLDER, function () { return rtfEscape(text) + '}'; }); }

  // ---------- the template ----------
  function b64ToBytes(b64) {
    var A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', out = [], buf = 0, bits = 0;
    for (var i = 0; i < b64.length; i++) { var v = A.indexOf(b64.charAt(i)); if (v < 0) continue; buf = buf * 64 + v; bits += 6; if (bits >= 8) { bits -= 8; out.push(Math.floor(buf / Math.pow(2, bits)) & 0xff); buf = buf % Math.pow(2, bits); } }
    return new Uint8Array(out);
  }

  // Top level of a presentation: 12 = group (1 = group info, 2 = slide IDs in order), 13 = slide (cue).
  // Inside a slide: 10 = action, 10.23.2.1.1 = text boxes, each box's text at 1.13.5 (RTF).
  function textBoxes(cue) {
    var a = find(cue.kids, 10), s = a && find(a.kids, 23), s2 = s && find(s.kids, 2), s3 = s2 && find(s2.kids, 1);
    if (!s3) throw new Error('template slide layout not found');
    return s3.kids.filter(function (n) { return n.fn === 1 && n.kids; }).map(function (el) {
      var inner = find(el.kids, 1), txt = inner && find(inner.kids, 13), rtfNode = txt && find(txt.kids, 5);
      return rtfNode ? { node: rtfNode, slot: slotOf(bytesToStr(rtfNode.data)) } : null;
    }).filter(Boolean);
  }

  // build({title, pages:[{left, middle, right}, ...]}) -> Uint8Array (.pro file contents)
  function build(templateBytes, song) {
    var tree = decode(templateBytes, 0, templateBytes.length);
    var cueIdx = -1;
    for (var i = 0; i < tree.length; i++) if (tree[i].fn === 13) { cueIdx = i; break; }
    if (cueIdx < 0) throw new Error('template has no slide');
    var templCue = tree[cueIdx], group = find(tree, 12);
    if (!group) throw new Error('template has no group');

    // presentation + group IDs (everything outside the slide)
    var topMap = {};
    tree.forEach(function (n, i) { if (i !== cueIdx && n.fn !== 12) remapUuids([n], topMap); });
    var gInfo = find(group.kids, 1); if (gInfo) remapUuids([gInfo], topMap);

    var pages = song.pages && song.pages.length ? song.pages : [{ left: '', middle: '', right: '' }];
    var cues = [], cueIds = [];
    pages.forEach(function (pg) {
      var c = clone([templCue])[0], map = {};
      remapUuids([c], map);
      var idNode = find(c.kids, 1), idMsg = idNode && idNode.kids ? find(idNode.kids, 1) : idNode;
      textBoxes(c).forEach(function (bx) {
        var text = { Left: pg.left, Middle: pg.middle, Right: pg.right, Title: String(song.title || '').toLocaleUpperCase('en-US') }[bx.slot];   // on-slide title is always ALL CAPS (house style); the song's name keeps SongSelect's casing
        if (text != null) bx.node.data = strToBytes(setRtf(bytesToStr(bx.node.data), text));
      });
      cues.push(c);
      cueIds.push(idNode);
    });

    // group lists the slide IDs in order (field 2), one per page
    var gKids = group.kids.filter(function (n) { return n.fn !== 2; });
    cueIds.forEach(function (idNode) { gKids.push({ fn: 2, wt: 2, kids: clone([idNode])[0].kids || undefined, data: idNode.kids ? undefined : idNode.data }); });
    group.kids = gKids;

    var outTree = tree.slice(0, cueIdx).concat(cues, tree.slice(cueIdx + 1));
    return encode(outTree);
  }

  // Prayer Room 'Template' (ProPresenter 22.1 export; placeholder text only)
  var TEMPLATE_B64 = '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gD8VAACAPx0AAIA/JQAAgD8iADIUCAIpAAAAAAAA8D9hAAAAAAAAVUBKAGoGCgIQBRABaiYKAhAFYiAKDEFyaWFsLUJvbGRNVBEAAAAAAABQQEABSgVBcmlhbCIrEQAAAAAAsHNAGQAAAAAAABRAIQAAAAAAABRAKgUlAACAPzEAAAAAAADoPyrFAntccnRmMVxhbnNpXGFuc2ljcGcxMjUyXGNvY29hcnRmMjkwOApcY29jb2F0ZXh0c2NhbGluZzBcY29jb2FwbGF0Zm9ybTB7XGZvbnR0YmxcZjBcZnN3aXNzXGZjaGFyc2V0MCBBcmlhbC1Cb2xkTVQ7fQp7XGNvbG9ydGJsO1xyZWQyNTVcZ3JlZW4yNTVcYmx1ZTI1NTtccmVkMjU1XGdyZWVuMjU1XGJsdWUyNTU7fQp7XCpcZXhwYW5kZWRjb2xvcnRibDs7XGNzc3JnYlxjMTAwMDAwXGMxMDAwMDBcYzEwMDAwMDt9ClxkZWZ0YWIxNjgwClxwYXJkXHBhcmRlZnRhYjE2ODBccGFyZGlybmF0dXJhbFxxY1xwYXJ0aWdodGVuZmFjdG9yMAoKXGYwXGJcZnMxMjggXGNmMiBUaXRsZX0wAUIAWgcgIOKAoiAgYhYaFA0/NX4/FVyPQj8dbxIDPSUAAIA/cgAgA0oUEQAAAAAAAOA/GAEhchzHcRzHsT8yEgkAAAAAAACeQBEAAAAAAOCQQDomCiRCRjlEQzMzRi1FRTZCLTRFODktQjJFNy1GQzE3MjgxMjVBN0JgAXIAigEJKQAAAAAAwHJA';
  function buildPrayerRoom(song) { return build(b64ToBytes(TEMPLATE_B64), song); }

  // ---------- reading songs (used by the VM helper after a SongSelect import) ----------
  // .probundle = zip. ProPresenter writes entries uncompressed, with ZIP64 sizes; read the .pro entry directly.
  function readBundle(b) {
    for (var i = 0; i + 30 < b.length; i++) {
      if (b[i] !== 0x50 || b[i + 1] !== 0x4b || b[i + 2] !== 0x03 || b[i + 3] !== 0x04) continue;
      var u16 = function (p) { return b[p] | (b[p + 1] << 8); }, u32 = function (p) { return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216; };
      var method = u16(i + 8), size = u32(i + 18), nlen = u16(i + 26), xlen = u16(i + 28);
      var name = bytesToStr(b.slice(i + 30, i + 30 + nlen)), x = i + 30 + nlen, start = x + xlen;
      if (size === 0xFFFFFFFF) {                                   // ZIP64: sizes in the extra field (id 0x0001)
        for (var q = x; q + 4 <= x + xlen;) { var id = u16(q), l = u16(q + 2); if (id === 1) { size = u32(q + 4 + 8) + u32(q + 4 + 12) * 4294967296; break; } q += 4 + l; }
      }
      if (/\.pro$/i.test(name) && method === 0) return { name: name.replace(/^.*\//, '').replace(/\.pro$/i, ''), pro: b.slice(start, start + size) };
    }
    throw new Error('no song file found in the bundle');
  }
  // RTF -> plain text (enough for ProPresenter slide text)
  function rtfToText(r) {
    var out = '', i = 0, depth = 0, skipDepth = -1;
    while (i < r.length) {
      var c = r.charAt(i);
      if (c === '{') { depth++; if (skipDepth < 0 && /^\{\\(\*|fonttbl|colortbl|expandedcolortbl|stylesheet|info)/.test(r.slice(i, i + 20))) skipDepth = depth; i++; continue; }
      if (c === '}') { if (depth === skipDepth) skipDepth = -1; depth--; i++; continue; }
      if (skipDepth >= 0) { i++; continue; }
      if (c === '\\') {
        var n = r.charAt(i + 1);
        if (n === '\\' || n === '{' || n === '}') { out += n; i += 2; continue; }
        if (n === '\n' || n === '\r') { out += '\n'; i += 2; continue; }
        if (n === "'") { out += String.fromCharCode(parseInt(r.substr(i + 2, 2), 16)); i += 4; continue; }
        var m = r.slice(i).match(/^\\([a-zA-Z]+)(-?\d+)? ?/);
        if (m) {
          if (m[1] === 'u') { var cp = parseInt(m[2], 10); if (cp < 0) cp += 65536; out += String.fromCharCode(cp); }
          else if (m[1] === 'par' || m[1] === 'line') out += '\n';
          else if (m[1] === 'tab') out += '\t';
          i += m[0].length; continue;
        }
        i += 2; continue;
      }
      if (c === '\n' || c === '\r') { i++; continue; }
      out += c; i++;
    }
    return out.split(String.fromCharCode(0x2028)).join('\n').split(String.fromCharCode(0x2029)).join('\n').replace(/[ \t]+\n/g, '\n').trim();
  }
  function groupLabel(name) {
    var m = String(name || '').trim().match(/^([A-Za-z][A-Za-z \-]*?)\s*(\d*)$/); if (!m) return String(name || '').toLowerCase();
    var w = m[1].toLowerCase().replace(/\s+/g, ' '), d = m[2];
    var map = { 'verse': 'v', 'chorus': 'c', 'refrain': 'c', 'pre-chorus': 'pc', 'pre chorus': 'pc', 'prechorus': 'pc', 'bridge': 'b', 'tag': 'tag', 'intro': 'i', 'outro': 'o', 'ending': 'e', 'interlude': 'inst', 'instrumental': 'inst', 'vamp': 'vamp', 'turnaround': 'inst' };
    var code = map[w]; if (!code) return w;
    if (code === 'v') return 'v' + (d || '1');
    return code + (d && d !== '1' ? d : '');
  }
  // Song sections in group order: [{label, lines:[...]}]
  function readSections(proBytes) {
    var tree = decode(proBytes, 0, proBytes.length), cuesById = {}, sections = [];
    tree.filter(function (n) { return n.fn === 13 && n.kids; }).forEach(function (cue) {
      var idn = find(cue.kids, 1), id = idn && (idn.kids ? bytesToStr(find(idn.kids, 1).data) : bytesToStr(idn.data));
      var texts = [];
      try {
        var a = find(cue.kids, 10), s = a && find(a.kids, 23), s2 = s && find(s.kids, 2), s3 = s2 && find(s2.kids, 1);
        (s3 ? s3.kids : []).filter(function (n) { return n.fn === 1 && n.kids; }).forEach(function (el) {
          var inner = find(el.kids, 1); if (!inner) return;
          var nm = find(inner.kids, 2), nameS = nm && nm.data ? bytesToStr(nm.data) : '';
          var tx = find(inner.kids, 13), rn = tx && find(tx.kids, 5);
          if (!rn || /^title$/i.test(nameS)) return;
          var t = rtfToText(utf8(rn.data)); if (t && !/^(left|middle|right)$/i.test(t)) texts.push(t);
        });
      } catch (e) {}
      cuesById[id] = texts.join('\n');
    });
    tree.filter(function (n) { return n.fn === 12 && n.kids; }).forEach(function (g) {
      var info = find(g.kids, 1), nameNode = info && info.kids ? find(info.kids, 2) : null;
      var name = nameNode && nameNode.data ? utf8(nameNode.data) : '';
      var lines = [];
      g.kids.filter(function (n) { return n.fn === 2; }).forEach(function (r) {
        var id = r.kids ? bytesToStr(find(r.kids, 1).data) : bytesToStr(r.data);
        var t = cuesById[id]; if (t) lines = lines.concat(t.split('\n'));
      });
      lines = lines.map(function (l) { return l.trim(); }).filter(Boolean);
      if (lines.length) sections.push({ label: groupLabel(name), name: name, lines: lines });
    });
    // A second group with the same plain label (e.g. two groups both called "Bridge") has different
    // words, so number it: b, b2, b3. Labels that already carry a number are left as they are.
    numberRepeats(sections);
    return sections;
  }
  function numberRepeats(sections) {      // a repeated label gets the next free number: b, b → b, b2; v1, v1 → v1, v2
    var taken = {};
    sections.forEach(function (sec) {
      var l = sec.label; if (!l) return;
      if (taken[l]) { var base = l.replace(/\d+$/, ''), n = 2; while (taken[base + n]) n++; l = base + n; }
      sec.label = l; taken[l] = true;
    });
    return sections;
  }
  function utf8(b) { try { return decodeURIComponent(escape(bytesToStr(b))); } catch (e) { return bytesToStr(b); } }

  // Column layout without a screen (VM): estimate wrapping for Apple Symbols 43 pt in a 597.8 px box.
  // Same rules as Song Spotter: chorus starts the middle column, bridge the right; otherwise song order;
  // never shrink the type; extra slides when needed.
  var CHARS_PER_LINE = 40, LINES_PER_COL = 20;   // measured from the Prayer Room sheets: ~41 characters per line, ~20 lines per column at 43 pt
  function secHeight(sec) { var h = 1; sec.lines.forEach(function (l) { h += Math.max(1, Math.ceil(l.length / CHARS_PER_LINE)); }); return h; }
  function colHeight(col) { return col.reduce(function (a, s, i) { return a + secHeight(s) + (i ? 1 : 0); }, 0); }
  function colText(col) { return col.map(function (s) { return (s.label ? '(' + s.label + ')\n' : '') + s.lines.join('\n'); }).join('\n\n'); }
  function layoutPages(sections) {
    if (!sections.length) return [{ left: '', middle: '', right: '' }];
    var c = -1, b = -1;
    sections.forEach(function (s, i) { if (c < 0 && /^c\d*$/.test(s.label)) c = i; });
    sections.forEach(function (s, i) { if (b < 0 && i > c && /^b\d*$/.test(s.label)) b = i; });
    if (c > 0 && b > c) {                                          // house rule on one slide, if it fits
      var cols = [sections.slice(0, c), sections.slice(c, b), sections.slice(b)];
      if (cols.every(function (col) { return colHeight(col) <= LINES_PER_COL; })) return [{ left: colText(cols[0]), middle: colText(cols[1]), right: colText(cols[2]) }];
    }
    var all = [], cur = [];                                         // otherwise pack in song order
    sections.forEach(function (s) {
      if (cur.length && colHeight(cur.concat([s])) > LINES_PER_COL) { all.push(cur); cur = []; }
      cur.push(s);
    });
    if (cur.length) all.push(cur);
    var pages = [];
    for (var i = 0; i < all.length; i += 3) pages.push({ left: colText(all[i] || []), middle: colText(all[i + 1] || []), right: colText(all[i + 2] || []) });
    return pages;
  }
  // Bundle bytes from ProPresenter -> finished Prayer Room .pro bytes
  function formatBundle(bundleBytes, title) {
    var r = readBundle(bundleBytes), secs = readSections(r.pro);
    if (!secs.length) throw new Error('no lyrics found in the exported song');
    return { bytes: copyCcli(r.pro, buildPrayerRoom({ title: title || r.name, pages: layoutPages(secs) })), sections: secs.length, pages: layoutPages(secs).length, name: r.name,
      text: secs.map(function (x) { return x.lines.join(' '); }).join(' '),      // lyrics, for checking it's the song that was sung
      secs: secs, ccli: ccliStrings(r.pro),
      meta: bytesToStr(r.pro).replace(/[^\x20-\x7e]+/g, ' ') };                  // printable strings (title, CCLI author…), for the artist check
  }
  // Carry SongSelect's song info (field 14: title, authors, copyright, CCLI number) over to the finished sheet,
  // so ProPresenter's copyright line and CCLI reporting see the same song SongSelect imported.
  function ccliStrings(pro) {      // readable strings in the song info (authors, copyright, CCLI number…)
    try {
      var info = decode(pro, 0, pro.length).filter(function (n) { return n.fn === 14; })[0], out = [];
      (info && info.kids ? info.kids : []).forEach(function (k) {
        if (k.data && k.data.length && k.data.length < 300) { var t = utf8(k.data).trim(); if (t && /^[\x20-\x7e\u00a0-\uffff]+$/.test(t)) out.push(t); }
        else if (!k.data && k.raw) { var v = 0, m = 1; for (var i = 0; i < k.raw.length; i++) { v += (k.raw[i] & 127) * m; m *= 128; } if (v > 1000) out.push('CCLI ' + v); }
      });
      return out;
    } catch (e) { return []; }
  }
  function copyCcli(rawPro, built) {
    try {
      var src = decode(rawPro, 0, rawPro.length), info = src.filter(function (n) { return n.fn === 14; })[0];
      if (!info || !(info.kids || (info.data && info.data.length))) return built;
      var out = decode(built, 0, built.length), done = false;
      out = out.map(function (n) { if (n.fn === 14 && !done) { done = true; return info; } return n; });
      if (!done) out.push(info);
      return encode(out);
    } catch (e) { return built; }
  }
  function bytesToB64(b) {
    var A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', s = '';
    for (var i = 0; i < b.length; i += 3) {
      var n = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0);
      s += A[(n >> 18) & 63] + A[(n >> 12) & 63] + (i + 1 < b.length ? A[(n >> 6) & 63] : '=') + (i + 2 < b.length ? A[n & 63] : '=');
    }
    return s;
  }

  var api = { formatBundle: formatBundle, readBundle: readBundle, readSections: readSections, layoutPages: layoutPages, rtfToText: rtfToText, groupLabel: groupLabel, numberRepeats: numberRepeats, bytesToB64: bytesToB64,
    buildPrayerRoom: buildPrayerRoom, build: build, decode: decode, encode: encode, b64ToBytes: b64ToBytes, rtfEscape: rtfEscape };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ProStencil = api;
})(typeof window !== 'undefined' ? window : this);
