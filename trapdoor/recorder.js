/* trapdoor recorder — records everything the page sends or plays, and saves takes as MIDI files for Soundtrap. */
(() => {
  'use strict';
  const T = window.trapdoor;
  if (!T || !T.tap) return;
  const $ = id => document.getElementById(id);
  const PPQ = 480;
  const now = () => performance.now();

  // ---------- capture ----------
  // A take keeps raw events [time, seq, bytes, src] in performance.now() time. Scheduled-ahead notes arrive
  // early with future times, so ordering, pairing and the grid are all worked out when the file is built.
  let take = null, seq = 0;

  function split(bytes) {                  // a send can hold several messages; keep channel messages only
    const out = [];
    for (let i = 0; i < bytes.length;) {
      const st = bytes[i];
      if (st < 0x80) { i++; continue; }
      if (st >= 0xF0) { if (st === 0xF0) { while (i < bytes.length && bytes[i] !== 0xF7) i++; } i++; continue; }
      const len = (st & 0xE0) === 0xC0 ? 2 : 3;          // program change and channel pressure have one data byte
      if (i + len <= bytes.length) out.push(Array.from(bytes.slice(i, i + len), b => b & 255));
      i += len;
    }
    return out;
  }
  function gridAt(t) {                     // the clock's bar lines at the moment: a bar line and the bar length
    return { from: t, to: Infinity, ref: T.timeAt(Math.floor(T.beatAt(t) / 4) * 4), bar: 240000 / T.state.bpm };
  }
  function endRun(t) { const r = take.runs[take.runs.length - 1]; if (r && r.to === Infinity) r.to = t; }

  T.tap((kind, a, b, c) => {
    if (!take) return;
    const t = now();
    switch (kind) {
      case 'msg': {
        const at = (b > t - 1000 && b < t + 60000) ? b : t;
        for (const m of split(a)) take.events.push([at, seq++, m, c || '']);
        break;
      }
      case 'off':                           // Stop, Panic or an output change: everything cut, scheduled notes cancelled
        take.events = take.events.filter(e => e[0] <= t);
        take.events.push([t, seq++, null, '']);
        break;
      case 'start': take.runs.push(gridAt(t)); break;
      case 'stop': endRun(t); break;
      case 'bpm':
        take.tempos.push([t, +a]);
        if (T.state.playing) { endRun(t); take.runs.push(gridAt(t)); }
        break;
    }
  });

  // ---------- building the file ----------
  const isOn = m => m && (m[0] & 0xF0) === 0x90 && m[2] > 0;
  const isOff = m => m && ((m[0] & 0xF0) === 0x80 || ((m[0] & 0xF0) === 0x90 && m[2] === 0));
  const ascii = s => String(s).replace(/\s*→\s*/g, ' to ').normalize('NFKD').replace(/[^\x20-\x7E]/g, '').trim() || 'trapdoor';

  // Returns { bytes, ms, notes, parts } or null if nothing was played. `end` is when recording stopped.
  function build(tk, end) {
    // after the end, keep only note-offs already scheduled for notes that started in time
    const evs = tk.events.filter(e => e[0] <= end || isOff(e[2])).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const ons = evs.filter(e => isOn(e[2]));
    if (!ons.length) return null;

    // Time zero: the bar line before the first note if the clock was running, so clocked parts sit on
    // Soundtrap's grid; otherwise the first note itself.
    const first = ons[0][0];
    const inRun = t => tk.runs.find(r => t >= r.from - 1 && t <= r.to);
    let run = inRun(first);
    if (!run) for (const e of ons) if ((run = inRun(e[0]))) break;
    const zero = run ? run.ref + Math.floor((first - run.ref) / run.bar + 1e-6) * run.bar : first;

    // tempo map: the BPM in force at zero, then each change
    let bpm0 = tk.tempos[0][1];                               // the BPM at Rec holds back to zero, even if zero is earlier
    for (const [t, v] of tk.tempos.slice(1)) if (t <= zero) bpm0 = v;
    const changes = tk.tempos.slice(1).filter(([t]) => t > zero);
    const tickAt = t => {
      if (t <= zero) return 0;
      let tick = 0, prev = zero, bpm = bpm0;
      for (const [ct, v] of changes) { if (ct >= t) break; tick += (ct - prev) * bpm * PPQ / 60000; prev = ct; bpm = v; }
      return Math.round(tick + (t - prev) * bpm * PPQ / 60000);
    };

    // one track per card (and per channel, when a card uses several)
    const tracks = new Map();
    const trackFor = (src, ch) => {
      const k = src + '|' + ch;
      let tr = tracks.get(k);
      if (!tr) tracks.set(k, tr = { src, ch, out: [], sounding: new Map(), notes: 0 });
      return tr;
    };
    const close = (tr, n, tick) => {
      const on = tr.sounding.get(n);
      tr.out.push([Math.max(tick, on + 1), 0, [0x80 | tr.ch, n, 0]]);
      tr.sounding.delete(n);
    };
    const closeAll = tick => { for (const tr of tracks.values()) for (const n of [...tr.sounding.keys()]) close(tr, n, tick); };

    let last = first;
    for (const [t, , m, src] of evs) {
      const tick = tickAt(t);
      last = Math.max(last, t);
      if (!m) { closeAll(tick); continue; }
      const tr = trackFor(src, m[0] & 15), n = m[1];
      if (isOn(m)) {
        if (tr.sounding.has(n)) { if (tr.sounding.get(n) >= tick) continue; close(tr, n, tick); }   // re-strike ends the old note
        tr.out.push([tick, 2, m]); tr.sounding.set(n, tick); tr.notes++;
      } else if (isOff(m)) {
        if (tr.sounding.has(n)) close(tr, n, tick);                                                // stray offs are dropped
      } else tr.out.push([tick, 1, m]);                                                            // bends, controllers, programs
    }
    const stop = Math.max(end, last);
    closeAll(tickAt(stop));

    // ---- Standard MIDI File, type 1 ----
    const used = [...tracks.values()].filter(tr => tr.notes || tr.out.length);
    const chans = {};
    for (const tr of used) (chans[tr.src] = chans[tr.src] || new Set()).add(tr.ch);
    const vlq = (n, o) => { const s = [n & 127]; while ((n = Math.floor(n / 128)) > 0) s.unshift((n & 127) | 128); o.push(...s); };
    const text = (type, str, o) => { const b = new TextEncoder().encode(str); o.push(0, 0xFF, type); vlq(b.length, o); o.push(...b); };
    const tempo = (bpm, o) => { const us = Math.round(60e6 / bpm); o.push(0xFF, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255); };
    const chunk = (id, data) => {
      const n = data.length;
      return [...id].map(ch => ch.charCodeAt(0)).concat([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255], data);
    };

    const head = [];
    text(3, ascii(tk.title), head);
    head.push(0, 0xFF, 0x58, 4, 4, 2, 24, 8);                 // 4/4
    head.push(0); tempo(bpm0, head);
    let prev = 0;
    for (const [t, v] of changes) {
      if (t > stop) break;
      const tick = tickAt(t); vlq(tick - prev, head); tempo(v, head); prev = tick;
    }
    vlq(0, head); head.push(0xFF, 0x2F, 0);
    const chunks = [chunk('MTrk', head)];

    const parts = [];
    for (const tr of used) {
      const name = ascii(tr.src || 'page') + (chans[tr.src].size > 1 ? ' ch' + (tr.ch + 1) : '');
      parts.push(name);
      const d = [];
      text(3, name, d);
      tr.out.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      let at = 0;
      for (const [tick, , m] of tr.out) { vlq(tick - at, d); d.push(...m); at = tick; }
      vlq(0, d); d.push(0xFF, 0x2F, 0);
      chunks.push(chunk('MTrk', d));
    }
    const n = chunks.length;
    const file = chunk('MThd', [0, 1, n >> 8, n & 255, PPQ >> 8, PPQ & 255]).concat(...chunks);
    return { bytes: new Uint8Array(file), bpm: bpm0, ms: Math.max(0, stop - zero), notes: used.reduce((s, tr) => s + tr.notes, 0), parts };
  }

  // ---------- keeping takes (IndexedDB, so a phone reload doesn't lose them) ----------
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('trapdoor', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('takes', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = (mode, fn) => db().then(d => new Promise((res, rej) => {
    const t = d.transaction('takes', mode), r = fn(t.objectStore('takes'));
    t.oncomplete = () => res(r && r.result); t.onerror = t.onabort = () => rej(t.error);
  }));
  const keep = rec => tx('readwrite', s => s.put(rec)).catch(e => console.warn('trapdoor: could not keep take', e));
  const forget = id => tx('readwrite', s => s.delete(id)).catch(() => {});

  let takes = [];                          // finished takes, newest first
  const pad = n => String(n).padStart(2, '0');
  function fileName(d) {
    return 'trapdoor-' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.mid';
  }
  function record(tk, built, partial) {
    return { id: tk.id, created: tk.created, file: fileName(new Date(tk.created)), ms: built.ms, notes: built.notes, parts: built.parts, bpm: built.bpm, partial, bytes: built.bytes };
  }

  // ---------- saving ----------
  const fileOf = r => new File([r.bytes], r.file, { type: 'audio/midi' });
  function download(r) {
    const url = URL.createObjectURL(new Blob([r.bytes], { type: 'audio/midi' }));
    const a = document.createElement('a'); a.href = url; a.download = r.file;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  const canShare = r => { try { return !!(navigator.canShare && navigator.canShare({ files: [fileOf(r)] })); } catch { return false; } };
  async function share(r) {
    try { await navigator.share({ files: [fileOf(r)], title: r.file }); }
    catch (e) { if (e.name !== 'AbortError') download(r); }
  }

  // ---------- controls ----------
  const recBtn = $('rec'), saveBtn = $('save');
  let timer = 0;
  const clock = ms => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + pad(s % 60); };

  function paint() {
    recBtn.classList.toggle('on', !!take);
    recBtn.textContent = take ? '■ ' + clock(now() - take.start) : '● Rec';
    saveBtn.disabled = !take && !takes.length;
  }
  function flash(text) { recBtn.textContent = text; clearTimeout(timer); timer = setTimeout(paint, 1600); }

  function startRec() {
    const t = now(), d = new Date();
    take = {
      id: 'take-' + d.getTime(), created: d.getTime(), start: t,
      title: 'trapdoor ' + d.toLocaleString(),
      events: [], runs: T.state.playing ? [gridAt(t)] : [], tempos: [[t, T.state.bpm]],
    };
    clearInterval(timer); timer = setInterval(paint, 250);
    paint();
  }
  function stopRec() {
    if (!take) return null;
    const tk = take, built = build(tk, now());
    take = null; clearInterval(timer);
    if (!built) { forget(tk.id); flash('nothing played'); return null; }
    const r = record(tk, built, false);
    takes.unshift(r); keep(r); list(); paint();
    return r;
  }
  const toggle = () => take ? stopRec() : startRec();

  recBtn.onclick = toggle;
  saveBtn.onclick = () => { const r = take ? stopRec() : takes[0]; if (r) download(r); };
  addEventListener('keydown', e => {
    if ((e.key !== 'r' && e.key !== 'R') || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest('input, select, textarea, [contenteditable]')) return;
    e.preventDefault(); toggle();
  });

  // Phones drop background tabs: keep what's recorded so far whenever the page is hidden, and every 30 s.
  function snapshot() {
    if (!take) return;
    const built = build(take, now());
    if (built) keep(record(take, built, true));
  }
  addEventListener('visibilitychange', () => { if (document.hidden) snapshot(); });
  addEventListener('pagehide', snapshot);
  setInterval(snapshot, 30000);

  // ---------- the Recordings list ----------
  const listEl = $('takelist'), countEl = $('takecount');
  function list() {
    countEl.textContent = takes.length ? '(' + takes.length + ')' : '';
    listEl.innerHTML = '';
    if (!takes.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'No takes yet. Press ● Rec, play, then press it again.'; listEl.append(li); return; }
    for (const r of takes) {
      const li = document.createElement('li');
      const when = document.createElement('span'); when.className = 't';
      when.textContent = new Date(r.created).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const what = document.createElement('span'); what.className = 'w';
      what.textContent = clock(r.ms) + ' · ' + r.notes + ' note' + (r.notes === 1 ? '' : 's') + ' · ' + r.bpm + ' BPM · ' + r.parts.join(', ') + (r.partial ? ' · recovered' : '');
      const btns = document.createElement('span'); btns.className = 'b';
      const b = (label, fn, title) => { const x = document.createElement('button'); x.textContent = label; if (title) x.title = title; x.onclick = fn; btns.append(x); };
      b('Save', () => download(r), r.file);
      if (canShare(r)) b('Share', () => share(r));
      b('Delete', () => {
        if (!confirm('Delete this take? It can\u2019t be undone.')) return;
        takes = takes.filter(x => x !== r); forget(r.id); list(); paint();
      });
      li.append(when, what, btns); listEl.append(li);
    }
  }

  list(); paint();
  tx('readonly', s => s.getAll()).then(all => {
    const have = new Set(takes.map(r => r.id));
    takes = takes.concat((all || []).filter(r => !have.has(r.id) && r.bytes)).sort((x, y) => y.created - x.created);
    list(); paint();
  }).catch(() => {});

  T.recorder = { get take() { return take; }, get takes() { return takes; }, start: startRec, stop: stopRec, build };
})();
