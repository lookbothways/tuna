/* kippa/theory.js — keys, chords and chord scales. Pitch classes are 0–11 from C. */
(function (K) {
  'use strict';
  const mod = (x, m) => ((x % m) + m) % m;

  const SCALES = {
    major:      { name: 'major',            iv: [0, 2, 4, 5, 7, 9, 11] },
    minor:      { name: 'minor',            iv: [0, 2, 3, 5, 7, 8, 10] },
    dorian:     { name: 'Dorian',           iv: [0, 2, 3, 5, 7, 9, 10] },
    phrygian:   { name: 'Phrygian',         iv: [0, 1, 3, 5, 7, 8, 10] },
    lydian:     { name: 'Lydian',           iv: [0, 2, 4, 6, 7, 9, 11] },
    mixolydian: { name: 'Mixolydian',       iv: [0, 2, 4, 5, 7, 9, 10] },
    harmonic:   { name: 'harmonic minor',   iv: [0, 2, 3, 5, 7, 8, 11] },
    melodic:    { name: 'melodic minor',    iv: [0, 2, 3, 5, 7, 9, 11] },
    majpent:    { name: 'major pentatonic', iv: [0, 2, 4, 7, 9] },
    minpent:    { name: 'minor pentatonic', iv: [0, 3, 5, 7, 10] },
    blues:      { name: 'blues',            iv: [0, 3, 5, 6, 7, 10] }
  };

  const FLAT_KEYS = { major: [5, 10, 3, 8, 1, 6], minor: [2, 7, 0, 5, 10, 3] };
  const SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
  function usesFlats(key) {
    if (!key) return false;
    const minorish = ['minor', 'dorian', 'phrygian', 'harmonic', 'melodic', 'minpent', 'blues'].includes(key.mode);
    return (minorish ? FLAT_KEYS.minor : FLAT_KEYS.major).includes(key.tonic);
  }
  const pcName = (pc, key) => (usesFlats(key) ? FLAT : SHARP)[mod(pc, 12)];
  const noteName = (n, key) => pcName(n, key) + (Math.floor(n / 12) - 1);
  const keyName = key => pcName(key.tonic, key) + ' ' + SCALES[key.mode].name;

  // ---------- key ----------
  const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function corr(x, prof, r) {
    let mx = 0, my = 0; for (let i = 0; i < 12; i++) { mx += x[i]; my += prof[i]; } mx /= 12; my /= 12;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < 12; i++) { const a = x[mod(i + r, 12)] - mx, c = prof[i] - my; sxy += a * c; sxx += a * a; syy += c * c; }
    return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
  }
  function detectKey(notes, keysig, chords) {
    const h = new Array(12).fill(0);
    for (const n of notes) h[n.n % 12] += Math.min(n.d, 4) * (0.5 + n.v / 254);
    // the chord roots of the first and last chord nudge it, as cadences do
    if (chords && chords.length) { const tot = h.reduce((a, c) => a + c, 0) || 1; h[chords[chords.length - 1].root] += tot * 0.06; h[chords[0].root] += tot * 0.03; }
    let best = { tonic: 0, mode: 'major', score: -2 };
    for (let r = 0; r < 12; r++) {
      let s = corr(h, KK_MAJ, r); if (s > best.score) best = { tonic: r, mode: 'major', score: s };
      s = corr(h, KK_MIN, r); if (s > best.score) best = { tonic: r, mode: 'minor', score: s };
    }
    if (keysig) {                         // a key signature in the file gets the benefit of the doubt
      const t = keysig.minor ? mod(keysig.sf * 7 + 9, 12) : mod(keysig.sf * 7, 12);
      const m = keysig.minor ? 'minor' : 'major';
      const s = corr(h, m === 'major' ? KK_MAJ : KK_MIN, t);
      if (s > best.score - 0.08) best = { tonic: t, mode: m, score: s };
    }
    return best;
  }
  const scalePcs = key => SCALES[key.mode].iv.map(i => mod(key.tonic + i, 12));

  // ---------- chords ----------
  const Q = {
    '':     { iv: [0, 4, 7],      prior: 0.035, label: '' },
    'm':    { iv: [0, 3, 7],      prior: 0.03,  label: 'm' },
    '7':    { iv: [0, 4, 7, 10],  prior: 0.005, label: '7' },
    'maj7': { iv: [0, 4, 7, 11],  prior: 0,     label: 'maj7' },
    'm7':   { iv: [0, 3, 7, 10],  prior: 0.005, label: 'm7' },
    'm7b5': { iv: [0, 3, 6, 10],  prior: -0.02, label: 'm7♭5' },
    'dim':  { iv: [0, 3, 6],      prior: -0.04, label: 'dim' },
    'dim7': { iv: [0, 3, 6, 9],   prior: -0.05, label: 'dim7' },
    'aug':  { iv: [0, 4, 8],      prior: -0.08, label: '+' },
    'sus4': { iv: [0, 5, 7],      prior: -0.045, label: 'sus4' },
    'sus2': { iv: [0, 2, 7],      prior: -0.055, label: 'sus2' }
  };
  const ROLE_W = [1.0, 1.0, 0.8, 0.9];
  const MISS = [0.12, 0.1, 0.04, 0.1];

  function weights(notes, t0, t1) {
    const w = new Array(12).fill(0); let bass = null, bassW = 0, low = 999;
    for (const n of notes) {
      const a = Math.max(t0, n.t), e = Math.min(t1, n.t + n.d);
      if (e <= a) continue;
      const ov = e - a, onset = n.t >= t0 - 1e-6 ? 1.15 : 1;
      w[n.n % 12] += ov * onset * (0.6 + n.v / 320);
      if (ov >= (t1 - t0) * 0.2 && n.n < low) { low = n.n; bass = n.n % 12; bassW = ov / (t1 - t0); }
    }
    const tot = w.reduce((a, c) => a + c, 0);
    return tot ? { w: w.map(x => x / tot), bass, bassW, low } : null;
  }

  function bestChord(W, keyPcs) {
    let best = null;
    for (let r = 0; r < 12; r++) for (const q in Q) {
      const iv = Q[q].iv, set = new Set(iv.map(i => (r + i) % 12));
      let sc = 0, out = 0, miss = 0;
      iv.forEach((i, k) => { const x = W.w[(r + i) % 12]; sc += x * ROLE_W[k]; if (x < 0.03) miss += MISS[k]; });
      for (let pc = 0; pc < 12; pc++) if (!set.has(pc)) out += W.w[pc];
      sc += -0.55 * out - miss + Q[q].prior;
      if (W.bass === r) sc += 0.12 * Math.min(1, W.bassW * 1.5);
      else if (W.bass != null && set.has(W.bass)) sc += 0.01;
      if (keyPcs && iv.every(i => keyPcs.includes((r + i) % 12))) sc += 0.04;
      if (!best || sc > best.score) best = { root: r, q, score: sc };
    }
    return best;
  }

  function chordName(c, key) {
    const nm = pcName(c.root, key) + Q[c.q].label;
    return c.bass != null && c.bass !== c.root && Q[c.q].iv.some(i => (c.root + i) % 12 === c.bass) ? nm + '/' + pcName(c.bass, key) : nm;
  }

  // segment length in beats for "auto": half a bar in 4/4 and 6/8, a bar otherwise
  function segBeats(mode, bar, ts) {
    if (mode === 'bar') return bar;
    if (mode === 'beat') return ts && ts.den === 8 && ts.num % 3 === 0 ? 1.5 : 1;
    if (mode === 'half') return bar / 2;
    if (bar === 4 || bar === 2) return 2;
    if (ts && ts.den === 8 && ts.num % 3 === 0 && ts.num >= 6) return 1.5;
    return bar;
  }

  function detectChords(notes, len, bar, ts, mode, keyPcs) {
    const seg = segBeats(mode || 'auto', bar, ts);
    const out = [];
    for (let t = 0; t < len - 1e-6; t += seg) {
      const W = weights(notes, t, Math.min(len, t + seg));
      if (!W) { if (out.length) out[out.length - 1].t1 = Math.min(len, t + seg); else out.push({ empty: true, t0: t, t1: Math.min(len, t + seg) }); continue; }
      const c = bestChord(W, keyPcs);
      const prev = out[out.length - 1];
      if (prev && !prev.empty && prev.root === c.root && prev.q === c.q) { prev.t1 = Math.min(len, t + seg); continue; }
      // in auto mode a weak half-bar that fits the previous chord nearly as well stays with it
      if (prev && !prev.empty && mode !== 'half' && mode !== 'beat' && mode !== 'bar') {
        const iv = Q[prev.q].iv; let fit = 0; iv.forEach((i, k) => fit += W.w[(prev.root + i) % 12] * ROLE_W[k]);
        if (fit > 0.8) { prev.t1 = Math.min(len, t + seg); continue; }
      }
      out.push({ root: c.root, q: c.q, bass: W.bass, t0: t, t1: Math.min(len, t + seg) });
    }
    // empty start borrows the first real chord
    while (out.length && out[0].empty) {
      if (out.length === 1) { out[0] = { root: 0, q: '', bass: null, t0: 0, t1: len, guess: true }; break; }
      out[1].t0 = out[0].t0; out.shift();
    }
    return out;
  }

  // ---------- chord scales ----------
  // the mode (of major, harmonic minor, melodic minor) that holds every chord tone and shares most notes with the key
  const PARENTS = [['major', [0, 2, 4, 5, 7, 9, 11], 0.1], ['harmonic', [0, 2, 3, 5, 7, 8, 11], 0.04], ['melodic', [0, 2, 3, 5, 7, 9, 11], 0.02]];
  const MODE_NAMES = {
    major: ['Ionian', 'Dorian', 'Phrygian', 'Lydian', 'Mixolydian', 'Aeolian', 'Locrian'],
    harmonic: ['harmonic minor', 'Locrian ♮6', 'Ionian ♯5', 'Dorian ♯4', 'Phrygian dominant', 'Lydian ♯2', 'altered ♭♭7'],
    melodic: ['melodic minor', 'Dorian ♭2', 'Lydian augmented', 'Lydian dominant', 'Mixolydian ♭6', 'Locrian ♮2', 'altered']
  };
  const MODES = [];
  for (const [pn, sc, pr] of PARENTS) for (let k = 0; k < 7; k++) {
    const iv = sc.map(x => mod(x - sc[k], 12)).sort((a, c) => a - c);
    MODES.push({ iv, prior: pr, name: MODE_NAMES[pn][k] });
  }
  MODES.push({ iv: [0, 2, 3, 5, 6, 8, 9, 11], prior: -0.2, name: 'diminished' });
  MODES.push({ iv: [0, 2, 4, 6, 8, 10], prior: -0.2, name: 'whole tone' });

  function chordScale(c, keyPcs) {
    const tones = Q[c.q].iv;
    let best = null;
    for (const m of MODES) {
      if (!tones.every(t => m.iv.includes(t))) continue;
      let ov = 0; for (const i of m.iv) if (keyPcs.includes((c.root + i) % 12)) ov++;
      const sc = ov / m.iv.length * 7 + m.prior;
      if (!best || sc > best.sc) best = { iv: m.iv, name: m.name, sc };
    }
    return best || { iv: [0, 2, 4, 5, 7, 9, 11], name: 'Ionian' };
  }

  // the "outside" choice: the tense scale a jazz player reaches for over this chord
  function tensionScale(c, normal) {
    const iv = Q[c.q].iv, has = x => iv.includes(x);
    if (has(4) && has(10)) return { iv: [0, 1, 3, 4, 6, 8, 10], name: 'altered' };
    if (has(4) && !has(8)) return { iv: [0, 2, 4, 6, 7, 9, 11], name: 'Lydian' };
    if (c.q === 'm7b5') return { iv: [0, 2, 3, 5, 6, 8, 10], name: 'Locrian ♮2' };
    if (has(3) && has(7)) return { iv: [0, 2, 3, 5, 7, 9, 11], name: 'melodic minor' };
    if (has(3) && has(6)) return { iv: [0, 2, 3, 5, 6, 8, 9, 11], name: 'diminished' };
    return normal;
  }

  // chord tones as intervals from the root, with jazz extensions taken from the chord scale
  function chordTones(c, scale, jazz) {
    const iv = Q[c.q].iv.slice(), sc = scale.iv, has = x => sc.includes(x);
    if (jazz > 0.15 && iv.length === 3 && c.q !== 'aug') {
      if (c.q === 'dim') iv.push(has(10) ? 10 : 9);
      else iv.push(has(11) && !(c.q === '' && has(10)) ? 11 : has(10) ? 10 : 11);
    }
    if (jazz > 0.4) iv.push(has(2) ? 14 : has(1) ? 13 : 15);
    if (jazz > 0.7) {
      if (iv.includes(3)) { if (has(5)) iv.push(17); }
      else if (has(6)) iv.push(18);
      else if (has(9)) iv.push(21); else if (has(8)) iv.push(20);
    }
    return iv;
  }

  function analyze(src, opt) {
    opt = opt || {};
    const ts = src.timesig || { num: 4, den: 4 };
    const bar = ts.num * 4 / ts.den;
    const use = src.notes.filter(n => !opt.skip || !opt.skip.has(n.tr));
    const harm = use.filter(n => n.ch !== 9);
    const lenRaw = Math.max(src.end || 0, ...use.map(n => n.t + n.d), bar);
    const bars = Math.max(1, Math.ceil(lenRaw / bar - 0.02));
    const len = bars * bar;
    let chords = detectChords(harm, len, bar, ts, opt.harm, null);
    let key = opt.key || detectKey(harm, src.keysig, chords);
    const keyPcs = scalePcs(key);
    chords = detectChords(harm, len, bar, ts, opt.harm, keyPcs);      // again, now knowing the key
    if (!opt.key) { key = detectKey(harm, src.keysig, chords); }
    const kp = scalePcs(key);
    for (const c of chords) { c.scale = chordScale(c, kp); c.tense = tensionScale(c, c.scale); c.name = chordName(c, key); }
    const lowest = harm.length ? Math.min(...harm.map(n => n.n)) : 48, highest = harm.length ? Math.max(...harm.map(n => n.n)) : 72;
    return { key, keyPcs: kp, chords, bar, ts, bars, len, notes: use, harm, lowest, highest };
  }

  function chordAt(A, t) {
    const cs = A.chords; let lo = 0, hi = cs.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cs[m].t0 <= t + 1e-6) lo = m; else hi = m - 1; }
    return cs[lo];
  }

  K.theory = { SCALES, Q, MODES, mod, pcName, noteName, keyName, scalePcs, detectKey, detectChords, chordScale, tensionScale, chordTones, chordName, analyze, chordAt };
})(typeof window !== 'undefined' ? (window.K = window.K || {}) : (globalThis.K = globalThis.K || {}));
