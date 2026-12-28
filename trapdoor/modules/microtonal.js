// Microtonal — reworks what the Guitar card plays, after the way Angine de Poitrine build songs.
// Turn on “Send to Microtonal” on the Guitar card, press Play, and play a phrase.
//
// What it borrows from them:
// • 24 equal steps to the octave: quarter tones of 50 cents. The harmony stays ordinary, but its
//   root can sit a quarter tone off. Here that's “root drift”: the whole band moves by quarter tones.
// • “Cubist” approaches: Khn's word for running up to a note in quarter-tone steps, twice as long as
//   a chromatic approach. Here they lead into the strong beats of the meter.
// • Notes doubled an octave apart give “friction”. Here the octave double is a quarter tone sharp.
//   Riffs are doubled in thirds. Here the thirds are neutral (350 cents, between minor and major).
// • RC-600 looping: bass line first, then doubles and harmony. Layers are only added or muted, and
//   loops are cleared for a new idea. Here a phrase becomes a loop after a bar of silence, and layers
//   enter one per cycle, hold, drop, and build again.
// • Odd meters grouped 2+2+3 and played square. A four-square bass over 7/8 lines up again every
//   4 bars (14 beats), as in “Fabienk”. A polymeter echo drifts against the loop and realigns.
//
// MIDI only has the 12 normal notes, so quarter tones go out as pitch bend: on one synth (the whole
// sound shifts together), on two channels (the second tuned +¼), or as MPE (one channel per note).
trapdoor.module('Microtonal', ctx => {
  const { ui, midi, every, on, log } = ctx;

  const css = document.createElement('style');
  css.textContent = `
    .mt-st{flex:1 1 100%;font:12px/1.5 'Roboto Mono',monospace;color:var(--mute);margin:2px 0}
    .mt-st b{color:var(--ink);font-weight:500}
    .mt-rows{flex:1 1 100%;display:flex;flex-direction:column;gap:3px}
    .mt-tr{display:flex;gap:1px;height:12px}
    .mt-tr i{flex:1;background:#ececec;min-width:1px}
    .mt-tr i.g{background:#cfcfcf} .mt-tr i.n{background:var(--ink)} .mt-tr i.now{background:var(--red)}
    .mt-h{flex:1 1 100%;margin:8px 0 -2px;font-size:11px;color:var(--mute);text-transform:uppercase;letter-spacing:.1em}`;
  document.head.append(css);
  const head = t => { const h = document.createElement('div'); h.className = 'mt-h'; h.textContent = t; ui.el.append(h); };

  // ---------- controls ----------
  const METERS = [['2,2,3', '7/8 · 2+2+3'], ['3,2', '5/8 · 3+2'], ['3,3,3,3', '12/8 · 3+3+3+3'],
    ['3,3,2,2', '10/8 · 3+3+2+2'], ['2,2,3,2,2,3,3', '17/8 · 2+2+3+2+2+3+3'], ['2,2,2,2', '4/4']];
  const status = document.createElement('div'); status.className = 'mt-st'; ui.el.append(status);
  const rows = document.createElement('div'); rows.className = 'mt-rows'; ui.el.append(rows);
  ui.button('Demo riff', demo);
  ui.button('Loop now', () => capture(true, null));
  ui.button('Clear', clearAll);
  ui.button('Test ¼', testQuarter);

  head('Loop');
  const meterSel = ui.select('Meter', METERS, '2,2,3', clearAll);
  const barsSel = ui.select('Length', [['0', 'auto'], ['1', '1 bar'], ['2', '2 bars'], ['4', '4 bars']], '0');
  const click = ui.toggle('Click', true, on => { if (on) audio(); });
  const modeSel = ui.select('New phrase', [['replace', 'replaces the loop'], ['stack', 'stacks, up to 3']], 'replace');
  head('Layers');
  const arrSel = ui.select('Arrangement', [['build', 'build and drop'], ['all', 'all on']], 'build', () => paint());
  const driftSel = ui.select('Root drift', [['wobble', 'wobble ±¼'], ['climb', 'climb in ¼s'], ['still', 'still']], 'wobble');
  const bassSel = ui.select('Bass feel', [['groups', 'with the meter'], ['square', 'four-square over it']], 'groups');
  const L = {
    bass: ui.toggle('Bass', true),
    cubist: ui.toggle('Cubist approaches', true),
    friction: ui.toggle('Octave ¼ friction', true),
    thirds: ui.toggle('Neutral thirds', false),
    echo: ui.toggle('Polymeter echo', true),
  };
  const ORDER = ['bass', 'cubist', 'friction', 'thirds', 'echo'];   // the order layers enter in a build
  head('Quarter tones');
  const outSel = ui.select('Send as', [['bend', 'pitch bend · one synth'], ['two', 'two channels · ch, ch+1 at +¼'], ['mpe', 'MPE · ch 2–16']], 'bend', resetBends);
  const rangeSel = ui.select('Bend range', [['2', '±2'], ['12', '±12'], ['24', '±24'], ['48', '±48']], '2', resetBends);
  ui.text('Turn on “Send to Microtonal” on the Guitar card and press Play. The click marks this meter’s beat groups, with the bar’s first beat higher. Play a phrase, then stop: after a bar of silence it becomes a loop in this meter, and the layers build on it one per cycle. Play again to replace it or stack another.');
  ui.text('“Test ¼” plays C, C a quarter tone up, then C#. If the middle note sounds the same as one of the others, the synth is ignoring pitch bend, so you’ll hear the loops and layers but not the quarter tones.');

  // ---------- helpers ----------
  const groups = () => meterSel.value.split(',').map(Number);           // in eighths
  const barLen = () => groups().reduce((a, b) => a + b, 0) * 2;         // in sixteenths
  const groupStarts = () => { const s = []; let p = 0; for (const g of groups()) { s.push(p); p += g * 2; } return s; };
  const meterName = () => METERS.find(m => m[0] === meterSel.value)[1];
  const stepMs = () => 60000 / midi.bpm / 4;
  const stepAt = t => ctx.beatAt(t) * 4;                                  // song position in sixteenths
  const frac = p => ((p % 1) + 1) % 1 >= 0.25 ? 0.5 : 0;                // on a key, or a quarter tone above one
  const vel = v => Math.max(1, Math.min(127, Math.round(v)));
  const range = () => +rangeSel.value;
  const chA = () => midi.ch, chB = () => midi.ch % 16 + 1;
  const toBass = p => { while (p >= 48) p -= 12; while (p < 36) p += 12; return p; };
  const DRIFTS = { still: [0], wobble: [0, 0.5, 0, -0.5], climb: [0, 0.5, 1, 1.5, 2, 1.5, 1, 0.5] };
  const cents = d => (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(Math.round(d * 100)) + '¢';

  let hist = [];          // guitar notes heard since Play: { id, on, off, notes, v } in sixteenths
  let held = new Map();   // guitar note id → what we started for it live
  let tracks = [];        // loops; tracks[0] is the master that sets cycles, drift and the build
  let lastOff = -1e9, capFrom = -1e9, curBend = 0, bendsSent = false;
  const chanEnd = new Array(17).fill(0);

  // ---------- the click: played by this page, not sent to Soundtrap, so it's never recorded ----------
  let actx = null;
  function audio() { if (!actx) { try { actx = new AudioContext(); } catch { return null; } } actx.resume().catch(() => {}); return actx; }
  function tock(time, accent) {
    if (!click.value || !actx || actx.state !== 'running') return;
    const t = actx.currentTime + Math.max(0, (time - performance.now()) / 1000);
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(accent ? 0.22 : 0.1, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
    o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.05);
  }

  // ---------- output ----------
  function resetBends() {
    const mode = outSel.value, r = range();
    const chans = mode === 'mpe' ? Array.from({ length: 15 }, (_, i) => i + 2) : mode === 'two' ? [chA(), chB()] : [chA()];
    for (const c of chans) {      // set the bend range (RPN 0) where the synth listens for it, then centre
      [[101, 0], [100, 0], [6, r], [38, 0], [101, 127], [100, 127]].forEach(([n, v]) => midi.cc(n, v, { ch: c }));
      midi.bend(0, { ch: c });
    }
    if (mode === 'two') midi.bend(0.5 / r, { ch: chB() });
    curBend = 0; bendsSent = true;
  }
  function nextChan(end) {         // MPE: the channel whose last note ended longest ago
    let best = 2;
    for (let c = 3; c <= 16; c++) if (chanEnd[c] < chanEnd[best]) best = c;
    chanEnd[best] = end;
    return best;
  }
  function voice(p, end) {         // where a 24-EDO pitch goes: { ch, n, bend? }
    const mode = outSel.value;
    if (mode === 'two') { const q = frac(p); return { ch: q ? chB() : chA(), n: Math.round(p - q) }; }
    if (mode === 'mpe') { const n = Math.round(p); return { ch: nextChan(end), n, bend: p - n }; }
    return { ch: chA(), n: Math.round(p - curBend) };
  }
  function setBend(b, at) { if (b !== curBend) { curBend = b; midi.bend(b / range(), { ch: chA(), at }); } }
  function startNote(p, v) {       // live: on now, off when the guitar note ends
    if (!bendsSent) resetBends();
    const o = voice(p, performance.now() + 60000);
    if (o.n < 0 || o.n > 127) return null;
    if (o.bend != null) midi.bend(o.bend / range(), { ch: o.ch });
    midi.noteOn(o.n, vel(v), { ch: o.ch });
    return o;
  }
  function sched(p, v, ms, at) {   // a timed note
    if (!bendsSent) resetBends();
    const o = voice(p, at + ms);
    if (o.n < 0 || o.n > 127) return;
    if (o.bend != null) midi.bend(o.bend / range(), { ch: o.ch, at });
    midi.note(o.n, vel(v), ms, { ch: o.ch, at });
  }

  // ---------- arrangement ----------
  function drift() {
    const m = tracks[0];
    if (!m || !ctx.playing) return 0;
    const seq = DRIFTS[driftSel.value];
    return seq[m.cycle % seq.length];
  }
  function active(cycle) {         // which layers play in this cycle of the master loop
    const on = ORDER.filter(k => L[k].value);
    if (arrSel.value === 'all') return new Set(on);
    const n = on.length, c = cycle % (n + 3);
    if (c <= n) return new Set(on.slice(0, c));               // build: one more layer each cycle
    if (c === n + 1) return new Set(on);                      // hold it all one more cycle
    return new Set(on.includes('bass') ? ['bass'] : []);      // drop to the bass, then build again
  }

  // ---------- live notes from the guitar ----------
  function live(notes, v) {
    const d = drift(), top = Math.max(...notes), outs = [];
    if (outSel.value === 'bend' && !held.size && !tracks.length) setBend(frac(notes[0] + d));
    const add = (p, vv) => { const o = startNote(p + d, vv); if (o) outs.push(o); };
    notes.forEach(n => add(n, v));
    if (L.friction.value) add(top + 12.5, v * 0.65);
    if (L.thirds.value) add(top + 3.5, v * 0.7);
    return outs;
  }
  on('guitar', m => {
    if (!ctx.enabled) return false;
    if (m.t === 'on') {
      held.set(m.id, live(m.notes, m.v));
      if (ctx.playing) hist.push({ id: m.id, on: stepAt(m.at), off: null, notes: m.notes.slice(), v: m.v });
    } else if (m.t === 'off') {
      for (const o of held.get(m.id) || []) { midi.noteOff(o.n, { ch: o.ch }); if (outSel.value === 'mpe') chanEnd[o.ch] = performance.now(); }
      held.delete(m.id);
      const h = hist.find(x => x.id === m.id);
      if (h && ctx.playing) { h.off = stepAt(performance.now()); lastOff = h.off; }
    }
    paint();
    return true;
  });

  // ---------- capture a phrase into a loop ----------
  function capture(force, S) {        // S: the sixteenth the clock is about to play, when called from it
    if (!ctx.playing) return;
    const now = stepAt(performance.now());
    if (force) hist.forEach(h => { if (h.off == null) h.off = now; });
    const ph = hist.filter(h => h.on >= capFrom && h.off != null);
    if (!ph.length) return;
    const B = barLen();
    const first = Math.min(...ph.map(h => h.on)), last = Math.max(...ph.map(h => h.on));
    const startBar = Math.floor((first + 2) / B);             // a pickup just before a bar line counts as that bar
    const endBar = Math.max(startBar, Math.floor(last / B));
    const span = endBar - startBar + 1, fixed = +barsSel.value;
    const bars = fixed || [1, 2, 4, 8].find(x => x >= span) || 8;
    const s0 = (fixed && span > bars ? endBar - bars + 1 : startBar) * B, len = bars * B;
    const ev = ph.filter(h => h.on >= s0 - 2 && h.on < s0 + len)
      .map(h => ({ pos: ((Math.round(h.on - s0) % len) + len) % len, len: Math.max(1, Math.round(h.off - h.on)), notes: h.notes, v: h.v }))
      .sort((a, b) => a.pos - b.pos);
    capFrom = now;
    hist = hist.filter(h => h.off == null);
    if (!ev.length) return;
    ev.forEach((e, i) => {         // a note rings until the next one at most
      const nx = ev[(i + 1) % ev.length];
      e.len = Math.min(e.len, ((nx.pos - e.pos + len - 1) % len) + 1);
    });
    // start at the next bar line the clock hasn't scheduled yet (it schedules ~120 ms ahead)
    const from = S != null ? S : stepAt(performance.now() + 150);
    const tr = build(ev, len, bars, Math.ceil(from / B - 1e-9) * B);
    if (modeSel.value === 'stack' && tracks.length) { tracks.push(tr); if (tracks.length > 3) tracks.splice(1, 1); }
    else tracks = [tr];
    log(`looped ${bars} bar${bars > 1 ? 's' : ''} of ${meterName()}, ${ev.length} notes`);
    paint(true);
  }

  function build(ev, len, bars, start) {
    const B = barLen(), gs = groupStarts();
    const put = (map, pos, x) => { if (!map.has(pos)) map.set(pos, []); map.get(pos).push(x); };
    const byPos = new Map();
    ev.forEach(e => put(byPos, e.pos, e));
    // the lowest note sounding at each step, for the bass (wrapping round the loop)
    const low = new Array(len);
    let cur = Math.min(...ev[ev.length - 1].notes);
    for (let p = 0; p < len; p++) { const here = byPos.get(p); if (here) cur = Math.min(...here.flatMap(e => e.notes)); low[p] = cur; }
    // cubist approaches: quarter-tone steps into each note that lands on the start of a beat group,
    // coming from the side of the note before it, in the empty sixteenths before it (up to three)
    const cub = new Map();
    let targets = ev.filter(e => gs.includes(e.pos % B));
    if (!targets.length) targets = [ev[0]];
    for (const e of targets) {
      const i = ev.indexOf(e), prev = ev[(i - 1 + ev.length) % ev.length];
      const gap = ((e.pos - prev.pos + len) % len) || len;
      const k = Math.min(3, gap - 1);
      if (k < 1) continue;
      const T = Math.max(...e.notes), P = Math.max(...prev.notes), dir = P > T + 0.25 ? 1 : -1;
      for (let j = k; j >= 1; j--) put(cub, (e.pos - j + len) % len, { p: T + dir * 0.5 * j, v: e.v * 0.6 });
    }
    // the echo replays the phrase one eighth short per bar, so it drifts and realigns
    return { len, bars, start, cycle: 0, pos: 0, ev, byPos, low, cub, echoLen: Math.max(4, len - 2 * bars), row: null };
  }

  // ---------- playing the loops: every sixteenth ----------
  every(0.25, (time, S) => {
    { const bp = S % barLen(); if (groupStarts().includes(bp)) tock(time, bp === 0); }
    if (!held.size && S - lastOff >= barLen() && hist.some(h => h.on >= capFrom)) capture(false, S);
    if (!tracks.length) return;
    for (const tr of tracks) if (S >= tr.start) { const rel = S - tr.start; tr.cycle = Math.floor(rel / tr.len); tr.pos = rel % tr.len; }
    const m = tracks[0];
    if (S < m.start) return;
    const act = active(m.cycle), d = drift(), B = barLen(), G = groups(), gs = groupStarts();
    const evs = [];                // { p, v, len (sixteenths), pri } — lower pri wins the bend on one synth
    for (const tr of tracks) {
      if (S < tr.start) continue;
      const pos = tr.pos, rel = S - tr.start;
      for (const e of tr.byPos.get(pos) || []) {
        e.notes.forEach(n => evs.push({ p: n, v: e.v, len: e.len, pri: 0 }));
        const top = Math.max(...e.notes);
        if (act.has('friction')) evs.push({ p: top + 12.5, v: e.v * 0.65, len: e.len, pri: 3 });
        if (act.has('thirds')) evs.push({ p: top + 3.5, v: e.v * 0.7, len: e.len, pri: 2 });
      }
      if (act.has('cubist')) for (const c of tr.cub.get(pos) || []) evs.push({ p: c.p, v: c.v, len: 1, pri: 1 });
      if (act.has('echo')) {
        const ep = rel % tr.echoLen;
        for (const e of tr.byPos.get(ep) || []) e.notes.forEach(n => evs.push({ p: n, v: e.v * 0.45, len: Math.min(e.len, 2), pri: 5 }));
      }
      if (act.has('bass') && tr === m) {
        const bp = pos % B;
        let steps = 0;
        if (bassSel.value === 'square') { if (rel % 8 === 0) steps = 7; }
        else { const gi = gs.indexOf(bp); if (gi >= 0) steps = G[gi] * 2 - 1; }
        if (steps) evs.push({ p: toBass(tr.low[pos]), v: bp === 0 ? 112 : 96, len: steps, pri: 4 });
      }
    }
    if (m.pos === 0) {
      setTimeout(paint, Math.max(0, time - performance.now()));
      // re-send the tuning each cycle, in case Panic (or anything else) reset the pitch bend
      if (outSel.value === 'two') midi.bend(0.5 / range(), { ch: chB(), at: time });
      if (outSel.value === 'bend') midi.bend(curBend / range(), { ch: chA(), at: time });
    }
    flash(time);
    if (!evs.length) return;
    evs.forEach(e => { e.p += d; });
    if (outSel.value === 'bend') setBend(frac(evs.reduce((a, b) => (b.pri < a.pri ? b : a)).p), time);
    const ms = stepMs();
    evs.forEach(e => sched(e.p, e.v, Math.max(30, e.len * ms * 0.92), time));
  });

  // ---------- buttons ----------
  function clearAll() { tracks = []; hist = []; capFrom = ctx.playing ? stepAt(performance.now()) : -1e9; paint(true); }
  function demo() {                // a riff around E, shaped to the meter: as if you'd played it
    if (click.value) audio();
    if (!ctx.playing) ctx.start();
    const B = barLen(), G = groups(), gs = groupStarts();
    const s0 = Math.ceil((stepAt(performance.now()) + 1) / B) * B;
    const line = [64, 66, 68, 71, 69, 68, 66, 63, 64, 71, 69, 66];
    const notes = [];
    let k = 0;
    for (let bar = 0; bar < 2; bar++) gs.forEach((g, gi) => {
      notes.push([s0 + bar * B + g, line[k++ % line.length], 2]);
      if (G[gi] >= 3) notes.push([s0 + bar * B + g + 3, line[k++ % line.length], 1]);
    });
    const ms = stepMs();
    notes.forEach(([s, p, len], i) => {
      hist.push({ id: 'demo' + i, on: s, off: s + len, notes: [p], v: 96 });
      sched(p, 96, len * ms * 0.9, ctx.timeAt(s / 4));
    });
    lastOff = Math.max(...notes.map(([s, , len]) => s + len));
    log('demo riff: 2 bars of ' + meterName());
    paint();
  }
  function testQuarter() {
    const now = performance.now() + 30, r = range();
    resetBends();
    const seq = [[60, 0], [60.5, 450], [61, 900]];
    if (outSel.value === 'bend') {
      seq.forEach(([p, dt]) => { const b = frac(p); midi.bend(b / r, { ch: chA(), at: now + dt }); midi.note(Math.round(p - b), 100, 380, { ch: chA(), at: now + dt }); });
      midi.bend(0, { ch: chA(), at: now + 1350 });
    } else seq.forEach(([p, dt]) => sched(p, 100, 380, now + dt));
    log('test: C4, C4 +¼, C#4');
  }

  // ---------- display ----------
  function paint(rebuild) {
    const m = tracks[0];
    if (!ctx.playing) status.innerHTML = `<b>${meterName()}</b> · press Play to loop` + (held.size ? ' · hearing the guitar' : '');
    else if (!m) status.innerHTML = `<b>${meterName()}</b> · ` + (hist.some(h => h.on >= capFrom) ? 'listening… stop for a bar to loop it' : 'play a phrase');
    else {
      const act = [...active(m.cycle)];
      status.innerHTML = `<b>${tracks.length} loop${tracks.length > 1 ? 's' : ''}</b> · ${m.bars} bar${m.bars > 1 ? 's' : ''} of ${meterName()} · cycle ${m.cycle + 1} · ` +
        `${act.length ? act.join(', ') : 'phrase only'} · root ${cents(drift())}`;
    }
    if (rebuild) {
      rows.innerHTML = '';
      const B = barLen();
      for (const tr of tracks) {
        const row = document.createElement('div'); row.className = 'mt-tr';
        for (let p = 0; p < tr.len; p++) { const i = document.createElement('i'); if (tr.byPos.has(p)) i.className = 'n'; else if (p % B === 0) i.className = 'g'; row.append(i); }
        rows.append(row); tr.row = row;
      }
    }
  }
  function flash(time) {
    if (document.hidden) return;
    const marks = tracks.map(tr => [tr.row, tr.pos]);
    setTimeout(() => marks.forEach(([row, pos]) => {
      if (!row) return;
      row.querySelector('.now')?.classList.remove('now');
      row.children[pos]?.classList.add('now');
    }), Math.max(0, time - performance.now()));
  }

  on('start', () => { if (click.value) audio(); hist = []; capFrom = -1e9; lastOff = -1e9; tracks.forEach(t => { t.start = 0; t.cycle = 0; t.pos = 0; }); resetBends(); paint(true); });
  on('stop', () => { tracks.forEach(t => t.row?.querySelector('.now')?.classList.remove('now')); paint(); });
  paint(true);
});
