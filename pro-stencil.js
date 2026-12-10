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
        var text = { Left: pg.left, Middle: pg.middle, Right: pg.right, Title: song.title }[bx.slot];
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

  var api = { buildPrayerRoom: buildPrayerRoom, build: build, decode: decode, encode: encode, b64ToBytes: b64ToBytes, rtfEscape: rtfEscape };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ProStencil = api;
})(typeof window !== 'undefined' ? window : this);
