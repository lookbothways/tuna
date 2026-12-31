/* kippa/app.js — the page: clip loading, part cards, the roll with its line, preview sound, download. */
(function () {
  'use strict';
  const K = window.K, T = K.theory, G = K.gen, M = K.midi;
  const $ = id => document.getElementById(id);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const COLORS = ['#e3001b', '#1f5bd8', '#12925a', '#f08c00', '#7b3fd1', '#0e9aa7', '#d6336c', '#5c940d'];
  const EPS = 1e-6;

  const S = {
    clip: null, clipName: '', A: null, out: new Map(), layers: [], sel: null,
    keyT: 'auto', keyM: 'major', harm: 'auto', bpm: null, skip: new Set(),
    loop: true, hear: true, sound: 'kippa', vol: 0.8, merge: false, withClip: false
  };
  let selPt = null;

  // ---------- small DOM helper ----------
  function h(tag, attrs, kids) {
    const e = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k === 'style') e.style.cssText = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of [].concat(kids || [])) if (c != null) e.append(c);
    return e;
  }
  const opts = (sel, map, val) => {
    sel.textContent = '';
    for (const k in map) { const lab = Array.isArray(map[k]) ? map[k][0] : typeof map[k] === 'object' ? map[k].label : map[k]; sel.append(h('option', { value: k, text: lab })); }
    if (val != null) sel.value = val;
    return sel;
  };
  function status(msg, err) { const s = $('status'); s.textContent = msg || ''; s.classList.toggle('err', !!err); }

  // ---------- saving ----------
  function save() { clearTimeout(save.t); save.t = setTimeout(saveNow, 250); }
  function saveNow() {
    clearTimeout(save.t);
    {
      try {
        localStorage.setItem('kippa:v1', JSON.stringify({
          layers: S.layers, sel: S.sel, keyT: S.keyT, keyM: S.keyM, harm: S.harm, bpm: S.bpm, skip: [...S.skip],
          loop: S.loop, hear: S.hear, sound: S.sound.startsWith('midi:') ? 'kippa' : S.sound, vol: S.vol, merge: S.merge, withClip: S.withClip
        }));
      } catch (e) { /* storage full or blocked */ }
    }
  }
  function restore() {
    try {
      const d = JSON.parse(localStorage.getItem('kippa:v1') || 'null');
      if (!d) return false;
      for (const k of ['sel', 'keyT', 'keyM', 'harm', 'bpm', 'loop', 'hear', 'sound', 'vol', 'merge', 'withClip']) if (d[k] !== undefined) S[k] = d[k];
      S.skip = new Set(d.skip || []);
      S.layers = (d.layers || []).map(L => {
        const base = G.newLayer(L.role in G.ROLES ? L.role : 'arp');
        const out = Object.assign(base, L, { line: Object.assign({ mode: 'off', only: false, pts: [] }, L.line || {}) });
        G.setNextId(out.id + 1);
        return out;
      });
      return S.layers.length > 0;
    } catch (e) { return false; }
  }
  const toB64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const fromB64 = b => Uint8Array.from(atob(b), c => c.charCodeAt(0));

  // ---------- the clip ----------
  function setClip(src, name, bytes) {
    S.clip = src; S.clipName = name;
    S.skip = new Set(src.tracks.filter(t => t.drums || !t.notes).map(t => t.index));
    try {
      if (bytes && bytes.length < 1.5e6) localStorage.setItem('kippa:clip', JSON.stringify({ name, b64: toB64(bytes) }));
      else if (src.demo) localStorage.setItem('kippa:clip', JSON.stringify({ demo: true }));
    } catch (e) { }
    $('clipname').textContent = name;
    renderTracks();
    analyze();
    status(src.notes.length ? '' : 'That file has no notes in it', !src.notes.length);
  }
  function loadBytes(bytes, name) {
    try {
      const src = M.parse(bytes);
      if (!src.notes.length) { status('No notes in ' + name, true); return; }
      S.bpm = null;
      setClip(src, name.replace(/\.(mid|midi|rmi|kar)$/i, ''), bytes);
      stop();
    } catch (e) { status(e.message || 'Couldn\u2019t read that file', true); }
  }
  async function loadFile(f) {
    if (!f) return;
    const buf = new Uint8Array(await f.arrayBuffer());
    loadBytes(buf, f.name);
  }
  const clipBpm = () => S.bpm || (S.clip && S.clip.tempos[0] ? Math.round(S.clip.tempos[0].bpm * 100) / 100 : 120);

  function renderTracks() {
    const box = $('tracks'); box.textContent = '';
    const tr = S.clip.tracks.filter(t => t.notes);
    if (tr.length < 2 && !tr.some(t => t.drums)) return;
    box.append(h('span', { class: 'lbl', text: 'Use:' }));
    for (const t of tr) {
      const cb = h('input', { type: 'checkbox', checked: !S.skip.has(t.index) || null,
        onchange: e => { if (e.target.checked) S.skip.delete(t.index); else S.skip.add(t.index); analyze(); save(); } });
      box.append(h('label', { class: 'sw' }, [cb, (t.name || 'Track ' + (t.index + 1)) + (t.drums ? ' (drums)' : '') + ' · ' + t.notes]));
    }
  }

  function analyze() {
    if (!S.clip) return;
    const key = S.keyT === 'auto' ? null : { tonic: +S.keyT, mode: S.keyM };
    S.A = T.analyze(S.clip, { harm: S.harm, key, skip: S.skip });
    const A = S.A;
    $('clipinfo').textContent = `${A.bars} bar${A.bars === 1 ? '' : 's'} · ${A.ts.num}/${A.ts.den} · ${A.notes.length} notes · ${A.chords.length} chord${A.chords.length === 1 ? '' : 's'}`;
    const kt = $('keyT');
    kt.options[0].textContent = 'found: ' + T.keyName(A.key);
    $('keyM').disabled = S.keyT === 'auto';
    if (S.keyT === 'auto') $('keyM').value = A.key.mode;
    $('bpm').value = clipBpm();
    regen();
  }

  // ---------- parts ----------
  const colorOf = L => COLORS[S.layers.indexOf(L) % COLORS.length];
  const selLayer = () => S.layers.find(L => L.id === S.sel) || null;
  const audible = () => { const solo = S.layers.some(L => L.solo && L.on); return S.layers.filter(L => L.on && (!solo || L.solo)); };
  const chanOf = L => { const i = S.layers.indexOf(L) % 15; return i >= 9 ? i + 1 : i; };     // skip channel 10 (drums)

  function regen() {
    if (regen.q) return;
    regen.q = requestAnimationFrame(() => {
      regen.q = 0;
      if (!S.A) return;
      for (const L of S.layers) {
        let notes = [];
        try { notes = G.layer(S.A, L); } catch (e) { console.error(e); }
        S.out.set(L.id, notes);
        const c = document.querySelector(`.layer[data-id="${L.id}"] .n`);
        if (c) c.textContent = notes.length + ' notes';
      }
      drawStatic(); drawFrame(); hint(); save();
    });
  }

  const SL = [
    ['g', 'Style'],
    ['jazz', 'Jazz', 0, 1, 0.01, 'pct', '7ths, 9ths and 13ths from each chord\u2019s scale, chromatic approach notes, syncopation and ghost notes. Past half way the bass walks.'],
    ['math', 'Math rock', 0, 1, 0.01, 'pct', 'Odd groupings (3+3+2, 5s, 7s) across the bar, accents on each group, wide leaps and open add9 voicings.'],
    ['repeat', 'Repeat', 0, 1, 0.01, 'pct', 'How often the first cycle comes back as a motif, moved to fit each chord. In Echo, how hard each note stutters.'],
    ['outside', 'Outside', 0, 1, 0.01, 'pct', 'Tidy to unhinged: passing chromatics, then tense scales, then half-step side-slips, then anything goes.'],
    ['g', 'Shape'],
    ['density', 'Density', 0, 1, 0.01, 'pct', 'How many notes. In Echo, under half thins your notes out, over half adds passing notes.'],
    ['swing', 'Swing', 0, 1, 0.01, 'swing', 'How late the offbeats land: 50% is straight, 75% is a hard shuffle.'],
    ['length', 'Length', 0.05, 1, 0.01, 'pct', 'How long each note rings, up to the next one.'],
    ['oct', 'Octave', -2, 2, 1, 'oct', 'Moves the part up or down.'],
    ['range', 'Range', 7, 36, 1, 'st', 'How far up and down it roams, in semitones.'],
    ['vel', 'Velocity', 20, 127, 1, 'num', 'How hard the notes are played.'],
    ['human', 'Humanise', 0, 1, 0.01, 'pct', 'Small random pushes in timing and velocity.']
  ];
  const FMT = { pct: v => Math.round(v * 100) + '%', swing: v => Math.round(50 + v * 25) + '%', oct: v => (v > 0 ? '+' : '') + v, st: v => v + ' st', num: v => String(v) };
  const HIDE = { pad: ['repeat', 'swing', 'range', 'grid', 'cycle', 'follow'], echo: ['swing', 'range', 'cycle', 'follow'], comp: ['range'], bass: ['range'], arp: [], line: [] };
  const LINEMODES = { off: 'no line', follow: 'Follow the line', above: 'Mute above it', below: 'Mute below it' };

  function applyRole(L, role) {
    const R = G.ROLES[role];
    Object.assign(L, { role, grid: R.grid, density: R.density, length: R.length, vel: R.vel, range: R.range || L.range, oct: 0 });
    if (R.pattern) L.pattern = R.pattern;
  }

  function card(L) {
    const hide = new Set(HIDE[L.role] || []);
    const el = h('div', { class: 'layer' + (L.on ? '' : ' off') + (L.id === S.sel ? ' sel' : ''), 'data-id': L.id, style: '--c:' + colorOf(L) });
    el.addEventListener('pointerdown', () => { if (S.sel !== L.id) { S.sel = L.id; selPt = null; for (const c of document.querySelectorAll('.layer')) c.classList.toggle('sel', +c.dataset.id === L.id); drawStatic(); drawFrame(); hint(); save(); } });
    const change = rebuild => () => { if (rebuild) renderLayers(); regen(); };

    const role = opts(h('select', { 'aria-label': 'Part', onchange: e => { applyRole(L, e.target.value); change(true)(); } }), G.ROLES, L.role);
    const power = h('input', { type: 'checkbox', checked: L.on || null, 'aria-label': 'Part on', onchange: e => { L.on = e.target.checked; el.classList.toggle('off', !L.on); regen(); } });
    el.append(h('h3', {}, [h('span', { class: 'dot' }), role, h('span', { class: 'n', text: (S.out.get(L.id) || []).length + ' notes' }), h('label', { class: 'sw', title: 'On / off' }, [power])]));

    const preset = h('select', { 'aria-label': 'Preset', onchange: e => {
      const p = G.PRESETS[e.target.value]; if (!p) return;
      const set = Object.assign({}, p.set);
      if (set.role && set.role !== L.role) applyRole(L, set.role);
      Object.assign(L, set); change(true)();
    } });
    preset.append(h('option', { value: '', text: 'Preset…' }));
    for (const k in G.PRESETS) preset.append(h('option', { value: k, text: G.PRESETS[k].label }));
    el.append(h('div', { class: 'tools' }, [
      h('button', { class: 'sm' + (L.solo ? ' on' : ''), title: 'Hear only the soloed parts', text: 'Solo', onclick: e => { L.solo = !L.solo; e.currentTarget.classList.toggle('on', L.solo); regen(); } }),
      h('button', { class: 'sm', title: 'Roll the dice for this part', text: '⟳ New take', onclick: () => { L.seed = Math.floor(Math.random() * 9000) + 1; regen(); } }),
      h('button', { class: 'sm', title: 'Download just this part', text: '⤓', 'aria-label': 'Download this part', onclick: () => download([L]) }),
      h('button', { class: 'sm', title: 'Remove this part', text: '×', 'aria-label': 'Remove this part', onclick: () => {
        S.layers = S.layers.filter(x => x !== L); S.out.delete(L.id); if (S.sel === L.id) S.sel = S.layers[0] ? S.layers[0].id : null; renderLayers(); regen();
      } }),
      preset
    ]));

    const sel = (key, label, map, title) => {
      if (hide.has(key)) return null;
      return h('label', { class: 'fld', title }, [label, opts(h('select', { onchange: e => { L[key] = e.target.value; regen(); } }), map, L[key])]);
    };
    const gridMap = {}; for (const k in G.GRIDS) gridMap[k] = k.replace('T', ' triplet');
    el.append(h('div', { class: 'opts' }, [
      sel('grid', 'Grid', gridMap, 'The smallest step the part moves in'),
      sel('cycle', 'Repeat every', G.CYCLES, 'How long the repeating motif is. Odd lengths slide against the bar'),
      L.role === 'arp' ? sel('pattern', 'Pattern', G.PATTERNS) : null,
      L.role === 'echo' ? sel('src', 'Riff on', G.SOURCES, 'Which of your notes to work from') : null,
      L.role === 'echo' ? sel('harmony', 'Harmony', G.HARMONY, 'Moved by scale steps to fit each chord, unless Outside is up') : null,
      L.role === 'echo' ? sel('delay', 'Delay', G.DELAYS, 'Start later than your notes, for a canon') : null
    ]));

    const sls = h('div', { class: 'sls' });
    for (const s of SL) {
      if (s[0] === 'g') { sls.append(h('div', { class: 'grp', text: s[1] })); continue; }
      const [key, label, min, max, step, fmt, tip] = s;
      if (hide.has(key)) continue;
      const out = h('output', { text: FMT[fmt](L[key]) });
      const r = h('input', { type: 'range', min, max, step, value: L[key], 'aria-label': label,
        oninput: e => { L[key] = +e.target.value; out.textContent = FMT[fmt](L[key]); regen(); } });
      sls.append(h('label', { class: 'sl' }, [h('span', { title: tip, text: label }), r, out]));
    }
    el.append(sls);

    const lm = opts(h('select', { 'aria-label': 'Line', onchange: e => { L.line.mode = e.target.value; S.sel = L.id; if (L.line.mode !== 'off' && L.line.pts.length < 2) defaultLine(L); renderLayers(); regen(); } }), LINEMODES, L.line.mode);
    el.append(h('div', { class: 'lineopts' }, [
      'Line', lm,
      h('label', { class: 'sw', title: 'Silence the part outside the line' }, [h('input', { type: 'checkbox', checked: L.line.only || null, onchange: e => { L.line.only = e.target.checked; regen(); } }), 'only inside the line']),
      L.line.pts.length ? h('button', { class: 'sm', text: 'Clear line', onclick: () => { L.line.pts = []; L.line.mode = 'off'; selPt = null; renderLayers(); regen(); } }) : null
    ]));
    if (!hide.has('follow')) el.append(h('div', { class: 'foot' }, [
      h('label', { class: 'sw', title: 'Move each repeat to fit the chord under it, instead of repeating it exactly' }, [h('input', { type: 'checkbox', checked: L.follow || null, onchange: e => { L.follow = e.target.checked; regen(); } }), 'repeats follow the chords'])
    ]));
    return el;
  }
  function renderLayers() {
    const box = $('layers'); box.textContent = '';
    for (const L of S.layers) box.append(card(L));
    hint();
  }
  function addLayer(role) {
    const L = G.newLayer(role);
    S.layers.push(L); S.sel = L.id; selPt = null;
    renderLayers(); regen();
    const c = document.querySelector(`.layer[data-id="${L.id}"]`);
    if (c && c.scrollIntoView) c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function defaultLine(L) {
    if (!S.A) return;
    const A = S.A, R = G.ROLES[L.role], c = R.center + 12 * L.oct;
    L.line.pts = [{ x: Math.round(A.len * 0.25 / A.bar) * A.bar, y: c - 7 }, { x: Math.round(A.len * 0.5 / A.bar) * A.bar, y: c + 9 }, { x: Math.round(A.len * 0.75 / A.bar) * A.bar || A.len, y: c - 2 }];
    if (L.line.pts[0].x === L.line.pts[2].x) L.line.pts = [{ x: 0, y: c - 7 }, { x: A.len / 2, y: c + 9 }, { x: A.len, y: c - 2 }];
  }

  // ---------- the roll ----------
  const RL = { gutter: 36, strip: 26, lo: 36, hi: 84, W: 600, H: 300, bg: null };
  const isBlack = n => [1, 3, 6, 8, 10].includes(n % 12);
  function geometry() {
    const wrap = $('rollwrap'), A = S.A;
    RL.H = innerWidth <= 600 ? 240 : 310;
    RL.W = Math.max(wrap.clientWidth - 3, Math.round(RL.gutter + A.len * 9 + 6));
    let lo = 127, hi = 0;
    const take = n => { lo = Math.min(lo, n); hi = Math.max(hi, n); };
    A.notes.forEach(n => take(n.n));
    for (const L of S.layers) if (L.on) (S.out.get(L.id) || []).forEach(n => take(n.n));
    const L = selLayer(); if (L && L.line.mode !== 'off') L.line.pts.forEach(p => take(Math.round(p.y)));
    if (lo > hi) { lo = 48; hi = 72; }
    lo -= 2; hi += 2;
    if (hi - lo < 30) { const m = (hi + lo) / 2; lo = Math.floor(m - 15); hi = Math.ceil(m + 15); }
    RL.lo = clamp(lo, 0, 127); RL.hi = clamp(hi, 0, 127);
    RL.rowH = (RL.H - RL.strip - 4) / (RL.hi - RL.lo + 1);
    RL.pxBeat = (RL.W - RL.gutter - 6) / A.len;
  }
  const xOf = b => RL.gutter + b * RL.pxBeat;
  const yOf = n => RL.strip + 2 + (RL.hi - n) * RL.rowH;
  const beatAt = x => clamp((x - RL.gutter) / RL.pxBeat, 0, S.A.len);
  const pitchAt = y => RL.hi - (y - RL.strip - 2) / RL.rowH + 0.5;

  function drawStatic() {
    if (!S.A) return;
    geometry();
    const A = S.A, dpr = Math.min(3, devicePixelRatio || 1);
    const cv = $('roll');
    if (cv.width !== Math.round(RL.W * dpr) || cv.height !== Math.round(RL.H * dpr)) {
      cv.width = Math.round(RL.W * dpr); cv.height = Math.round(RL.H * dpr);
      cv.style.width = RL.W + 'px'; cv.style.height = RL.H + 'px';
    }
    if (!RL.bg) RL.bg = document.createElement('canvas');
    RL.bg.width = cv.width; RL.bg.height = cv.height;
    const g = RL.bg.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#fff'; g.fillRect(0, 0, RL.W, RL.H);
    // rows
    for (let n = RL.lo; n <= RL.hi; n++) {
      if (isBlack(n)) { g.fillStyle = '#f7f7f7'; g.fillRect(RL.gutter, yOf(n), RL.W - RL.gutter, RL.rowH); }
      if (n % 12 === 0) {
        g.fillStyle = '#eaeaea'; g.fillRect(RL.gutter, yOf(n) + RL.rowH - 0.5, RL.W - RL.gutter, 1);
        g.fillStyle = '#9a9a9a'; g.font = '10px Roboto, sans-serif'; g.textBaseline = 'middle';
        g.fillText('C' + (n / 12 - 1), 6, yOf(n) + RL.rowH / 2);
      }
    }
    // beats and bars
    for (let b = 0; b <= A.len + EPS; b += 1) {
      const bar = Math.abs(b / A.bar - Math.round(b / A.bar)) < 1e-6;
      g.fillStyle = bar ? '#cfcfcf' : '#efefef';
      g.fillRect(Math.round(xOf(b)) - 0.5, RL.strip, 1, RL.H - RL.strip);
    }
    // chord strip
    g.fillStyle = '#111'; g.fillRect(0, RL.strip - 1, RL.W, 1.5);
    g.font = '500 12px Roboto, sans-serif'; g.textBaseline = 'middle';
    for (const c of A.chords) {
      const x0 = xOf(c.t0), x1 = xOf(c.t1);
      g.fillStyle = '#e4e4e4'; g.fillRect(Math.round(x0), 4, 1, RL.strip - 8);
      g.save(); g.beginPath(); g.rect(x0 + 2, 0, Math.max(0, x1 - x0 - 4), RL.strip); g.clip();
      g.fillStyle = '#111'; g.fillText(c.name, x0 + 6, RL.strip / 2);
      g.restore();
    }
    g.fillStyle = '#9a9a9a'; g.font = '10px Roboto, sans-serif';
    g.fillText(T.pcName(A.key.tonic, A.key) + (A.key.mode === 'major' ? '' : 'm'), 6, RL.strip / 2);
    // the clip
    const nh = Math.max(2, RL.rowH - 1);
    g.fillStyle = S.hear ? '#c9c9c9' : '#e6e6e6';
    for (const n of A.notes) { if (n.n < RL.lo || n.n > RL.hi) continue; g.fillRect(xOf(n.t), yOf(n.n) + 0.5, Math.max(2, n.d * RL.pxBeat - 1), nh); }
    // parts: others first, the selected one on top
    const L = selLayer(), aud = new Set(audible());
    const order = S.layers.filter(x => x !== L).concat(L ? [L] : []);
    for (const x of order) {
      if (!x.on) continue;
      g.globalAlpha = x === L ? 1 : aud.has(x) ? 0.55 : 0.2;
      g.fillStyle = colorOf(x);
      for (const n of S.out.get(x.id) || []) { if (n.n < RL.lo || n.n > RL.hi) continue; g.fillRect(xOf(n.t), yOf(n.n) + 0.5, Math.max(2, n.d * RL.pxBeat - 1), nh); }
    }
    g.globalAlpha = 1;
    // the selected part's line
    if (L && L.line.mode !== 'off' && L.line.pts.length) {
      const P = L.line.pts, col = colorOf(L);
      if (P.length >= 2) {
        const x0 = xOf(P[0].x), x1 = xOf(P[P.length - 1].x);
        g.fillStyle = 'rgba(0,0,0,.035)'; g.fillRect(x0, RL.strip, x1 - x0, RL.H - RL.strip);
        if (L.line.mode === 'above' || L.line.mode === 'below') {
          g.beginPath(); g.moveTo(x0, L.line.mode === 'above' ? RL.strip : RL.H);
          for (const p of P) g.lineTo(xOf(p.x), yOf(p.y - 0.5) );
          g.lineTo(x1, L.line.mode === 'above' ? RL.strip : RL.H); g.closePath();
          g.fillStyle = 'rgba(17,17,17,.08)'; g.fill();
        }
      }
      g.strokeStyle = '#111'; g.lineWidth = 2; g.setLineDash(L.line.mode === 'follow' ? [] : [6, 4]);
      g.beginPath(); P.forEach((p, i) => { const X = xOf(p.x), Y = yOf(p.y - 0.5); i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke(); g.setLineDash([]);
      for (const p of P) {
        g.beginPath(); g.arc(xOf(p.x), yOf(p.y - 0.5), p === selPt ? 7 : 6, 0, Math.PI * 2);
        g.fillStyle = p === selPt ? col : '#fff'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#111'; g.stroke();
      }
    }
  }
  function drawFrame() {
    if (!S.A || !RL.bg) return;
    const cv = $('roll'), g = cv.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(RL.bg, 0, 0);
    const dpr = cv.width / RL.W;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const b = PL.on ? clamp(mod(playBeat()), 0, S.A.len) : PL.from;
    if (b != null && (PL.on || b > 0)) {
      const x = xOf(b);
      g.fillStyle = '#e3001b'; g.fillRect(Math.round(x) - 1, 0, 2, RL.H);
      g.beginPath(); g.moveTo(x - 6, 0); g.lineTo(x + 6, 0); g.lineTo(x, 8); g.closePath(); g.fill();
    }
  }
  function hint() {
    const L = selLayer(), el = $('rollhint');
    if (!L) { el.textContent = 'Add a part to start.'; return; }
    el.textContent = '';
    el.append('Drawing the line for ', h('b', { text: G.ROLES[L.role].label + ' ' + (S.layers.indexOf(L) + 1) }), L.line.mode === 'off'
      ? ' (click a card to pick another). Click the roll to start a line, and the part will follow it. Click the chord strip to play from there.'
      : ': click to add points, drag them, double-click to remove. Arrow keys move the chosen point. Click the chord strip to play from there.');
  }

  // pointer work on the roll
  let drag = null;
  function local(e) { const r = $('roll').getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  function hitPoint(L, x, y, touch) {
    if (!L || L.line.mode === 'off') return null;
    let best = null, bd = touch ? 18 : 11;
    for (const p of L.line.pts) { const d = Math.hypot(xOf(p.x) - x, yOf(p.y - 0.5) - y); if (d < bd) { bd = d; best = p; } }
    return best;
  }
  const snapX = (b, free) => free ? b : Math.round(b * 4) / 4;
  const sortPts = L => L.line.pts.sort((a, b) => a.x - b.x);
  function setup() {
    const cv = $('roll');
    cv.addEventListener('pointerdown', e => {
      if (!S.A || e.button > 0) return;
      const { x, y } = local(e);
      if (y < RL.strip) { seek(beatAt(x)); return; }
      const L = selLayer(); if (!L) return;
      let p = hitPoint(L, x, y, e.pointerType === 'touch');
      if (!p) {
        if (L.line.mode === 'off') { L.line.mode = 'follow'; L.line.pts = []; renderLayers(); }
        p = { x: snapX(beatAt(x), e.altKey), y: clamp(Math.round(pitchAt(y) * 2) / 2, 0, 127) };
        L.line.pts.push(p); sortPts(L);
        if (L.line.pts.length === 2 || L.line.pts.length === 1) renderLayers();
      }
      selPt = p; drag = { L, p };
      cv.setPointerCapture(e.pointerId);
      regen();
    });
    cv.addEventListener('pointermove', e => {
      const { x, y } = local(e);
      if (drag) {
        drag.p.x = snapX(beatAt(x), e.altKey); drag.p.y = clamp(Math.round(pitchAt(y) * 2) / 2, 0, 127);
        sortPts(drag.L); regen(); return;
      }
      cv.style.cursor = y < RL.strip ? 'pointer' : hitPoint(selLayer(), x, y) ? 'grab' : 'crosshair';
    });
    const end = () => { drag = null; };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    const remove = e => {
      const { x, y } = local(e), L = selLayer(), p = hitPoint(L, x, y, true);
      if (!p) return false;
      L.line.pts = L.line.pts.filter(q => q !== p); selPt = null;
      if (!L.line.pts.length) L.line.mode = 'off';
      renderLayers(); regen(); return true;
    };
    cv.addEventListener('dblclick', e => { remove(e); });
    cv.addEventListener('contextmenu', e => { if (remove(e)) e.preventDefault(); });
    cv.addEventListener('keydown', e => {
      const L = selLayer(); if (!L || !selPt || !L.line.pts.includes(selPt)) return;
      const big = e.shiftKey;
      if (e.key === 'ArrowLeft') selPt.x = clamp(selPt.x - (big ? S.A.bar : 0.25), 0, S.A.len);
      else if (e.key === 'ArrowRight') selPt.x = clamp(selPt.x + (big ? S.A.bar : 0.25), 0, S.A.len);
      else if (e.key === 'ArrowUp') selPt.y = clamp(selPt.y + (big ? 12 : 1), 0, 127);
      else if (e.key === 'ArrowDown') selPt.y = clamp(selPt.y - (big ? 12 : 1), 0, 127);
      else if (e.key === 'Delete' || e.key === 'Backspace') { L.line.pts = L.line.pts.filter(q => q !== selPt); selPt = null; if (!L.line.pts.length) L.line.mode = 'off'; renderLayers(); }
      else return;
      e.preventDefault(); sortPts(L); regen();
    });
    addEventListener('resize', () => { drawStatic(); drawFrame(); });
  }

  // ---------- sound ----------
  let AC = null, master = null, verbIn = null;
  const voices = [];
  function audio() {
    if (AC) { if (AC.state === 'suspended') AC.resume(); return AC; }
    AC = new (window.AudioContext || window.webkitAudioContext)();
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { }
    master = AC.createGain(); master.gain.value = S.vol;
    const comp = AC.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    master.connect(comp); comp.connect(AC.destination);
    const verb = AC.createConvolver(), len = Math.round(AC.sampleRate * 2), ir = AC.createBuffer(2, len, AC.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2); }
    verb.buffer = ir; verbIn = AC.createGain(); verbIn.gain.value = 0.22; verbIn.connect(verb); verb.connect(master);
    return AC;
  }
  const freq = n => 440 * Math.pow(2, (n - 69) / 12);
  function voice(kind, when, n, vel, dur) {
    if (voices.length > 160) return;
    const f = freq(n), g = Math.pow(vel / 127, 1.6) * 0.2, end = when + dur;
    const amp = AC.createGain(); amp.gain.value = 0;
    const oscs = [];
    const osc = (type, fr, dest, gain) => { const o = AC.createOscillator(); o.type = type; o.frequency.value = fr; let d = dest; if (gain != null) { const gg = AC.createGain(); gg.gain.value = gain; o.connect(gg); gg.connect(dest); } else o.connect(dest); oscs.push(o); return o; };
    let rel = 0.1, send = 0.25;
    const A = amp.gain;
    if (kind === 'arp') {
      const lp = AC.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 3; lp.connect(amp);
      lp.frequency.setValueAtTime(Math.min(9000, f * 9), when); lp.frequency.exponentialRampToValueAtTime(Math.max(300, f * 1.6), when + 0.22);
      osc('sawtooth', f, lp); osc('square', f * 1.003, lp, 0.35);
      A.setValueAtTime(0, when); A.linearRampToValueAtTime(g, when + 0.003); A.setTargetAtTime(g * 0.25, when + 0.01, 0.12);
      rel = 0.09; send = 0.35;
    } else if (kind === 'line') {
      const lp = AC.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.min(7000, f * 6); lp.connect(amp);
      osc('triangle', f, lp); osc('sine', f * 2, lp, 0.18);
      const vib = AC.createOscillator(), vg = AC.createGain(); vib.frequency.value = 5.2; vg.gain.setValueAtTime(0, when); vg.gain.linearRampToValueAtTime(f * 0.004, when + 0.4); vib.connect(vg); vg.connect(oscs[0].frequency); oscs.push(vib);
      A.setValueAtTime(0, when); A.linearRampToValueAtTime(g * 1.1, when + 0.01); A.setTargetAtTime(g * 0.75, when + 0.02, 0.2);
      rel = 0.12; send = 0.3;
    } else if (kind === 'bass') {
      const lp = AC.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 1.5; lp.connect(amp);
      lp.frequency.setValueAtTime(f * 7 + 200, when); lp.frequency.exponentialRampToValueAtTime(f * 2.2 + 80, when + 0.18);
      osc('sawtooth', f, lp, 0.7); osc('sine', f, amp, 1.1);
      A.setValueAtTime(0, when); A.linearRampToValueAtTime(g * 1.4, when + 0.005); A.setTargetAtTime(g * 0.9, when + 0.02, 0.3);
      rel = 0.06; send = 0.05;
    } else if (kind === 'comp') {
      const car = osc('sine', f, amp), mod = AC.createOscillator(), mg = AC.createGain();
      mod.frequency.value = f; mg.gain.setValueAtTime(f * 2.2, when); mg.gain.exponentialRampToValueAtTime(f * 0.15 + 1, when + 0.6);
      mod.connect(mg); mg.connect(car.frequency); oscs.push(mod);
      A.setValueAtTime(0, when); A.linearRampToValueAtTime(g * 0.8, when + 0.004); A.setTargetAtTime(g * 0.3, when + 0.01, 0.5);
      rel = 0.14; send = 0.3;
    } else if (kind === 'pad') {
      const lp = AC.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.min(2400, 500 + f * 2); lp.connect(amp);
      osc('sawtooth', f * 0.996, lp, 0.5); osc('sawtooth', f * 1.004, lp, 0.5); osc('triangle', f / 2, lp, 0.4);
      A.setValueAtTime(0, when); A.linearRampToValueAtTime(g * 0.6, when + Math.min(0.35, dur * 0.4));
      rel = 0.45; send = 0.6;
    } else if (kind === 'echo') {
      osc('sine', f, amp); osc('sine', f * 2, amp, 0.3); osc('sine', f * 3.01, amp, 0.08);
      A.setValueAtTime(0, when); A.linearRampToValueAtTime(g * 1.1, when + 0.004); A.setTargetAtTime(g * 0.2, when + 0.01, 0.35);
      rel = 0.12; send = 0.45;
    } else {                                   // the clip: a soft electric piano under everything
      const lp = AC.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.min(3000, f * 4); lp.connect(amp);
      osc('triangle', f, lp); osc('sine', f * 2, lp, 0.12);
      A.setValueAtTime(0, when); A.linearRampToValueAtTime(g * 0.6, when + 0.006); A.setTargetAtTime(g * 0.2, when + 0.02, 0.6);
      rel = 0.12; send = 0.3;
    }
    A.setTargetAtTime(0, end, rel / 3);
    amp.connect(master);
    const s = AC.createGain(); s.gain.value = send; amp.connect(s); s.connect(verbIn);
    const stopAt = end + rel * 2 + 0.05;
    for (const o of oscs) { o.start(when); o.stop(stopAt); }
    const v = { when, stopAt, amp, oscs };
    voices.push(v);
    oscs[0].onended = () => { const i = voices.indexOf(v); if (i >= 0) voices.splice(i, 1); try { amp.disconnect(); s.disconnect(); } catch (e) { } };
  }
  function hush() {
    if (!AC) return;
    const now = AC.currentTime;
    for (const v of voices.slice()) {
      try {
        if (v.when > now) { v.oscs.forEach(o => { try { o.stop(); } catch (e) { } }); v.amp.disconnect(); }
        else { v.amp.gain.cancelScheduledValues(now); v.amp.gain.setTargetAtTime(0, now, 0.02); v.oscs.forEach(o => { try { o.stop(now + 0.15); } catch (e) { } }); }
      } catch (e) { }
    }
  }

  // MIDI port and trapdoor targets
  let access = null, port = null;
  async function useMidi() {
    if (!navigator.requestMIDIAccess) { status('No Web MIDI in this browser. Use Chrome or Edge.', true); return false; }
    try { access = await navigator.requestMIDIAccess(); } catch (e) { status('MIDI was blocked. Allow it from the icon in the address bar.', true); return false; }
    access.onstatechange = () => fillSound();
    fillSound(); return true;
  }
  function fillSound() {
    const s = $('sound'), keep = S.sound;
    s.textContent = '';
    s.append(h('option', { value: 'kippa', text: 'kippa (here)' }), h('option', { value: 'trapdoor', text: 'trapdoor tab' }));
    if (access) for (const o of access.outputs.values()) s.append(h('option', { value: 'midi:' + o.id, text: o.name }));
    else s.append(h('option', { value: 'askmidi', text: 'MIDI port…' }));
    s.value = [...s.options].some(o => o.value === keep) ? keep : 'kippa';
    S.sound = s.value;
    port = S.sound.startsWith('midi:') && access ? access.outputs.get(S.sound.slice(5)) : null;
  }
  function sendNote(kind, L, when, n, v, dur) {
    if (S.sound === 'kippa') { voice(kind, when, n, v, dur); return; }
    const ch = L ? chanOf(L) : 15;
    const ms = Math.max(0, (when - AC.currentTime) * 1000), lenMs = Math.max(20, dur * 1000);
    if (S.sound === 'trapdoor' && window.trapdoor) window.trapdoor.note(n, v, Math.round(lenMs), { delay: Math.round(ms), ch: ch + 1 });
    else if (port) { const t0 = performance.now() + ms; port.send([0x90 | ch, n, v], t0); port.send([0x80 | ch, n, 0], t0 + lenMs); }
  }

  // ---------- playing ----------
  const PL = { on: false, anchorT: 0, anchorB: 0, cursor: 0, from: 0, timer: 0, raf: 0 };
  const spb = () => 60 / clipBpm();
  const playBeat = () => PL.anchorB + (AC.currentTime - PL.anchorT) / spb();
  function play(from) {
    if (!S.A) return;
    audio();
    PL.on = true; PL.anchorT = AC.currentTime + 0.06; PL.anchorB = from != null ? from : PL.from; PL.cursor = PL.anchorB;
    clearInterval(PL.timer); PL.timer = setInterval(tick, 25); tick();
    $('play').textContent = '■ Stop'; $('play').classList.remove('go'); $('play').classList.add('on');
    const loop = () => { if (!PL.on) return; drawFrame(); follow(); PL.raf = requestAnimationFrame(loop); };
    cancelAnimationFrame(PL.raf); PL.raf = requestAnimationFrame(loop);
  }
  function stop() {
    if (!PL.on) { drawFrame(); return; }
    PL.on = false; clearInterval(PL.timer); cancelAnimationFrame(PL.raf); hush();
    if (port) for (let c = 0; c < 16; c++) port.send([0xB0 | c, 123, 0]);
    $('play').textContent = '▶ Play'; $('play').classList.add('go'); $('play').classList.remove('on');
    drawFrame();
  }
  function seek(b) {
    PL.from = Math.floor(b / S.A.bar + 0.0001) * S.A.bar;
    if (PL.on) { hush(); PL.anchorT = AC.currentTime + 0.05; PL.anchorB = PL.from; PL.cursor = PL.from; }
    drawFrame();
  }
  function follow() {                               // keep the playhead in view on long clips
    const wrap = $('rollwrap'); if (wrap.scrollWidth <= wrap.clientWidth) return;
    const x = xOf(PL.on ? mod(playBeat()) : 0);
    if (x < wrap.scrollLeft + 40 || x > wrap.scrollLeft + wrap.clientWidth - 40) wrap.scrollLeft = x - 60;
  }
  const mod = b => S.loop ? ((b % S.A.len) + S.A.len) % S.A.len : b;
  function tick() {
    if (!PL.on) return;
    const A = S.A, ahead = S.sound === 'kippa' ? 0.12 : 0.22;
    const horizon = PL.anchorB + (AC.currentTime + ahead - PL.anchorT) / spb();
    const parts = audible().map(L => [L, S.out.get(L.id) || []]);
    if (S.hear) parts.push([null, A.notes]);
    while (PL.cursor < horizon - EPS) {
      const lap = Math.floor(PL.cursor / A.len + EPS), base = lap * A.len;
      if (!S.loop && lap > 0) { stop(); PL.from = 0; drawFrame(); return; }
      const a = PL.cursor - base, b = Math.min(A.len, horizon - base);
      for (const [L, ns] of parts) for (const n of ns) {
        if (n.t < a - EPS || n.t >= b - EPS) continue;
        const when = PL.anchorT + (base + n.t - PL.anchorB) * spb();
        if (when < AC.currentTime - 0.01) continue;
        const kind = L ? L.role : 'clip';
        sendNote(kind, L, when, n.n, L ? n.v : Math.round(n.v * 0.8), n.d * spb());
      }
      PL.cursor = base + b;
    }
  }

  // ---------- download ----------
  const safe = s => String(s || 'clip').normalize('NFKD').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'clip';
  function download(which) {
    if (!S.A) return;
    const list = which || S.layers.filter(L => L.on);
    const tracks = [];
    if (S.withClip && !which) {
      for (const t of S.clip.tracks) {
        const ns = S.clip.notes.filter(n => n.tr === t.index);
        if (!ns.length) continue;
        const ch = t.channels[0] || 0;
        tracks.push({ name: t.name || 'clip', ch, program: t.program, notes: ns });
      }
    }
    const label = L => G.ROLES[L.role].label + ' ' + (S.layers.indexOf(L) + 1);
    if (S.merge && !which) tracks.push({ name: 'kippa', ch: 0, notes: [].concat(...list.map(L => S.out.get(L.id) || [])) });
    else for (const L of list) tracks.push({ name: label(L), ch: chanOf(L), notes: S.out.get(L.id) || [] });
    const notes = tracks.reduce((s, t) => s + t.notes.length, 0);
    if (!notes) { status('Nothing to download: switch a part on', true); return; }
    const tempos = S.bpm ? [{ t: 0, bpm: S.bpm }] : (S.clip.tempos.length ? S.clip.tempos : [{ t: 0, bpm: 120 }]);
    const bytes = M.write({ name: 'kippa ' + S.clipName, ppq: 480, tempos, timesig: S.A.ts, tracks });
    const file = 'kippa-' + safe(S.clipName) + (which && which.length === 1 ? '-' + safe(label(which[0])) : '') + '.mid';
    const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/midi' }));
    const a = h('a', { href: url, download: file }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status('Saved ' + file + ' · ' + notes + ' notes');
  }

  // ---------- trapdoor takes ----------
  async function listTakes() {
    try {
      if (!window.indexedDB || !indexedDB.databases) return [];
      const dbs = await indexedDB.databases();
      if (!dbs.some(d => d.name === 'trapdoor')) return [];          // never create trapdoor's database from here
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('trapdoor');
        r.onupgradeneeded = () => { try { r.result.createObjectStore('takes', { keyPath: 'id' }); } catch (e) { } };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      if (!db.objectStoreNames.contains('takes')) { db.close(); return []; }
      const all = await new Promise((res, rej) => { const q = db.transaction('takes').objectStore('takes').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      db.close();
      return (all || []).filter(r => r && r.bytes).sort((a, b) => b.created - a.created);
    } catch (e) { return []; }
  }
  async function fillTakes() {
    const takes = await listTakes(), s = $('takes');
    s.hidden = !takes.length;
    if (!takes.length) return;
    s.textContent = '';
    s.append(h('option', { value: '', text: 'From trapdoor…' }));
    takes.forEach((t, i) => {
      const d = new Date(t.created);
      s.append(h('option', { value: i, text: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) + ' · ' + (t.notes || '?') + ' notes' }));
    });
    s.onchange = () => {
      const t = takes[+s.value]; s.value = '';
      if (t) loadBytes(t.bytes instanceof Uint8Array ? t.bytes : new Uint8Array(t.bytes), t.file || 'trapdoor take');
    };
  }

  // ---------- wiring ----------
  function init() {
    // keys
    const kt = $('keyT');
    kt.append(h('option', { value: 'auto', text: 'found' }));
    for (let i = 0; i < 12; i++) kt.append(h('option', { value: i, text: T.pcName(i, { tonic: [1, 3, 6, 8, 10].includes(i) ? 3 : 0, mode: 'major' }) }));
    opts($('keyM'), Object.fromEntries(Object.entries(T.SCALES).map(([k, v]) => [k, v.name])));
    const restored = restore();
    if (!restored) { S.layers = [G.newLayer('arp'), G.newLayer('bass')]; S.sel = S.layers[0].id; }
    if (!selLayer() && S.layers[0]) S.sel = S.layers[0].id;
    kt.value = S.keyT; $('keyM').value = S.keyM; $('harm').value = S.harm;
    $('loop').checked = S.loop; $('hear').checked = S.hear; $('vol').value = S.vol;
    $('merge').value = S.merge ? '1' : '0'; $('withclip').checked = S.withClip;
    fillSound();

    kt.onchange = () => { S.keyT = kt.value; if (S.keyT !== 'auto') S.keyM = $('keyM').value; analyze(); };
    $('keyM').onchange = () => { S.keyM = $('keyM').value; analyze(); };
    $('harm').onchange = () => { S.harm = $('harm').value; analyze(); };
    $('bpm').onchange = () => {
      const v = clamp(+$('bpm').value || 120, 30, 300);
      const orig = S.clip && S.clip.tempos[0] ? Math.round(S.clip.tempos[0].bpm * 100) / 100 : 120;
      if (PL.on) { const b = playBeat(); S.bpm = Math.abs(v - orig) < 0.01 ? null : v; PL.anchorT = AC.currentTime; PL.anchorB = b; }
      else S.bpm = Math.abs(v - orig) < 0.01 ? null : v;
      $('bpm').value = clipBpm(); save();
    };
    $('loop').onchange = e => { S.loop = e.target.checked; save(); };
    $('hear').onchange = e => { S.hear = e.target.checked; drawStatic(); drawFrame(); save(); };
    $('vol').oninput = e => { S.vol = +e.target.value; if (master) master.gain.setTargetAtTime(S.vol, AC.currentTime, 0.02); save(); };
    $('merge').onchange = e => { S.merge = e.target.value === '1'; save(); };
    $('withclip').onchange = e => { S.withClip = e.target.checked; save(); };
    $('sound').onchange = async e => {
      const v = e.target.value;
      if (v === 'askmidi') { if (!(await useMidi())) { S.sound = 'kippa'; fillSound(); } else { const first = access && [...access.outputs.values()][0]; S.sound = first ? 'midi:' + first.id : 'kippa'; fillSound(); if (!first) status('No MIDI ports. Make one first (see trapdoor\u2019s setup).', true); } return; }
      hush(); S.sound = v; fillSound(); save();
      if (v === 'trapdoor') {
        const st = window.trapdoor ? await window.trapdoor.ping() : null;
        status(st ? 'Playing through trapdoor' + (st.output ? ' → ' + st.output : '') : 'Open trapdoor in another tab first (same site)', !st);
      } else status('');
    };
    $('play').onclick = () => PL.on ? stop() : play();
    $('demo').onclick = () => { S.bpm = null; setClip(G.demo(), 'demo', null); stop(); };
    $('file').onchange = e => { loadFile(e.target.files[0]); e.target.value = ''; };
    $('dl').onclick = () => download();
    for (const r in G.ROLES) $('add').append(h('button', { class: 'sm', text: G.ROLES[r].label, onclick: () => addLayer(r) }));
    addEventListener('keydown', e => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey) return;
      const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON' || t.isContentEditable)) return;
      e.preventDefault(); PL.on ? stop() : play();
    });
    let depth = 0;
    addEventListener('dragenter', e => { if ([...(e.dataTransfer && e.dataTransfer.types || [])].includes('Files')) { depth++; document.body.classList.add('drop'); } });
    addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('drop'); } });
    addEventListener('dragover', e => e.preventDefault());
    addEventListener('drop', e => { e.preventDefault(); depth = 0; document.body.classList.remove('drop'); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) loadFile(f); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') fillTakes(); else saveNow(); });
    addEventListener('pagehide', saveNow);

    setup();
    renderLayers();
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem('kippa:clip') || 'null'); } catch (e) { }
    if (stored && stored.b64) {
      try { const bytes = fromB64(stored.b64), src = M.parse(bytes); S.clip = src; S.clipName = stored.name; $('clipname').textContent = stored.name; renderTracks(); analyze(); }
      catch (e) { setClip(G.demo(), 'demo', null); }
    } else setClip(G.demo(), 'demo', null);
    fillTakes();
  }
  window.kippa = { S, regen, download, play, stop, get audio() { return { AC, master, voices }; } };
  init();
})();
