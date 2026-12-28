// Arpeggiator — plays a chord one note at a time while Play is on.
// Drag the dot on the pad: up and down sets the root note, left and right sets the arpeggio's tempo.
// Near the red tick the tempo locks to the page BPM, so it stays in step with everything else.
trapdoor.module('Arpeggiator', ctx => {
  const { ui, midi, on, beatAt, timeAt } = ctx;
  const CHORDS = { maj: [0, 4, 7], min: [0, 3, 7], maj7: [0, 4, 7, 11], min7: [0, 3, 7, 10], sus2: [0, 2, 7], sus4: [0, 5, 7], dim: [0, 3, 6] };
  const LO = 36, HI = 72;            // pitch axis: C2 to C5
  const TMIN = 40, TMAX = 240;       // tempo axis, BPM
  const SNAP = 3;                    // within this many BPM of the page tempo, lock to it
  const LOOK = 120;                  // schedule this far ahead (ms), like the main clock
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  const css = document.createElement('style');
  css.textContent = `
    .arp-xy{flex:1 1 100%;display:grid;grid-template-columns:30px 1fr;grid-template-rows:auto 24px;user-select:none;-webkit-user-select:none}
    .arp-pad{position:relative;aspect-ratio:1;border:1.5px solid var(--ink);cursor:crosshair;touch-action:none;outline:none;overflow:hidden;
      background:linear-gradient(to right,var(--line) 1px,transparent 1px) 0 0/20% 100%,linear-gradient(to bottom,var(--line) 1px,transparent 1px) 0 0/100% 33.3333%}
    .arp-pad:focus-visible{box-shadow:0 0 0 2px #fff,0 0 0 4px var(--red)}
    .arp-pad i{position:absolute;background:var(--ink);pointer-events:none}
    .arp-pad .h{left:0;right:0;height:1px;margin-top:-.5px}
    .arp-pad .v{top:0;bottom:0;width:1px;margin-left:-.5px}
    .arp-pad b{position:absolute;width:16px;height:16px;margin:-8px 0 0 -8px;border-radius:50%;background:var(--red);pointer-events:none}
    .arp-pad.drag b{transform:scale(1.25)}
    .arp-ya,.arp-xa{position:relative;font:10px 'Roboto Mono',monospace;color:var(--mute)}
    .arp-ya u,.arp-xa u{position:absolute;border-radius:50%;background:#c9c9c9;width:3px;height:3px;margin:-1.5px 0 0 -1.5px}
    .arp-ya u.k,.arp-xa u.k{background:var(--ink);width:5px;height:5px;margin:-2.5px 0 0 -2.5px}
    .arp-xa u.pg{background:var(--red);width:7px;height:7px;margin:-3.5px 0 0 -3.5px}
    .arp-ya u{left:23px} .arp-xa u{top:7px}
    .arp-ya s{position:absolute;right:12px;transform:translateY(-50%);text-decoration:none}
    .arp-xa s{position:absolute;top:11px;transform:translateX(-50%);text-decoration:none}
    .arp-val{flex:1 1 100%;min-width:0;margin:-2px 0 4px 30px;font:500 12px/18px 'Roboto Mono',monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .arp-val span{color:var(--mute);font-weight:400}`;
  document.head.append(css);

  // ---------- the pad ----------
  const KEY = 'trapdoor:ui:Arpeggiator:Pad';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
  const oldRoot = (() => { try { return JSON.parse(localStorage.getItem('trapdoor:ui:Arpeggiator:Root')); } catch { return null; } })();
  const saved = load() || {};
  let note = clamp(Math.round(+saved.note || (oldRoot ? safeNote(oldRoot) : 57)), LO, HI);
  let bpm = clamp(Math.round(+saved.bpm || midi.bpm), TMIN, TMAX);
  let linked = saved.linked !== false;           // true: tempo is the page BPM
  function safeNote(n) { try { return midi.toNote(n); } catch { return 57; } }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ note, bpm, linked })); } catch {} };
  const tempo = () => linked ? midi.bpm : bpm;

  const el = (tag, cls, parent) => { const e = document.createElement(tag); if (cls) e.className = cls; parent && parent.append(e); return e; };
  const xy = el('div', 'arp-xy', ui.el);
  const ya = el('div', 'arp-ya', xy);
  const pad = el('div', 'arp-pad', xy);
  el('span', '', xy);
  const xa = el('div', 'arp-xa', xy);
  const hl = el('i', 'h', pad), vl = el('i', 'v', pad), dot = el('b', '', pad);
  const val = el('div', 'arp-val', ui.el);
  pad.tabIndex = 0;
  pad.title = 'Up/down: pitch · left/right: tempo (arrow keys work too; Shift for bigger steps)';

  const fy = n => (HI - n) / (HI - LO) * 100;                                   // % from top
  const fx = b => (clamp(b, TMIN, TMAX) - TMIN) / (TMAX - TMIN) * 100;         // % from left
  for (let n = LO; n <= HI; n++) {
    const u = el('u', n % 12 ? '' : 'k', ya); u.style.top = fy(n) + '%';
    if (n % 12 === 0) { const s = el('s', '', ya); s.textContent = midi.noteName(n); s.style.top = fy(n) + '%'; }
  }
  for (let b = TMIN; b <= TMAX; b += 20) {
    const u = el('u', b % 40 ? '' : 'k', xa); u.style.left = fx(b) + '%';
    if (b % 40 === 0) { const s = el('s', '', xa); s.textContent = b; s.style.left = fx(b) + '%'; }
  }
  const pageTick = el('u', 'pg', xa);
  pageTick.title = 'page BPM';

  let shown = '';
  function render() {
    const t = tempo(), key = note + '|' + t + '|' + linked + '|' + kind.value + '|' + midi.bpm;
    if (key === shown) return;
    shown = key;
    dot.style.top = hl.style.top = fy(note) + '%';
    dot.style.left = vl.style.left = fx(t) + '%';
    pageTick.style.left = fx(midi.bpm) + '%';
    pageTick.hidden = midi.bpm < TMIN || midi.bpm > TMAX;
    val.innerHTML = '';
    val.append(midi.noteName(note) + ' ' + kind.value + ' · ' + t + ' BPM');
    if (linked) { const s = el('span', '', val); s.textContent = ' (locked to page)'; }
    pad.setAttribute('aria-label', 'Arpeggiator pad: root ' + midi.noteName(note) + ', tempo ' + t + ' BPM');
  }

  function setFromPointer(e) {
    const r = pad.getBoundingClientRect();
    const x = clamp((e.clientX - r.left) / r.width, 0, 1), y = clamp((e.clientY - r.top) / r.height, 0, 1);
    note = Math.round(HI - y * (HI - LO));
    const raw = TMIN + x * (TMAX - TMIN);
    const near = Math.abs(raw - midi.bpm) <= SNAP && midi.bpm >= TMIN && midi.bpm <= TMAX;
    if (!near) bpm = Math.round(raw);
    setLinked(near);
    save(); render();
  }
  pad.addEventListener('pointerdown', e => {
    if (e.button) return;
    pad.setPointerCapture(e.pointerId); pad.classList.add('drag'); pad.focus({ preventScroll: true });
    setFromPointer(e); e.preventDefault();
  });
  pad.addEventListener('pointermove', e => { if (pad.hasPointerCapture(e.pointerId)) setFromPointer(e); });
  const end = () => pad.classList.remove('drag');
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  pad.addEventListener('keydown', e => {
    const big = e.shiftKey;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') note = clamp(note + (e.key === 'ArrowUp' ? 1 : -1) * (big ? 12 : 1), LO, HI);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const b = clamp(tempo() + (e.key === 'ArrowRight' ? 1 : -1) * (big ? 10 : 1), TMIN, TMAX);
      bpm = b; setLinked(b === midi.bpm);
    } else return;
    e.preventDefault(); e.stopPropagation(); save(); render();
  });

  // ---------- the other controls ----------
  const kind = ui.select('Chord', Object.keys(CHORDS), 'min7', render);
  const pattern = ui.select('Pattern', ['up', 'down', 'up-down', 'random'], 'up');
  const rate = ui.select('Rate', [['0.5', '1/8'], ['0.25', '1/16'], ['0.333333', '1/8 triplet']], '0.25', () => linked && regrid());
  const octs = ui.slider('Octaves', { min: 1, max: 4, value: 2 });
  const gate = ui.slider('Gate', { min: 0.1, max: 1, step: 0.05, value: 0.6 });
  const vel = ui.slider('Velocity', { min: 20, max: 127, value: 96 });

  function notes() {
    const out = [];
    for (let o = 0; o < octs.value; o++) for (const i of CHORDS[kind.value]) out.push(note + 12 * o + i);
    return out;
  }
  function step(time, n, stepMs) {
    const s = notes(), len = s.length;
    let i;
    if (pattern.value === 'down') i = len - 1 - (n % len);
    else if (pattern.value === 'up-down') { const p = Math.max(1, len * 2 - 2), k = n % p; i = k < len ? k : p - k; }
    else if (pattern.value === 'random') i = Math.floor(Math.random() * len);
    else i = n % len;
    midi.note(s[i], vel.value, stepMs * gate.value, { at: time });
  }

  // ---------- its own clock ----------
  // Unlocked, each step is one Rate at the pad's tempo after the last. Locked, steps sit on the
  // page's beat grid, the same as the main clock's, so they line up with Euclid and the rest.
  const beats = () => +rate.value;
  let n = 0, nextT = 0, lastT = -Infinity, gridBeat = 0;
  on('start', () => { n = 0; gridBeat = 0; nextT = timeAt(0); lastT = -Infinity; });

  function regrid() {           // move the next step onto the page grid, not too close to the last one
    const after = isFinite(lastT) ? lastT + 0.4 * beats() * 60000 / midi.bpm : nextT - 1;
    gridBeat = Math.ceil(beatAt(after) / beats() - 1e-6) * beats();
    nextT = timeAt(gridBeat);
  }
  function setLinked(v) {
    if (v === linked) return;
    linked = v;
    if (linked && ctx.playing) regrid();
  }

  function tick() {
    render();                                // follows the page BPM while locked
    if (!ctx.playing || !ctx.enabled) return;
    const now = performance.now(), horizon = now + LOOK;
    if (linked) nextT = timeAt(gridBeat);    // the page BPM may have changed
    if (nextT < now - 250) {                 // after a stall or being switched back on: skip, don't burst
      if (linked) { gridBeat = Math.ceil(beatAt(now) / beats() - 1e-6) * beats(); nextT = timeAt(gridBeat); }
      else { const ms = beats() * 60000 / bpm; nextT += Math.ceil((now - nextT) / ms) * ms; }
    }
    let guard = 64;
    while (nextT < horizon && guard--) {
      const ms = beats() * 60000 / tempo();
      step(nextT, n++, ms);
      lastT = nextT;
      if (linked) { gridBeat += beats(); nextT = timeAt(gridBeat); }
      else nextT += ms;
    }
  }
  try {
    const w = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 25)'], { type: 'text/javascript' })));
    w.onmessage = tick;
  } catch { setInterval(tick, 25); }

  render();
});
