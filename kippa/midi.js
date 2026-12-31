/* kippa/midi.js — read and write standard MIDI files. Times are in beats (quarter notes). */
(function (K) {
  'use strict';

  // ---------- reading ----------
  function parse(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input);
    let p = 0;
    const need = n => { if (p + n > b.length) throw new Error('The file ends too early'); };
    const u8 = () => { need(1); return b[p++]; };
    const u16 = () => { need(2); const v = (b[p] << 8) | b[p + 1]; p += 2; return v; };
    const u32 = () => { need(4); const v = ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3]; p += 4; return v; };
    const tag = () => { need(4); const s = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]); p += 4; return s; };
    const vlq = () => { let v = 0, n = 0, c; do { c = u8(); v = (v << 7) | (c & 127); } while ((c & 128) && ++n < 4); return v >>> 0; };
    const text = (from, len) => { let s = ''; for (let i = 0; i < len; i++) s += String.fromCharCode(b[from + i]); try { return decodeURIComponent(escape(s)); } catch (e) { return s; } };

    // RIFF-wrapped files (.rmi) keep the real file in a data chunk; find MThd wherever it is
    let start = -1;
    for (let i = 0; i + 4 <= Math.min(b.length, 4096); i++) if (b[i] === 0x4d && b[i + 1] === 0x54 && b[i + 2] === 0x68 && b[i + 3] === 0x64) { start = i; break; }
    if (start < 0) throw new Error('That isn\u2019t a MIDI file');
    p = start + 4;
    const hlen = u32(), hend = p + hlen;
    const format = u16(), ntrks = u16(), div = u16();
    p = hend;
    let ppq = div, smpte = false;
    if (div & 0x8000) {               // SMPTE timing: ticks per second, read as if at 120 BPM
      const fps = 256 - (div >> 8), tpf = div & 255;
      ppq = (fps === 29 ? 29.97 : fps) * tpf / 2; smpte = true;
    }
    if (!ppq) throw new Error('This MIDI file has no timing');

    const out = { format, ppq, smpte, tracks: [], notes: [], tempos: [], timesig: null, keysig: null, end: 0 };
    for (let ti = 0; ti < ntrks && p + 8 <= b.length; ti++) {
      const id = tag(), len = u32();
      const tend = Math.min(b.length, p + len);
      if (id !== 'MTrk') { p = tend; ti--; continue; }
      const tr = { index: out.tracks.length, name: '', notes: 0, channels: new Set(), program: null };
      const open = new Map();
      let tick = 0, run = 0;
      const close = (key, t) => {
        const q = open.get(key); if (!q || !q.length) return;
        const o = q.shift();
        out.notes.push({ t: o.t / ppq, d: Math.max(1, t - o.t) / ppq, n: key & 127, v: o.v, ch: key >> 7, tr: tr.index });
        tr.notes++;
      };
      try {
        while (p < tend) {
          tick += vlq();
          let st = b[p];
          if (st & 0x80) { p++; } else { st = run; if (!st) { p++; continue; } }
          if (st === 0xFF) {
            const type = u8(), l = vlq(), at = p;
            if (type === 0x03 && !tr.name) tr.name = text(at, l).trim();
            else if (type === 0x51 && l >= 3) { const us = (b[at] << 16) | (b[at + 1] << 8) | b[at + 2]; if (us) out.tempos.push({ t: tick / ppq, us, bpm: 60e6 / us }); }
            else if (type === 0x58 && l >= 2 && !out.timesig) out.timesig = { num: b[at], den: Math.pow(2, b[at + 1]), t: tick / ppq };
            else if (type === 0x59 && l >= 2 && !out.keysig) out.keysig = { sf: (b[at] << 24) >> 24, minor: !!b[at + 1] };
            else if (type === 0x2F) { p = at + l; break; }
            p = at + l;
          } else if (st === 0xF0 || st === 0xF7) {
            p += vlq();
          } else {
            run = st;
            const kind = st & 0xF0, ch = st & 15;
            const d1 = u8(), d2 = (kind === 0xC0 || kind === 0xD0) ? 0 : u8();
            if (kind === 0x90 && d2 > 0) {
              const key = (ch << 7) | (d1 & 127);
              if (!open.has(key)) open.set(key, []);
              open.get(key).push({ t: tick, v: d2 });
              tr.channels.add(ch);
            } else if (kind === 0x80 || kind === 0x90) {
              close((ch << 7) | (d1 & 127), tick);
            } else if (kind === 0xC0 && tr.program == null) tr.program = d1;
          }
        }
      } catch (e) { /* a broken track: keep what was read */ }
      for (const [key, q] of open) while (q.length) close(key, Math.max(tick, q[0].t + ppq / 4));
      out.end = Math.max(out.end, tick / ppq);
      out.tracks.push(tr);
      p = tend;
    }
    out.notes.sort((x, y) => x.t - y.t || x.n - y.n);
    out.tempos.sort((x, y) => x.t - y.t);
    for (const n of out.notes) out.end = Math.max(out.end, n.t + n.d);
    out.tracks.forEach(t => { t.channels = [...t.channels].sort((a, c) => a - c); t.drums = t.channels.length > 0 && t.channels.every(c => c === 9); });
    return out;
  }

  // ---------- writing ----------
  // song: { ppq, tempos:[{t,bpm}], timesig:{num,den}, tracks:[{ name, ch, program, notes:[{t,d,n,v}] }] }
  function write(song) {
    const ppq = song.ppq || 480;
    const chunks = [];
    const vlq = (arr, v) => {
      v = Math.max(0, Math.round(v)) >>> 0;
      const tmp = [v & 127];
      while ((v >>>= 7)) tmp.unshift((v & 127) | 128);
      arr.push(...tmp);
    };
    const ascii = s => Array.from(String(s || '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '')).map(c => c.charCodeAt(0)).slice(0, 120);
    const track = evs => {                 // evs: [tick, order, bytes]
      evs.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      const data = []; let last = 0;
      for (const [t, , bytes] of evs) { vlq(data, t - last); last = t; data.push(...bytes); }
      vlq(data, 0); data.push(0xFF, 0x2F, 0);
      const hdr = [0x4d, 0x54, 0x72, 0x6b, (data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255];
      chunks.push(hdr, data);
    };
    const tick = beats => Math.max(0, Math.round(beats * ppq));

    // tempo track
    const t0 = [];
    const name0 = ascii(song.name || 'kippa');
    t0.push([0, 0, [0xFF, 0x03, name0.length, ...name0]]);
    const ts = song.timesig || { num: 4, den: 4 };
    t0.push([0, 1, [0xFF, 0x58, 4, ts.num & 255, Math.round(Math.log2(ts.den || 4)), 24, 8]]);
    const tempos = (song.tempos && song.tempos.length ? song.tempos : [{ t: 0, bpm: 120 }]);
    if (tempos[0].t > 0) tempos.unshift({ t: 0, bpm: tempos[0].bpm });
    for (const tp of tempos) {
      const us = Math.round(60e6 / Math.max(10, Math.min(400, tp.bpm)));
      t0.push([tick(tp.t), 2, [0xFF, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255]]);
    }
    track(t0);

    for (const tr of song.tracks) {
      const ch = (tr.ch == null ? 0 : tr.ch) & 15;
      const evs = [];
      const nm = ascii(tr.name || 'part');
      evs.push([0, 0, [0xFF, 0x03, nm.length, ...nm]]);
      if (tr.program != null) evs.push([0, 1, [0xC0 | ch, tr.program & 127]]);
      // a note that starts again while still sounding ends the earlier one
      const notes = tr.notes.map(n => ({ s: tick(n.t), e: tick(n.t + n.d), n: Math.max(0, Math.min(127, Math.round(n.n))), v: Math.max(1, Math.min(127, Math.round(n.v))) }))
        .sort((x, y) => x.s - y.s || x.n - y.n);
      const sounding = new Map();
      const keep = [];
      for (const n of notes) {
        const prev = sounding.get(n.n);
        if (prev && prev.e > n.s) { prev.e = n.s; if (prev.e <= prev.s) prev.dead = true; }
        if (n.e <= n.s) n.e = n.s + 1;
        sounding.set(n.n, n); keep.push(n);
      }
      for (const n of keep) {
        if (n.dead) continue;
        evs.push([n.s, 3, [0x90 | ch, n.n, n.v]]);
        evs.push([n.e, 2, [0x80 | ch, n.n, 0]]);
      }
      track(evs);
    }
    const hdr = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, (chunks.length / 2 + 0) >> 8 & 255, (chunks.length / 2) & 255, (ppq >> 8) & 255, ppq & 255];
    let size = hdr.length; for (const c of chunks) size += c.length;
    const outb = new Uint8Array(size); let o = 0;
    outb.set(hdr, o); o += hdr.length;
    for (const c of chunks) { outb.set(c, o); o += c.length; }
    return outb;
  }

  K.midi = { parse, write };
})(typeof window !== 'undefined' ? (window.K = window.K || {}) : (globalThis.K = globalThis.K || {}));
