/* trapdoor core — MIDI out, the module host, a shared clock, and the API other pages send to. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const store = {
    get(k, d) { try { const v = localStorage.getItem('trapdoor:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('trapdoor:' + k, JSON.stringify(v)); } catch {} }
  };

  // ---------- note names ----------
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function toNote(n) {
    if (typeof n === 'number' && isFinite(n)) return clamp(Math.round(n), 0, 127);
    const m = /^([A-Ga-g])(#|b)?(-?\d)$/.exec(String(n).trim());
    if (!m) throw new Error('not a note: ' + n);
    const base = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[m[1].toLowerCase()];
    return clamp((+m[3] + 1) * 12 + base + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0), 0, 127);
  }
  const noteName = n => NAMES[n % 12] + (Math.floor(n / 12) - 1);

  // ---------- state ----------
  const state = { ch: clamp(+store.get('ch', 1) || 1, 1, 16), bpm: clamp(+store.get('bpm', 120) || 120, 30, 300), playing: false };
  let access = null, out = null, primary = !navigator.locks;
  let local = null;         // built-in sound (sound.js): plays what's sent when no MIDI output is chosen
  const tellLocal = f => { if (local) try { f(local); } catch (e) { console.warn('trapdoor sound:', e); } };
  const held = new Map();   // "ch:note" -> count, so Panic and Stop can clean up
  // taps (the recorder) hear every message sent, plus 'off' (all notes cut), 'start', 'stop' and 'bpm'
  const taps = new Set();
  const tellTaps = (...a) => { for (const f of taps) try { f(...a); } catch (e) { console.warn('trapdoor tap:', e); } };

  // ---------- sending ----------
  function rawSend(bytes, at, src) {
    if (out) {
      try { at && at > performance.now() ? out.send(bytes, at) : out.send(bytes); }
      catch (e) { logLine('error', e.message || String(e)); return; }
    }
    tellLocal(l => l.send(bytes, at, !!out, src));
    tellTaps('msg', bytes, at, src);
    monitor(bytes, src, at);
  }
  function track(c, n, on) {
    const k = c + ':' + n, v = (held.get(k) || 0) + (on ? 1 : -1);
    v > 0 ? held.set(k, v) : held.delete(k);
  }
  function allOff(port) {
    tellTaps('off');
    tellLocal(l => l.allOff());
    if (!port) { held.clear(); return; }
    try {
      for (const k of held.keys()) { const [c, n] = k.split(':').map(Number); port.send([0x80 | c, n, 0]); }
      for (let c = 0; c < 16; c++) port.send([0xB0 | c, 123, 0]);
    } catch {}
    held.clear();
  }
  function panic(src = 'panic') {
    tellTaps('off');
    tellLocal(l => l.panic());
    if (out) {
      try { out.clear && out.clear(); } catch {}
      allOff(out);
      try {
        for (let c = 0; c < 16; c++) { out.send([0xB0 | c, 64, 0]); out.send([0xB0 | c, 120, 0]); out.send([0xE0 | c, 0, 64]); }
        for (let n = 0; n < 128; n++) out.send([0x80 | (state.ch - 1), n, 0]);
      } catch {}
    } else held.clear();
    logLine(src, 'panic — all notes off');
  }

  // The object modules (and remote pages) use. gate() lets a module's power switch mute it.
  function makeMidi(src, gate = () => true) {
    const chOf = o => clamp(Math.round((o && +o.ch) || state.ch), 1, 16) - 1;
    const timeOf = o => !o ? undefined : o.at != null ? +o.at : o.delay ? performance.now() + clamp(+o.delay || 0, 0, 60000) : undefined;
    const v7 = v => clamp(Math.round(+v || 0), 0, 127);
    const velOf = v => { v = +v; return isFinite(v) ? clamp(Math.round(v), 1, 127) : 100; };
    const send = (bytes, o) => { if (gate()) rawSend(bytes, timeOf(o), src); };

    function noteOn(n, vel = 100, o) {
      if (!gate()) return;
      n = toNote(n); const c = chOf(o); track(c, n, true);
      rawSend([0x90 | c, n, velOf(vel)], timeOf(o), src);
    }
    function noteOff(n, o) {            // never gated, so switching a module off can't leave notes hanging
      n = toNote(n); const c = chOf(o); track(c, n, false);
      rawSend([0x80 | c, n, 0], timeOf(o), src);
    }
    function note(n, vel = 100, dur = 200, o) {
      if (!gate()) return;
      const t = timeOf(o) ?? performance.now();
      noteOn(n, vel, { ...o, at: t });
      noteOff(n, { ...o, at: t + Math.max(1, +dur || 0) });
    }
    const chord = (ns, vel, dur, o) => [].concat(ns).forEach(n => note(n, vel, dur, o));
    const cc = (num, val, o) => send([0xB0 | chOf(o), v7(num), v7(val)], o);
    const program = (p, o) => send([0xC0 | chOf(o), v7(p)], o);
    const bend = (v, o) => { const x = clamp(Math.round((+v || 0) * 8192) + 8192, 0, 16383); send([0xE0 | chOf(o), x & 127, x >> 7], o); };
    const raw = (bytes, o) => send(Array.from(bytes, b => clamp(b | 0, 0, 255)), o);

    return {
      noteOn, noteOff, note, chord, cc, program, bend, raw,
      panic: () => panic(src), toNote, noteName,
      now: () => performance.now(),
      get bpm() { return state.bpm; },
      get ch() { return state.ch; },
    };
  }

  // ---------- outputs ----------
  const outSel = $('out');
  let lastIds = '';
  function refreshOutputs() {
    const list = [...access.outputs.values()].filter(o => o.state !== 'disconnected');
    const ids = list.map(o => o.id).join('|');
    if (ids === lastIds) { renderStatus(); return; }
    lastIds = ids;
    const want = out ? out.name : store.get('out', null);
    outSel.innerHTML = '';
    outSel.append(new Option(list.length ? '— choose —' : 'no MIDI outputs found', ''));
    for (const o of list) outSel.append(new Option(o.name, o.id));
    outSel.disabled = !list.length;
    const pick = list.find(o => o.name === want) || list.find(o => /iac|loop|virtual|trapdoor/i.test(o.name)) || null;
    setOut(pick, false);
  }
  function setOut(o, save = true) {
    if (out !== o) tellLocal(l => l.allOff());
    if (out && out !== o) allOff(out);
    out = o;
    outSel.value = o ? o.id : '';
    if (save) store.set('out', o ? o.name : null);
    renderStatus();
  }
  outSel.onchange = () => setOut(access && outSel.value ? access.outputs.get(outSel.value) : null);

  function renderStatus() {
    let here = null;          // 'this device' while the built-in sound is playing
    tellLocal(l => { here = l.label(out ? out.name : null); });
    $('status').textContent = (out ? '→ ' + out.name + (here ? ' + ' + here : '') : here ? '♪ playing on ' + here : !access ? 'MIDI off' : 'choose an output')
      + (primary ? '' : ' · another trapdoor tab is taking messages from other pages');
    $('led').classList.toggle('ready', !!(out || here));
  }

  async function enable(auto) {
    if (!navigator.requestMIDIAccess) { $('status').textContent = 'No Web MIDI in this browser — use Chrome or Edge'; return; }
    try { access = await navigator.requestMIDIAccess({ sysex: false }); }
    catch { if (!auto) $('status').textContent = 'MIDI was blocked — allow it from the icon in the address bar'; return; }
    $('enable').hidden = true;
    access.onstatechange = refreshOutputs;
    refreshOutputs();
  }
  $('enable').onclick = () => enable(false);
  if (navigator.permissions) navigator.permissions.query({ name: 'midi' }).then(p => { if (p.state === 'granted') enable(true); }).catch(() => {});

  // ---------- channel / bpm ----------
  const chSel = $('ch');
  for (let i = 1; i <= 16; i++) chSel.append(new Option(i, i));
  chSel.value = state.ch;
  chSel.onchange = () => { allOff(out); state.ch = +chSel.value; store.set('ch', state.ch); };
  const bpmIn = $('bpm');
  bpmIn.value = state.bpm;
  bpmIn.onchange = () => { setBpm(+bpmIn.value); bpmIn.value = state.bpm; };

  // ---------- clock ----------
  // Steps are scheduled ~120 ms ahead with MIDI timestamps; a worker ticks because worker timers
  // aren't slowed down like page timers when the tab is in the background.
  const subs = new Set();
  const listeners = { start: new Set(), stop: new Set() };
  const LOOK = 120;
  let t0 = 0, beat0 = 0;
  const msPerBeat = () => 60000 / state.bpm;
  const beatAt = t => beat0 + (t - t0) / msPerBeat();
  const timeAt = b => t0 + (b - beat0) * msPerBeat();
  function align(s, t) { s.n = Math.ceil(beatAt(t) / s.beats - 1e-9); s.next = s.n * s.beats; }

  function every(beats, fn, gate = () => true) {
    const s = { beats: clamp(+beats || 0.25, 1 / 96, 64), fn, gate, n: 0, next: 0 };
    if (state.playing) align(s, performance.now());
    subs.add(s);
    return () => subs.delete(s);
  }
  function tick() {
    if (!state.playing) return;
    const now = performance.now(), horizon = now + LOOK;
    for (const s of subs) {
      if (timeAt(s.next) < now - 250) align(s, now);          // after a stall, skip rather than burst
      while (timeAt(s.next) < horizon) {
        const t = timeAt(s.next);
        if (s.gate()) { try { s.fn(t, s.n); } catch (e) { logLine('error', e.message); } }
        s.n++; s.next = s.n * s.beats;
      }
    }
  }
  function setBpm(v) {
    v = clamp(Math.round(+v || state.bpm), 30, 300);
    if (state.playing) { const now = performance.now(); beat0 = beatAt(now); t0 = now; }
    state.bpm = v; store.set('bpm', v);
    tellTaps('bpm', v);
  }
  const safe = f => { try { f(); } catch (e) { logLine('error', e.message); } };
  function start() {
    if (state.playing) return;
    state.playing = true; t0 = performance.now() + 60; beat0 = 0;
    for (const s of subs) { s.n = 0; s.next = 0; }
    tellTaps('start');
    listeners.start.forEach(safe); tick(); renderPlay();
  }
  function stop() {
    if (!state.playing) return;
    state.playing = false;
    tellTaps('stop');
    listeners.stop.forEach(safe); allOff(out); renderPlay();
  }
  function renderPlay() { const b = $('play'); b.textContent = state.playing ? '■ Stop' : '▶ Play'; b.classList.toggle('on', state.playing); }
  $('play').onclick = () => state.playing ? stop() : start();
  $('panic').onclick = () => { stop(); panic(); };
  try {
    const w = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 25)'], { type: 'text/javascript' })));
    w.onmessage = tick;
  } catch { setInterval(tick, 25); }

  addEventListener('keydown', e => {
    if (e.code !== 'Space' || e.repeat || e.target.closest('input, select, textarea')) return;
    e.preventDefault(); state.playing ? stop() : start();
  });
  addEventListener('keyup', e => { if (e.code === 'Space' && !e.target.closest('input, select, textarea')) e.preventDefault(); });
  addEventListener('pagehide', () => allOff(out));

  // ---------- modules ----------
  function makeUI(body, mod) {
    const key = label => 'ui:' + mod + ':' + label;
    const add = el => (body.append(el), el);
    const field = (label, input) => { const l = document.createElement('label'); l.className = 'fld'; l.append(label, input); return add(l); };
    return {
      el: body,
      button(label, fn) {
        const b = document.createElement('button'); b.textContent = label;
        b.onclick = () => { try { fn && fn(); } catch (e) { logLine(mod, 'error: ' + e.message); } };
        return add(b);
      },
      select(label, options, value, fn) {
        const s = document.createElement('select');
        for (const op of options) { const [v, t] = Array.isArray(op) ? op : [op, op]; s.append(new Option(t, v)); }
        s.value = store.get(key(label), String(value));
        if (s.selectedIndex < 0) s.value = String(value);
        if (s.selectedIndex < 0) s.selectedIndex = 0;
        s.onchange = () => { store.set(key(label), s.value); fn && fn(s.value); };
        field(label, s);
        return { get value() { return s.value; }, set value(v) { s.value = v; }, el: s };
      },
      slider(label, { min = 0, max = 127, step = 1, value = min } = {}, fn) {
        const wrap = document.createElement('label'); wrap.className = 'sl';
        const r = document.createElement('input'); Object.assign(r, { type: 'range', min, max, step });
        r.value = store.get(key(label), value);
        const o = document.createElement('output');
        const show = () => { o.textContent = +(+r.value).toFixed(step < 1 ? 2 : 0); };
        r.oninput = () => { show(); store.set(key(label), +r.value); fn && fn(+r.value); };
        const name = document.createElement('span'); name.textContent = label;
        wrap.append(name, r, o); show(); add(wrap);
        return { get value() { return +r.value; }, set value(v) { r.value = v; show(); }, el: r };
      },
      toggle(label, value, fn) {
        const l = document.createElement('label'); l.className = 'sw';
        const c = document.createElement('input'); c.type = 'checkbox'; c.checked = store.get(key(label), !!value);
        c.onchange = () => { store.set(key(label), c.checked); fn && fn(c.checked); };
        l.append(c, label); add(l);
        return { get value() { return c.checked; }, set value(v) { c.checked = !!v; }, el: c };
      },
      text(t) { const p = document.createElement('p'); p.className = 'tx'; p.textContent = t; return add(p); },
    };
  }

  function module(name, setup) {
    const card = document.createElement('section'); card.className = 'mod';
    const h = document.createElement('h3'); h.textContent = name;
    const sw = document.createElement('label'); sw.className = 'sw'; sw.title = 'on / off';
    const power = document.createElement('input'); power.type = 'checkbox'; power.checked = store.get('on:' + name, true);
    sw.append(power); h.append(sw);
    const body = document.createElement('div'); body.className = 'mb';
    card.append(h, body); $('mods').append(card);
    const on = () => power.checked;
    const paint = () => card.classList.toggle('off', !power.checked);
    power.onchange = () => { store.set('on:' + name, power.checked); paint(); };
    paint();
    const ctx = {
      name,
      ui: makeUI(body, name),
      midi: makeMidi(name, on),
      every: (beats, fn) => every(beats, fn, on),
      // 'start' and 'stop' come from the transport; any other name is a message between modules
      on: (ev, fn) => { (listeners[ev] || (listeners[ev] = new Set())).add(fn); },
      // returns how many listeners took the message (a listener takes it by returning true)
      emit: (ev, data) => {
        let n = 0;
        for (const f of listeners[ev] || []) { try { if (f(data)) n++; } catch (e) { logLine(name, 'error: ' + e.message); } }
        return n;
      },
      beatAt: t => beatAt(t == null ? performance.now() : t),   // song position in beats (quarter notes) since Play
      timeAt: b => timeAt(b),
      start: () => start(), stop: () => stop(),
      log: text => logLine(name, String(text)),
      get playing() { return state.playing; },
      get enabled() { return power.checked; },
    };
    try { setup(ctx); }
    catch (e) {
      const p = document.createElement('p'); p.className = 'err'; p.textContent = 'Error: ' + e.message;
      body.append(p); console.error(e);
    }
    return ctx;
  }

  // ---------- monitor ----------
  const logEl = $('log'), led = $('led');
  let queue = [], count = 0, raf = 0, ledT = 0;
  function describe(b) {
    const st = b[0] & 0xF0, c = 'ch' + ((b[0] & 15) + 1) + ' ';
    switch (st) {
      case 0x90: return b[2] ? c + 'note on  ' + noteName(b[1]) + ' (' + b[1] + ') vel ' + b[2] : c + 'note off ' + noteName(b[1]) + ' (' + b[1] + ')';
      case 0x80: return c + 'note off ' + noteName(b[1]) + ' (' + b[1] + ')';
      case 0xB0: return c + 'cc ' + b[1] + ' = ' + b[2];
      case 0xC0: return c + 'program ' + b[1];
      case 0xE0: return c + 'bend ' + (((b[2] << 7) | b[1]) - 8192);
      default: return b.map(x => x.toString(16).padStart(2, '0')).join(' ');
    }
  }
  const stamp = () => { const d = new Date(); return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0'); };
  function push(src, text) {
    queue.push([stamp(), src, text]);
    if (queue.length > 80) queue.splice(0, queue.length - 80);
    if (!raf) raf = requestAnimationFrame(flush);
  }
  function monitor(bytes, src, at) {
    count++;
    led.classList.add('hit'); clearTimeout(ledT); ledT = setTimeout(() => led.classList.remove('hit'), 70);
    const later = at ? Math.round(at - performance.now()) : 0;
    let here = false;
    if (!out) tellLocal(l => { here = !!l.label(null); });
    push(src, describe(bytes) + (later > 5 ? '   +' + later + ' ms' : '') + (out ? '' : here ? '   (played here)' : '   (no output chosen)'));
  }
  function logLine(src, text) { push(src, text); if (src === 'error') console.warn('trapdoor:', text); }
  function flush() {
    raf = 0;
    const frag = document.createDocumentFragment();
    for (let i = queue.length - 1; i >= 0; i--) {
      const [t, s, d] = queue[i], li = document.createElement('li');
      const a = document.createElement('span'); a.className = 't'; a.textContent = t;
      const b = document.createElement('span'); b.className = 's'; b.textContent = s;
      li.append(a, b, d); frag.append(li);
    }
    queue = [];
    logEl.prepend(frag);
    while (logEl.children.length > 150) logEl.lastChild.remove();
    $('count').textContent = count ? '(' + count + ' sent)' : '';
  }
  $('clear').onclick = () => { logEl.innerHTML = ''; count = 0; $('count').textContent = ''; };

  // ---------- messages from other pages ----------
  const anyBox = $('anyorigin');
  anyBox.checked = store.get('anyorigin', false);
  anyBox.onchange = () => store.set('anyorigin', anyBox.checked);
  const okOrigin = o => o === location.origin || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(o) || anyBox.checked;
  const statusMsg = () => ({ type: 'status', bridge: true, ready: !!out, output: out ? out.name : null, bpm: state.bpm, playing: state.playing });

  function handleRemote(m, via) {
    if (Array.isArray(m)) { let r; m.forEach(x => { r = handleRemote(x, via) || r; }); return r; }
    if (!m || typeof m !== 'object') return;
    const src = String(m.from || via).slice(0, 40);
    const M = makeMidi(src);
    const o = { ch: m.ch, delay: m.delay };
    try {
      switch (m.type) {
        case 'noteon': M.noteOn(m.note, m.vel ?? 100, o); break;
        case 'noteoff': M.noteOff(m.note, o); break;
        case 'note': M.note(m.note, m.vel ?? 100, m.dur ?? 200, o); break;
        case 'chord': M.chord(m.notes || [], m.vel ?? 100, m.dur ?? 400, o); break;
        case 'cc': M.cc(m.cc, m.value, o); break;
        case 'bend': M.bend(m.value, o); break;
        case 'program': M.program(m.program, o); break;
        case 'raw': M.raw(m.data || [], o); break;
        case 'panic': panic(src); break;
        case 'start': start(); break;
        case 'stop': stop(); break;
        case 'bpm': setBpm(m.value); bpmIn.value = state.bpm; break;
        case 'ping': return statusMsg();
      }
    } catch (e) { logLine('error', src + ': ' + e.message); }
  }

  const bc = 'BroadcastChannel' in window ? new BroadcastChannel('trapdoor') : null;
  if (bc) bc.onmessage = e => { if (!primary) return; const r = handleRemote(e.data, 'page'); if (r) bc.postMessage(r); };
  // Only one trapdoor tab answers the BroadcastChannel, so two open tabs don't double every note.
  if (navigator.locks) navigator.locks.request('trapdoor-bridge', () => { primary = true; renderStatus(); return new Promise(() => {}); });

  addEventListener('message', e => {
    const d = e.data;
    if (!d || typeof d !== 'object' || !('trapdoor' in d)) return;
    if (!okOrigin(e.origin)) { logLine('blocked', 'message from ' + e.origin + ' (see “Adding your own things”)'); return; }
    const r = handleRemote(d.trapdoor, e.origin);
    if (r && e.source) e.source.postMessage({ trapdoor: r }, e.origin === 'null' ? '*' : e.origin);
  });

  // ---------- go ----------
  $('setup').open = !store.get('out', null) && !matchMedia('(pointer: coarse)').matches;   // a desktop job, so shut on phones
  renderStatus(); renderPlay();
  window.trapdoor = {
    module, midi: makeMidi('console'), every, start, stop, setBpm, toNote, noteName,
    beatAt: t => beatAt(t == null ? performance.now() : t), timeAt: b => timeAt(b),
    // tap(fn) hears fn('msg', bytes, at, src), fn('off'), fn('start'), fn('stop'), fn('bpm', value); returns an unsubscribe
    tap(fn) { taps.add(fn); return () => taps.delete(fn); },
    get state() { return { ...state, output: out ? out.name : null }; },
    // a built-in sound engine plugs in here: { send(bytes, at, hasOut, src), allOff(), panic(), label(outputName) }.
    // local(engine) sets it, local() just redraws the status line.
    local(engine) { if (engine !== undefined) local = engine; renderStatus(); },
  };
})();
