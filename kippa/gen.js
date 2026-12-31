/* kippa/gen.js — turns a clip's harmony (and notes) into new parts.
 * Every choice comes from a hash of (seed, purpose, position), so moving one slider changes that one thing
 * and leaves the rest of the part where it was. */
(function (K) {
  'use strict';
  const T = K.theory, mod = T.mod;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, k) => a + (b - a) * k;
  const EPS = 1e-4;

  function hash() {
    let h = 0x811c9dc5;
    for (let i = 0; i < arguments.length; i++) {
      h = Math.imul(h ^ (Math.round(arguments[i] * 1000) | 0), 0x01000193);
      h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
    }
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  const H = { REP: 1, RHY: 2, GRP: 3, PITCH: 4, DIR: 5, APP: 6, OUT: 7, SLIP: 8, CHAOS: 9, OCT: 10, VEL: 11, HUM: 12, ARP: 13, TENSE: 14, VOICE: 15, WALK: 16, SUB: 17, ECHO: 18, DROP: 19, PASS: 20, DISP: 21, GHOST: 22, STUT: 23, HDUR: 24, CT: 25 };

  const GRIDS = { '1/4': 1, '1/8': 0.5, '1/8T': 1 / 3, '1/16': 0.25, '1/16T': 1 / 6 };
  const CYCLES = {
    half: ['½ bar', A => A.bar / 2], bar: ['1 bar', A => A.bar], '2bar': ['2 bars', A => 2 * A.bar], '4bar': ['4 bars', A => 4 * A.bar],
    '3b': ['3 beats', () => 3], '5b': ['5 beats', () => 5], '5s': ['5 sixteenths', () => 1.25], '7s': ['7 sixteenths', () => 1.75],
    '5e': ['5 eighths', () => 2.5], '7e': ['7 eighths', () => 3.5]
  };
  const PATTERNS = { up: 'up', down: 'down', updown: 'up-down', downup: 'down-up', converge: 'converge', tap: 'tapping', pedal: 'pedal', random: 'random' };
  const HARMONY = { '0': 'same notes', '3up': '3rd above', '3down': '3rd below', '6down': '6th below', '5up': '5th above', '8up': 'octave up', '8down': 'octave down', '10up': '10th above' };
  const HSTEPS = { '0': 0, '3up': 2, '3down': -2, '6down': -5, '5up': 4, '8up': 7, '8down': -7, '10up': 9 };
  const HSEMI = { '0': 0, '3up': 4, '3down': -3, '6down': -8, '5up': 7, '8up': 12, '8down': -12, '10up': 16 };
  const SOURCES = { top: 'top line', bass: 'bass line', all: 'every note' };
  const DELAYS = { '0': ['none', () => 0], s16: ['1/16', () => 0.25], s8: ['1/8', () => 0.5], b1: ['1 beat', () => 1], b2: ['2 beats', () => 2], bar: ['1 bar', A => A.bar], s3: ['3/16', () => 0.75] };

  const ROLES = {
    arp:  { label: 'Arp',  grid: '1/16', density: 0.8,  length: 0.85, center: 62, range: 19, vel: 86,  maxDur: 1,   pattern: 'up' },
    line: { label: 'Line', grid: '1/8',  density: 0.55, length: 0.9,  center: 72, range: 17, vel: 92,  maxDur: 2 },
    bass: { label: 'Bass', grid: '1/8',  density: 0.35, length: 0.85, center: 40, range: 17, vel: 100, maxDur: 2 },
    comp: { label: 'Comp', grid: '1/8',  density: 0.3,  length: 0.45, center: 62, range: 14, vel: 78,  maxDur: 2 },
    pad:  { label: 'Pad',  grid: '1/4',  density: 0.15, length: 1,    center: 60, range: 14, vel: 62,  maxDur: 16 },
    echo: { label: 'Echo', grid: '1/16', density: 0.5,  length: 0.9,  center: 60, range: 0,  vel: 90,  maxDur: 8, harmony: '3up', delay: '0' }
  };

  let nextId = 1;
  function newLayer(role, over) {
    const R = ROLES[role] || ROLES.arp;
    const L = {
      id: nextId++, role, on: true, solo: false, seed: Math.floor(Math.random() * 9000) + 1,
      grid: R.grid, cycle: 'bar', follow: true, pattern: R.pattern || 'up', harmony: R.harmony || '3up', delay: R.delay || '0', src: 'top',
      jazz: 0, math: 0, repeat: 0, outside: 0, density: R.density, swing: 0, length: R.length, vel: R.vel, human: 0.15, oct: 0, range: R.range,
      line: { mode: 'off', only: false, pts: [] }
    };
    return Object.assign(L, over || {});
  }

  const PRESETS = {
    tidy:     { label: 'Tidy (reset style)', set: { jazz: 0, math: 0, repeat: 0, outside: 0, swing: 0, human: 0.1 } },
    bebop:    { label: 'Bebop line', set: { role: 'line', grid: '1/8', jazz: 0.85, math: 0, repeat: 0.1, outside: 0.3, density: 0.82, swing: 0.55, length: 0.9, human: 0.2 } },
    walk:     { label: 'Walking bass', set: { role: 'bass', grid: '1/4', jazz: 0.75, math: 0, repeat: 0, outside: 0.2, density: 0.5, swing: 0.5, length: 0.9, human: 0.2 } },
    jcomp:    { label: 'Jazz comping', set: { role: 'comp', grid: '1/8', jazz: 0.8, math: 0, repeat: 0.2, outside: 0.15, density: 0.28, swing: 0.55, length: 0.35, human: 0.2 } },
    tap:      { label: 'Math rock tapping', set: { role: 'arp', grid: '1/16', pattern: 'tap', cycle: '7s', math: 0.85, jazz: 0.2, repeat: 0.85, outside: 0.05, density: 0.92, swing: 0, length: 0.7, range: 26, human: 0.08 } },
    mriff:    { label: 'Math rock riff', set: { role: 'line', grid: '1/16', cycle: '5e', math: 0.8, jazz: 0.1, repeat: 0.75, outside: 0.12, density: 0.62, swing: 0, length: 0.75, human: 0.1 } },
    ostinato: { label: 'Ostinato', set: { role: 'arp', grid: '1/8', pattern: 'updown', cycle: 'bar', math: 0.15, jazz: 0, repeat: 1, outside: 0, density: 0.75, swing: 0, length: 0.9 } },
    pad:      { label: 'Ambient pad', set: { role: 'pad', jazz: 0.55, math: 0.35, repeat: 0, outside: 0.05, density: 0.1, length: 1, vel: 56 } },
    thirds:   { label: 'Harmony in 3rds', set: { role: 'echo', harmony: '3up', delay: '0', repeat: 0, jazz: 0, math: 0, outside: 0, density: 0.5 } },
    canon:    { label: 'Canon at a beat', set: { role: 'echo', harmony: '8up', delay: 'b1', repeat: 0, jazz: 0.1, math: 0, outside: 0, density: 0.5 } },
    stutter:  { label: 'Stutter echo', set: { role: 'echo', grid: '1/16', harmony: '0', delay: 's8', repeat: 0.75, math: 0.35, density: 0.5, length: 0.5 } },
    chaos:    { label: 'Unhinged', set: { role: 'line', grid: '1/16', jazz: 0.6, math: 0.65, repeat: 0.2, outside: 0.95, density: 0.85, swing: 0.2, length: 0.7, range: 30, human: 0.3 } }
  };

  // ---------- rhythm ----------
  function metricW(pos, A) {
    const ts = A.ts, isM = (x, u) => Math.abs(x / u - Math.round(x / u)) < EPS;
    if (pos < EPS || pos > A.bar - EPS) return 1;
    if (ts.den === 8 && ts.num % 3 === 0) { if (isM(pos, 1.5)) return 0.8; if (isM(pos, 0.5)) return 0.5; if (isM(pos, 0.25)) return 0.3; return 0.2; }
    if (ts.den === 8) {                           // 5/8, 7/8…: eighths grouped 2+2+…+3
      const n = ts.num, g = []; let left = n; while (left > 0) { const x = left === 3 || left === 5 ? 3 : 2; g.push(x); left -= x; }
      let acc = 0; for (const x of g) { if (Math.abs(pos - acc * 0.5) < EPS) return 0.78; acc += x; }
      if (isM(pos, 0.5)) return 0.48; if (isM(pos, 0.25)) return 0.3; return 0.2;
    }
    if (isM(pos, 1)) return A.bar % 2 === 0 && Math.abs(pos - A.bar / 2) < EPS ? 0.85 : 0.72;
    if (isM(pos, 0.5)) return 0.5;
    if (isM(pos, 1 / 3)) return 0.42;
    if (isM(pos, 0.25)) return 0.3;
    return 0.2;
  }
  // jazz: the "ands" pull, the anticipation into the next bar pulls hardest
  function syncW(pos, A) {
    const isM = (x, u) => Math.abs(x / u - Math.round(x / u)) < EPS;
    if (pos < EPS) return 0.72;
    if (Math.abs(pos - (A.bar - 0.5)) < EPS) return 0.97;
    if (Math.abs(pos - 1.5) < EPS) return 0.9;
    if (isM(pos - 0.5, 1)) return 0.8;
    if (isM(pos, 1)) return 0.55;
    if (isM(pos - 2 / 3, 1)) return 0.7;
    return 0.25;
  }
  // math rock: odd groupings across the cycle (3+3+2, 3+3+3+2+2+3, 5+7…)
  function groupW(S, math, seed) {
    const w = new Array(S).fill(0.2), starts = new Array(S).fill(false);
    const opts = math > 0.6 ? [3, 3, 2, 5, 7, 3] : [3, 3, 3, 2];
    let pos = 0, k = 0;
    while (pos < S) {
      const left = S - pos;
      let g = opts[Math.floor(hash(seed, H.GRP, k++) * opts.length)];
      if (g > left) g = left;
      if (left - g === 1) g = g + 1 <= left ? g + 1 : g - 1;
      g = Math.max(1, g);
      w[pos] = pos === 0 ? 1 : 0.93; starts[pos] = true;
      if (g >= 3 && pos + 2 < S) w[pos + 2] = 0.42;
      if (g >= 5 && pos + 3 < S) w[pos + 3] = 0.5;
      pos += g;
    }
    return { w, starts };
  }

  function cycleBeats(L, A) { return (CYCLES[L.cycle] || CYCLES.bar)[1](A); }

  // onsets: [{ i, t, j, cid, copy, ref, w, gs }]
  function rhythm(A, L, step, o) {
    o = o || {};
    const N = Math.max(1, Math.round(A.len / step));
    const barSteps = Math.max(1, Math.round(A.bar / step));
    const cyc = Math.max(1, Math.round(cycleBeats(L, A) / step));
    const blk = Math.max(cyc, Math.round(4 * A.bar / step));
    const gLen = cyc >= 4 ? cyc : barSteps;
    const G = groupW(gLen, L.math, L.seed);
    const density = o.density != null ? o.density : L.density;
    const forced = o.force || new Set();
    const out = []; let motif = null, cid = 0;
    for (let b0 = 0; b0 < N; b0 += blk) {
      for (let c0 = b0; c0 < Math.min(N, b0 + blk); c0 += cyc, cid++) {
        const end = Math.min(N, c0 + cyc, b0 + blk);
        const copy = cid > 0 && motif && L.repeat > 0 && hash(L.seed, H.REP, cid) < L.repeat;
        if (copy) {
          for (const m of motif) if (c0 + m.j < end) out.push({ i: c0 + m.j, t: (c0 + m.j) * step, j: m.j, cid, copy: true, ref: m, w: m.w, gs: m.gs });
          continue;
        }
        const cand = [];
        for (let i = c0; i < end; i++) {
          const t = i * step, j = i - c0, pos = mod(t, A.bar);
          let w = metricW(pos, A);
          if (L.jazz > 0) w = lerp(w, syncW(pos, A), L.jazz * 0.7);
          const gi = cyc >= 4 ? j : Math.round(pos / step) % gLen;
          if (L.math > 0) w = lerp(w, G.w[gi], L.math * 0.85);
          if (o.bonus) w += o.bonus(i);
          const f = forced.has(i);
          cand.push({ i, t, j, cid, copy: false, w: clamp(w, 0, 1.2), gs: L.math > 0.25 && G.starts[gi], f, s: w + (hash(L.seed, H.RHY, cid, j) - 0.5) * 0.75 + (f ? 10 : 0) });
        }
        const k = clamp(Math.round(Math.pow(density, 1.3) * cand.length + (density > 0.02 ? 0.3 : 0)), 0, cand.length);
        const pick = cand.slice().sort((x, y) => y.s - x.s).filter((c, n) => n < k || c.f).sort((x, y) => x.i - y.i);
        if (cid === 0) motif = pick;
        out.push(...pick);
      }
    }
    return out;
  }

  // ---------- pitch helpers ----------
  const uniqSorted = a => [...new Set(a.map(x => mod(x, 12)))].sort((x, y) => x - y);
  function pool(root, ivs, lo, hi) {
    const set = new Set(ivs.map(i => mod(root + i, 12))), out = [];
    for (let p = lo; p <= hi; p++) if (set.has(mod(p, 12))) out.push(p);
    return out;
  }
  function dShift(p, steps, pcs) {
    const sc = uniqSorted(pcs), n = sc.length;
    let base = p, off = 0;
    while (!sc.includes(mod(base, 12)) && off < 12) { base--; off++; }
    const idx = sc.indexOf(mod(base, 12));
    const gi = Math.floor(base / 12) * n + idx + steps;
    return Math.floor(gi / n) * 12 + sc[mod(gi, n)] + off;
  }
  function degree(pc, pcs) {
    const sc = uniqSorted(pcs);
    for (let k = 0; k < 12; k++) { const i = sc.indexOf(mod(pc - k, 12)); if (i >= 0) return i; }
    return 0;
  }
  const nearest = (arr, y) => { let b = arr[0]; for (const x of arr) if (Math.abs(x - y) < Math.abs(b - y)) b = x; return b; };
  function fold(p, lo, hi) { while (p > hi) p -= 12; while (p < lo) p += 12; return p; }

  // the top (or bottom) voice of the clip: one note at a time
  function skyline(notes, top) {
    const ns = notes.filter(n => n.ch !== 9).slice().sort((a, b) => a.t - b.t || (top ? b.n - a.n : a.n - b.n));
    const out = [];
    for (const n of ns) {
      const last = out[out.length - 1];
      if (last && Math.abs(n.t - last.t) < 0.04) continue;                    // same chord: the first is the top/bottom
      if (last && last.t + last.d > n.t + 0.04) {
        if (top ? n.n < last.n : n.n > last.n) continue;                       // an inner voice under a held note
        out[out.length - 1] = Object.assign({}, last, { d: n.t - last.t });
      }
      out.push(n);
    }
    return out;
  }
  function voiceAt(arr, t) {
    let lo = 0, hi = arr.length - 1, f = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].t <= t + EPS) { f = m; lo = m + 1; } else hi = m - 1; }
    return f >= 0 && arr[f].t + arr[f].d > t - EPS ? arr[f] : null;
  }
  const topOf = A => A._top || (A._top = skyline(A.notes, true));
  const botOf = A => A._bot || (A._bot = skyline(A.notes, false));

  function lineY(line, t) {
    const pts = line && line.pts;
    if (!pts || pts.length < 1) return null;
    if (pts.length === 1) return Math.abs(t - pts[0].x) < 1e-9 ? pts[0].y : null;
    if (t < pts[0].x - EPS || t > pts[pts.length - 1].x + EPS) return null;
    for (let k = 1; k < pts.length; k++) if (t <= pts[k].x + EPS) {
      const a = pts[k - 1], b = pts[k], u = b.x - a.x ? (t - a.x) / (b.x - a.x) : 0;
      return a.y + (b.y - a.y) * clamp(u, 0, 1);
    }
    return pts[pts.length - 1].y;
  }

  // per-chord harmony for this layer: chord tones with extensions, and its scale (tense if "outside")
  function harmonyFor(A, L) {
    const cache = new Map();
    return t => {
      const c = T.chordAt(A, t);
      if (cache.has(c)) return cache.get(c);
      const ci = A.chords.indexOf(c);
      const tense = L.outside > 0.4 && hash(L.seed, H.TENSE, ci) < (L.outside - 0.4) * 1.8;
      const scale = tense ? c.tense : c.scale;
      const ct = T.chordTones(c, scale, L.jazz);
      const h = { c, ci, scale, ct, scalePcs: scale.iv.map(i => mod(c.root + i, 12)), ctPcs: ct.map(i => mod(c.root + i, 12)) };
      cache.set(c, h);
      return h;
    };
  }

  function swingT(t, L, step) {
    if (!L.swing || Math.abs(step - 1 / 3) < EPS || Math.abs(step - 1 / 6) < EPS) return t;
    const u = step <= 0.25 + EPS ? 0.25 : 0.5;
    const pos = mod(t, 2 * u);
    return Math.abs(pos - u) < EPS ? t + L.swing * u * 0.5 : t;
  }

  // copy a note from the motif onto a new chord: move it by scale steps, then make it fit the new chord
  function transposeMotif(A, L, hm, ref, now, lo, hi) {
    if (!L.follow) return ref.n;
    const shiftRaw = degree(now.c.root, A.keyPcs) - degree(ref.h.c.root, A.keyPcs), n = uniqSorted(A.keyPcs).length;
    let shift = mod(shiftRaw, n); if (shift > n / 2) shift -= n;
    let p = dShift(ref.n, shift, A.keyPcs);
    const wasCT = ref.h.ctPcs.includes(mod(ref.n, 12)), wasIn = ref.h.scalePcs.includes(mod(ref.n, 12));
    if (wasCT) p = nearest(pool(now.c.root, now.ct, p - 6, p + 6), p);
    else if (wasIn && !now.scalePcs.includes(mod(p, 12))) p = nearest(pool(now.c.root, now.scale.iv, p - 2, p + 2), p);
    return fold(p, lo - 3, hi + 3);
  }

  // ---------- roles ----------
  function genLine(A, L, ctx) {
    const { step, lo, hi, hm } = ctx;
    const ons = rhythm(A, L, step);
    const notes = []; let prev = Math.round((lo + hi) / 2), prev2 = null, prevT = 0, dir = hash(L.seed, H.DIR) < 0.5 ? 1 : -1;
    const WIDE = new Set([5, 7, 12, 14, 15, 16, 17, 19]);
    const top = topOf(A), strict = 1 - L.outside;
    for (const o of ons) {
      const h = hm(o.t), Y = L.line.mode === 'follow' ? lineY(L.line, o.t) : null;
      let p;
      if (o.copy && o.ref.note) p = transposeMotif(A, L, hm, o.ref.note, h, lo, hi);
      else {
        const useCT = o.w >= 0.7 || hash(L.seed, H.CT, o.cid, o.j) < 0.35;
        const cands = Y == null ? pool(h.c.root, useCT ? h.ct : h.scale.iv, lo, hi) : pool(h.c.root, useCT ? h.ct : h.scale.iv, Math.round(Y - 8), Math.round(Y + 8));
        const s1 = voiceAt(top, o.t), s0 = notes.length ? voiceAt(top, prevT) : null;
        let best = null, bc = 1e9;
        for (const c of cands) {
          const d = c - prev, ad = Math.abs(d);
          let cost = ad * (Y == null ? 0.22 : 0.1);
          if (ad === 0) cost += 0.9;
          if (c === prev2 && ad > 0) cost += 0.55;                                 // don't wobble between two notes
          if (ad > 12) cost += (ad - 12) * 0.4;
          if (Math.sign(d) === dir) cost -= 0.6;
          // counterpoint against the clip's top line: contrary motion, no parallel 5ths/octaves, no clashes on the beat
          if (s1 && strict > 0) {
            const iv = mod(c - s1.n, 12);
            if (s0 && s0 !== s1) {
              const sd = Math.sign(s1.n - s0.n);
              if (sd && Math.sign(d) === sd) cost += 0.45 * strict;
              const pv = mod(prev - s0.n, 12);
              if ((iv === 0 || iv === 7) && pv === iv && d !== 0) cost += 1.2 * strict;
            }
            if (o.w >= 0.7 && [1, 2, 6, 10, 11].includes(iv)) cost += 0.7 * strict;
            if (c === s1.n) cost += 0.5;
          }
          if (L.math > 0) { if (WIDE.has(ad)) cost -= L.math * 1.6; else if (ad <= 2) cost += L.math * 0.5; }
          if (Y != null) cost += Math.abs(c - Y) * 0.7;
          cost += hash(L.seed, H.PITCH, o.cid, o.j, c) * 1.1;
          if (cost < bc) { bc = cost; best = c; }
        }
        p = best == null ? prev : best;
      }
      if (p >= hi - 2) dir = -1; else if (p <= lo + 2) dir = 1; else if (hash(L.seed, H.DIR, o.cid, o.j) < 0.2) dir = -dir;
      prev2 = prev; prev = p; prevT = o.t;
      const nt = { o, t: o.t, n: p, h };
      o.note = nt;
      notes.push(nt);
    }
    return notes;
  }

  function arpIndex(pat, k, n, r) {
    if (n <= 1) return 0;
    switch (pat) {
      case 'down': return n - 1 - mod(k, n);
      case 'updown': { const m = mod(k, 2 * n - 2); return m < n ? m : 2 * n - 2 - m; }
      case 'downup': { const m = mod(k, 2 * n - 2); return n - 1 - (m < n ? m : 2 * n - 2 - m); }
      case 'converge': { const m = mod(k, n); return m % 2 ? n - 1 - (m >> 1) : m >> 1; }
      case 'tap': { const seq = [0, 2, 4, 5, 4, 2]; return seq[mod(k, seq.length)]; }      // root, 5th, 10th, 12th… past the range on purpose
      case 'pedal': return k % 2 === 0 ? 0 : 1 + mod(k >> 1, n - 1);
      case 'random': return Math.floor(r * n);
      default: return mod(k, n);
    }
  }
  // chord tones stacked upwards from the lowest root (or bass note) in range
  function ladder(h, lo, hi, extra) {
    const pcs = uniqSorted(h.ctPcs), bassPc = h.c.bass != null && h.ctPcs.includes(h.c.bass) ? h.c.bass : h.c.root;
    let start = lo; while (mod(start, 12) !== bassPc) start++;
    if (start > hi - 7) start -= 12;
    const out = [];
    for (let p = start; out.length < 40 && p <= hi + (extra || 0); p++) if (pcs.includes(mod(p, 12))) out.push(p);
    let n = out.filter(p => p <= hi).length;
    if (n < 3) n = Math.min(out.length, 3);
    return { rungs: out, n };
  }
  function genArp(A, L, ctx) {
    const { step, lo, hi, hm } = ctx;
    const ons = rhythm(A, L, step);
    const notes = []; let k = 0, lastC = null, lastP = null;
    for (const o of ons) {
      const h = hm(o.t), Y = L.line.mode === 'follow' ? lineY(L.line, o.t) : null;
      let lad;
      if (Y != null) {
        const near = pool(h.c.root, h.ct, Math.round(Y - 9), Math.round(Y + 9)).sort((a, b) => Math.abs(a - Y) - Math.abs(b - Y)).slice(0, 4).sort((a, b) => a - b);
        lad = { rungs: near, n: near.length };
      } else lad = ladder(h, lo, hi, 14);
      let kk;
      if (o.copy && o.ref.note && L.follow) kk = o.ref.note.k;
      else {
        if (h.c !== lastC && L.math <= 0.5) k = 0;
        kk = k++;
      }
      let p;
      if (o.copy && o.ref.note && !L.follow) p = o.ref.note.n;
      else {
        let idx = arpIndex(L.pattern, kk, lad.n, hash(L.seed, H.ARP, o.cid, o.j));
        if (L.pattern !== 'tap') idx = clamp(idx, 0, lad.n - 1);
        p = lad.rungs[clamp(idx, 0, lad.rungs.length - 1)];
        if (L.pattern === 'random' && p === lastP && lad.n > 1) p = lad.rungs[(lad.rungs.indexOf(p) + 1) % lad.n];
        if (L.math > 0 && hash(L.seed, H.OCT, o.cid, o.j) < L.math * 0.22 && p + 12 <= hi + 12) p += 12;
      }
      lastC = h.c; lastP = p;
      const nt = { o, t: o.t, n: p, k: kk, h };
      o.note = nt; notes.push(nt);
    }
    return notes;
  }

  function genBass(A, L, ctx) {
    const { lo, hi, hm } = ctx;
    const walking = L.jazz >= 0.5;
    const step = walking ? 1 : ctx.step;
    const starts = new Set(A.chords.map(c => Math.round(c.t0 / step)));
    for (let b = 0; b < A.len; b += A.bar) starts.add(Math.round(b / step));
    const ons = walking ? rhythm(A, Object.assign({}, L, { math: L.math * 0.4 }), step, { density: 1, force: starts })
                        : rhythm(A, L, step, { force: L.density > 0.05 ? starts : new Set() });
    const notes = []; let prev = Math.round(lo + (hi - lo) * 0.35);
    const rootOf = h => {
      let r = h.c.root;
      if (L.outside > 0.45 && h.c.q === '7' && hash(L.seed, H.SUB, h.ci) < (L.outside - 0.45) * 1.5) r = mod(r + 6, 12);   // tritone sub
      else if (L.jazz < 0.5 && h.c.bass != null && h.c.bass !== r && h.ctPcs.includes(h.c.bass) && hash(L.seed, H.SUB, h.ci, 1) < 0.7) r = h.c.bass;
      return r;
    };
    let fl = lo, fh = hi;
    const near = (pc, ref) => fold(nearest([pc + 12 * Math.floor(ref / 12) - 12, pc + 12 * Math.floor(ref / 12), pc + 12 * Math.floor(ref / 12) + 12], ref), fl, fh);
    for (let x = 0; x < ons.length; x++) {
      const o = ons[x], h = hm(o.t), Y = L.line.mode === 'follow' ? lineY(L.line, o.t) : null, ref = Y != null ? Y : prev;
      if (Y != null) { fl = Math.round(Y - 6); fh = fl + 12; } else { fl = lo; fh = hi; }
      const chordStart = Math.abs(h.c.t0 - o.t) < step / 2 + EPS;
      let p;
      if (o.copy && o.ref.note) p = transposeMotif(A, L, hm, o.ref.note, h, lo, hi);
      else if (chordStart) p = near(rootOf(h), ref);
      else if (walking) {
        const next = ons[x + 1], nh = next ? hm(next.t) : null;
        const nextChange = nh && nh.c !== h.c;
        if (nextChange) {
          const target = near(rootOf(nh), prev), r = hash(L.seed, H.WALK, o.cid, o.j);
          if (r < 0.5 + L.outside * 0.3) p = target + (hash(L.seed, H.WALK, o.cid, o.j, 1) < 0.65 ? -1 : 1);
          else if (r < 0.8) p = target + 7 > hi ? target - 5 : target + 7;
          else p = dShift(target, hash(L.seed, H.WALK, o.cid, 3) < 0.5 ? 1 : -1, h.scalePcs);
        } else {
          const nc = A.chords[h.ci + 1], goal = nc ? near(rootOf(hm(nc.t0)), prev) : near(rootOf(h), prev);
          const dir = goal === prev ? (hash(L.seed, H.WALK, o.cid, o.j, 2) < 0.5 ? 1 : -1) : Math.sign(goal - prev);
          const cands = pool(h.c.root, hash(L.seed, H.WALK, o.cid, o.j, 4) < 0.55 ? h.ct : h.scale.iv, prev - 7, prev + 7).filter(c => c !== prev && Math.sign(c - prev) === dir && c >= lo && c <= hi);
          p = cands.length ? (dir > 0 ? cands[0] : cands[cands.length - 1]) : near(h.c.root + 7, prev);
        }
      } else {
        const r = hash(L.seed, H.PITCH, o.cid, o.j), root = near(rootOf(h), ref);
        const pOct = 0.15 + L.math * 0.35, pFifth = 0.22 + L.math * 0.1, pCT = 0.12 + L.jazz * 0.3;
        if (r < pOct) p = root + 12 <= hi ? root + 12 : root - 12 >= lo ? root - 12 : root;
        else if (r < pOct + pFifth) p = root + 7 <= hi ? root + 7 : root - 5;
        else if (r < pOct + pFifth + pCT) p = nearest(pool(h.c.root, h.ct, lo, hi), prev + (hash(L.seed, H.DIR, o.cid, o.j) < 0.5 ? 3 : -3));
        else p = root;
      }
      p = clamp(p, fl - 2, fh + 2);
      prev = p;
      const nt = { o, t: o.t, n: p, h, step };
      o.note = nt; notes.push(nt);
    }
    ctx.stepUsed = step;
    return notes;
  }

  // ---------- chords: voicings with voice leading ----------
  function voicingSet(h, L, kind) {
    const ct = h.ct, has = x => ct.some(i => mod(i, 12) === x);
    const third = has(4) ? 4 : has(3) ? 3 : has(5) ? 5 : has(2) ? 2 : 4;
    const sev = ct.find(i => i === 10 || i === 11 || (i === 9 && h.c.q === 'dim7'));
    if (kind === 'quartal') {
      const sc = h.scale.iv, start = sev != null && hash(L.seed, H.VOICE, h.ci) < 0.5 ? sev : third;
      const out = [start]; let cur = start;
      for (let k = 0; k < 3; k++) { cur = sc.includes(mod(cur + 5, 12)) ? cur + 5 : cur + 6; out.push(cur); }
      return out;
    }
    if (kind === 'cluster') { const sc = h.scale.iv; const s0 = third; const i0 = sc.indexOf(mod(s0, 12)); return [0, 1, 2, 3].map(k => sc[mod(i0 + k, sc.length)] + 12 * Math.floor((i0 + k) / sc.length)); }
    if (kind === 'open') return h.c.q.startsWith('sus') ? [0, 7, 14, 17] : [0, 7, 14, 12 + third];
    if (kind === 'rootless') {
      const ext = ct.filter(i => i > 12).map(i => i - 12);
      const top = ext.length ? ext : [7];
      const set = [third, sev != null ? sev : 7, ...top].slice(0, 4);
      return set;
    }
    if (kind === 'shell') return [0, third, sev != null ? sev : 7];
    if (kind === 'guide') { const ext = ct.filter(i => i > 12); return [third, sev != null ? sev : 7, ext.length ? ext[0] : 14]; }
    if (kind === 'spread') return [0, 7, 12 + third];
    return Q3(ct);
  }
  const Q3 = ct => ct.filter(i => i < 12).slice(0, 4);

  function voice(h, ivs, prev, center, lo, hi, pull) {
    const pcs = ivs.map(i => mod(h.c.root + i, 12));
    const span = Math.max(...ivs) - Math.min(...ivs);
    const cands = [];
    const n = ivs.length;
    if (span > 12) {                                 // wide shapes keep their spacing; try each octave of the bottom
      const base = h.c.root + Math.min(...ivs);
      for (let o = -3; o <= 3; o++) { const b = base + 12 * Math.round((center - span / 2 - base) / 12) + 12 * o; cands.push(ivs.map(i => b - Math.min(...ivs) + i).sort((a, c) => a - c)); }
    } else {
      for (let r = 0; r < n; r++) {                 // each inversion, stacked upwards in close position
        const order = pcs.slice(r).concat(pcs.slice(0, r));
        for (let o = -2; o <= 2; o++) {
          let b = order[0] + 12 * (Math.round((center - 6 - order[0]) / 12) + o);
          const v = [b];
          for (let k = 1; k < n; k++) { let x = order[k] + 12 * Math.floor(v[k - 1] / 12); while (x <= v[k - 1]) x += 12; v.push(x); }
          cands.push(v);
        }
      }
    }
    let best = null, bc = 1e9;
    for (const v of cands) {
      let cost = 0;
      const lowest = v[0], top = v[v.length - 1];
      if (lowest < lo) cost += (lo - lowest) * 2; if (top > hi + 7) cost += (top - hi - 7) * 2;
      if (prev && prev.length) {
        const m = Math.min(prev.length, v.length);
        for (let k = 0; k < m; k++) cost += Math.abs(v[k] - prev[k]) * 0.6;
        cost += Math.abs((lowest + top) / 2 - center) * (pull || 0.15);
      } else cost += Math.abs((lowest + top) / 2 - center) * 0.5;
      if (cost < bc) { bc = cost; best = v; }
    }
    return best;
  }

  function voiceKind(h, L, pad) {
    const r = hash(L.seed, H.VOICE, h.ci, pad ? 7 : 3);
    if (L.outside > 0.85 && r < (L.outside - 0.8) * 3) return 'cluster';
    if (L.outside > 0.55 && r < (L.outside - 0.5) * 1.6) return 'quartal';
    if (L.math > 0.45 && r < (L.math - 0.35) * 1.4) return 'open';
    if (pad) return L.jazz > 0.3 ? 'guide' : 'spread';
    if (L.jazz > 0.55) return r < 0.75 ? 'rootless' : 'shell';
    if (L.jazz > 0.3) return 'shell';
    return 'close';
  }

  function genComp(A, L, ctx) {
    const { step, lo, hi, hm, center } = ctx;
    const changes = new Set(A.chords.map(c => Math.round(c.t0 / step)));
    const ons = rhythm(A, L, step, { bonus: i => changes.has(i) ? 0.4 * (1 - L.jazz * 0.6) : 0 });
    const notes = []; let prev = null, lastH = null, lastKind = null;
    for (const o of ons) {
      const h = hm(o.t), Y = L.line.mode === 'follow' ? lineY(L.line, o.t) : null;
      let v;
      if (h === lastH && prev && Y == null && hash(L.seed, H.VOICE, o.cid, o.j) > 0.25) v = prev;
      else {
        const kind = voiceKind(h, L, false);
        v = Y != null ? voice(h, voicingSet(h, L, kind), null, Y, Math.round(Y - (hi - lo) / 2), Math.round(Y + (hi - lo) / 2))
                      : voice(h, voicingSet(h, L, kind), h === lastH ? null : prev, center, lo, hi);
        lastKind = kind;
      }
      prev = v; lastH = h;
      const group = { o, t: o.t, h, chord: v };
      o.note = group;
      for (const n of v) notes.push({ o, t: o.t, n, h, g: group });
    }
    return notes;
  }

  function genPad(A, L, ctx) {
    const { lo, hi, hm, center } = ctx;
    const ons = [];
    for (const c of A.chords) {
      ons.push({ t: c.t0, w: 1, cid: A.chords.indexOf(c), j: 0 });
      const every = L.density > 0.66 ? A.bar / 4 : L.density > 0.4 ? A.bar / 2 : L.density > 0.2 ? A.bar : 0;
      if (every) for (let t = c.t0 + every; t < c.t1 - EPS; t += every) ons.push({ t, w: 0.6, cid: A.chords.indexOf(c), j: Math.round((t - c.t0) / every) });
    }
    ons.sort((a, b) => a.t - b.t);
    const notes = []; let prev = null;
    for (const o of ons) {
      const h = hm(o.t), Y = L.line.mode === 'follow' ? lineY(L.line, o.t) : null;
      const v = Y != null ? voice(h, voicingSet(h, L, voiceKind(h, L, true)), null, Y, Math.round(Y - (hi - lo) / 2), Math.round(Y + (hi - lo) / 2))
                          : voice(h, voicingSet(h, L, voiceKind(h, L, true)), prev, center, lo, hi);
      prev = v;
      for (const n of v) notes.push({ o, t: o.t, n, h });
    }
    return notes;
  }

  function genEcho(A, L, ctx) {
    const { step, hm } = ctx;
    const delay = (DELAYS[L.delay] || DELAYS['0'])[1](A);
    const src = L.src === 'all' ? A.notes.filter(n => n.ch !== 9) : L.src === 'bass' ? botOf(A) : topOf(A);
    const out = [];
    const steps = HSTEPS[L.harmony] || 0, semis = HSEMI[L.harmony] || 0;
    src.forEach((s, x) => {
      const pos = mod(s.t, A.bar);
      const w = metricW(pos, A);
      // fewer notes: weak ones go first
      if (L.density < 0.5 && hash(L.seed, H.DROP, x) < (0.5 - L.density) * 2 * (1.25 - w)) return;
      const h = hm(s.t);
      let p;
      const r = hash(L.seed, H.ECHO, x);
      if (L.outside > 0.7 && r < (L.outside - 0.7) * 3) p = s.n + [1, 6, 11, -1, -6][Math.floor(hash(L.seed, H.ECHO, x, 2) * 5)];
      else if (L.outside > 0.3 && r < (L.outside - 0.3) * 1.6) p = s.n + semis;
      else p = steps === 7 || steps === -7 ? s.n + semis : dShift(s.n, steps, h.scalePcs);
      if (L.math > 0 && hash(L.seed, H.OCT, x) < L.math * 0.3) p += hash(L.seed, H.OCT, x, 1) < 0.5 ? 12 : -12;
      if (L.oct) p += 12 * L.oct;
      let t = s.t + delay;
      if (L.math > 0 && hash(L.seed, H.DISP, x) < L.math * 0.55) t += step * (hash(L.seed, H.DISP, x, 1) < 0.5 ? 1 : 3);
      const Y = L.line.mode === 'follow' ? lineY(L.line, mod(t, A.len)) : null;
      if (Y != null) p = fold(p, Math.round(Y) - 6, Math.round(Y) + 6);
      const d = s.d * L.length;
      const base = { o: { w, copy: false, cid: x, j: 0, gs: false }, t, n: p, v: s.v, d, h, fixed: true };
      out.push(base);
      // jazz: a chromatic grace note into notes on the beat
      if (L.jazz > 0 && w >= 0.7 && hash(L.seed, H.APP, x) < L.jazz * 0.6)
        out.push({ o: { w: 0.2, cid: x, j: 1 }, t: t - step, n: p + (hash(L.seed, H.APP, x, 1) < 0.7 ? -1 : 1), v: s.v * 0.6, d: step * 0.9, h, fixed: true, ghost: true });
      // repeat: ratchet the note on the grid while it sounds
      if (L.repeat > 0) {
        const max = Math.round(L.repeat * 6);
        let k = 1;
        for (let tt = t + step; tt < t + Math.max(s.d, step * 2) - EPS && k <= max; tt += step, k++) {
          if (hash(L.seed, H.STUT, x, k) > 0.35 + L.repeat * 0.6) continue;
          out.push({ o: { w: 0.3, cid: x, j: k + 1 }, t: tt, n: p, v: s.v * Math.pow(0.86, k), d: step * 0.8, h, fixed: true });
        }
        base.d = Math.min(base.d, step * 0.9);
      }
    });
    // more notes: passing tones between neighbours
    if (L.density > 0.5) {
      const base = out.filter(n => !n.ghost).sort((a, b) => a.t - b.t);
      for (let k = 0; k + 1 < base.length; k++) {
        const a = base[k], b = base[k + 1], gap = b.t - a.t;
        if (gap < step * 2 - EPS || hash(L.seed, H.PASS, k) > (L.density - 0.5) * 2) continue;
        const h = hm(a.t + step), dir = Math.sign(b.n - a.n) || 1;
        out.push({ o: { w: 0.3, cid: k, j: 9 }, t: b.t - step, n: dShift(b.n, -dir, h.scalePcs), v: a.v * 0.75, d: step * 0.9, h, fixed: true });
      }
    }
    for (const n of out) { n.t = mod(n.t, A.len); if (n.t + n.d > A.len) n.d = Math.max(step / 2, A.len - n.t); }
    return out;
  }

  // ---------- passes ----------
  function approachPass(A, L, notes, step, filter) {
    if (L.jazz <= 0) return;
    for (let k = 0; k + 1 < notes.length; k++) {
      const a = notes[k], b = notes[k + 1];
      if (filter && !filter(a, b)) continue;
      if (b.o.w < 0.7 || a.o.w >= 0.7 || b.t - a.t > step * 1.01 + EPS) continue;
      if (hash(L.seed, H.APP, a.o.cid, a.o.j) >= L.jazz * 0.6) continue;
      const below = hash(L.seed, H.APP, a.o.cid, a.o.j, 1) < 0.65;
      a.n = b.n + (below ? -1 : 1);
      a.approach = true;
      const z = notes[k - 1];       // enclosure: from the scale step above, then the half step below
      if (z && below && a.t - z.t <= step * 1.01 + EPS && z.o.w < 0.7 && hash(L.seed, H.APP, z.o.cid, z.o.j, 2) < L.jazz * 0.45) {
        z.n = dShift(b.n, 1, b.h.scalePcs); z.approach = true;
      }
    }
  }
  function outsidePass(A, L, notes, step, lo, hi) {
    const x = L.outside;
    if (x <= 0.15) return;
    for (let k = 0; k < notes.length; k++) {
      const n = notes[k];
      if (n.o.copy || n.approach) continue;
      if (n.o.w < 0.7 && hash(L.seed, H.OUT, n.o.cid, n.o.j) < (x - 0.15) * 0.5) {
        const nx = notes[k + 1];
        n.n += nx && nx.n < n.n ? -1 : 1;
      }
    }
    if (x > 0.5) {                                   // side-slip: a whole beat shoved a half step out, then back in
      const beats = new Map();
      for (const n of notes) { const b = Math.floor(n.t + EPS); if (!beats.has(b)) beats.set(b, []); beats.get(b).push(n); }
      for (const [b, ns] of beats) {
        if (hash(L.seed, H.SLIP, b) >= (x - 0.5) * 0.9) continue;
        const sh = hash(L.seed, H.SLIP, b, 1) < 0.6 ? 1 : -1;
        for (const n of ns) if (!n.o.copy && !(n.o.w >= 1 && Math.abs(n.h.c.t0 - n.t) < EPS)) n.n += sh;
      }
    }
    if (x > 0.78) {
      for (const n of notes) {
        if (n.o.copy) continue;
        const r = hash(L.seed, H.CHAOS, n.o.cid, n.o.j, n.t);
        if (r < (x - 0.78) * 2.2) n.n = lo + Math.floor(hash(L.seed, H.CHAOS, n.o.cid, n.o.j, 9) * (hi - lo + 1));
        else if (r < (x - 0.78) * 3.2) n.n += hash(L.seed, H.CHAOS, n.o.cid, 4) < 0.5 ? 12 : -12;
      }
    }
  }

  // ---------- the whole layer ----------
  function layer(A, L) {
    const R = ROLES[L.role] || ROLES.arp;
    const step = GRIDS[L.grid] || 0.25;
    const center = R.center + 12 * (L.oct || 0);
    const span = L.range || R.range || 14;
    const lo = Math.round(center - span / 2), hi = lo + span;
    const hm = harmonyFor(A, L);
    const ctx = { step, lo, hi, hm, center };
    let notes;
    switch (L.role) {
      case 'line': notes = genLine(A, L, ctx); break;
      case 'bass': notes = genBass(A, L, ctx); break;
      case 'comp': notes = genComp(A, L, ctx); break;
      case 'pad': notes = genPad(A, L, ctx); break;
      case 'echo': notes = genEcho(A, L, ctx); break;
      default: notes = genArp(A, L, ctx);
    }
    const stp = ctx.stepUsed || step;
    if (L.role === 'line' || L.role === 'bass') {
      outsidePass(A, L, notes, stp, lo, hi);
      approachPass(A, L, notes, stp);
    } else if (L.role === 'arp') outsidePass(A, L, notes, stp, lo, hi);

    // lengths: up to the next onset (chords and pads hold until their next hit)
    if (L.role !== 'echo') {
      const times = [...new Set(notes.map(n => n.t))].sort((a, b) => a - b);
      const nextT = new Map(); times.forEach((t, k) => nextT.set(t, k + 1 < times.length ? times[k + 1] : A.len));
      for (const n of notes) {
        const gap = Math.max(stp * 0.5, nextT.get(n.t) - n.t);
        n.d = Math.max(stp * 0.25, Math.min(gap, R.maxDur) * L.length * (L.length >= 0.99 ? 1 : 0.97));
      }
    }
    // feel: swing, accents, ghost notes, humanise
    const out = [];
    for (const n of notes) {
      let t = n.fixed ? n.t : swingT(n.t, L, stp);
      let d = n.d;
      if (!n.fixed && t !== n.t) d = Math.max(stp * 0.25, d - (t - n.t));
      const w = n.o.w == null ? 0.6 : n.o.w;
      let v = n.fixed ? n.v * (L.vel / 90) : L.vel * (0.72 + 0.28 * Math.min(1, w));
      if (n.o.gs && L.math > 0) v += L.math * 18;
      if (!n.fixed && L.jazz > 0 && w < 0.36 && hash(L.seed, H.GHOST, n.o.cid, n.o.j) < 0.6) v -= L.jazz * 34;
      if (n.approach) v -= 6;
      if (L.human > 0) {
        v += (hash(L.seed, H.VEL, n.o.cid, n.o.j, n.n) - 0.5) * 2 * L.human * 16;
        t += (hash(L.seed, H.HUM, n.o.cid, n.o.j, n.n) - 0.5) * 2 * L.human * 0.035;
        d *= 1 + (hash(L.seed, H.HDUR, n.o.cid, n.o.j) - 0.5) * L.human * 0.2;
      }
      t = Math.max(0, t);
      if (t >= A.len - EPS) continue;
      d = Math.min(d, A.len - t);
      out.push({ t, d: Math.max(0.01, d), n: clamp(Math.round(n.n), 0, 127), v: clamp(Math.round(v), 1, 127) });
    }
    // the drawn line: mute above, mute below, or keep only inside it
    const ln = L.line;
    let res = out;
    if (ln && ln.mode !== 'off' && ln.pts && ln.pts.length >= 2) {
      const x0 = ln.pts[0].x, x1 = ln.pts[ln.pts.length - 1].x;
      res = out.filter(n => {
        const inside = n.t >= x0 - EPS && n.t <= x1 + EPS;
        if (ln.only && !inside) return false;
        if (!inside) return true;
        const y = lineY(ln, n.t);
        if (ln.mode === 'above') return n.n <= y + 0.5;
        if (ln.mode === 'below') return n.n >= y - 0.5;
        return true;
      });
    }
    return res.sort((a, b) => a.t - b.t || a.n - b.n);
  }


  // a clip to play with before loading one: ii–V–I turnarounds in C with a secondary dominant
  function demo() {
    const prog = [['C', 'maj7', 4], ['A', 'm7', 4], ['D', 'm7', 4], ['G', '7', 4], ['E', 'm7', 4], ['A', '7', 4], ['D', 'm7', 2], ['G', '7', 2], ['C', 'maj7', 4]];
    const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    const notes = []; let t = 0;
    for (const [r, q, d] of prog) {
      const root = PC[r], ivs = T.Q[q].iv;
      notes.push({ t, d, n: 36 + mod(root - 4, 12) + 4, v: 84, ch: 0, tr: 0 });
      for (const i of ivs) { const pc = mod(root + i, 12); notes.push({ t, d: d * 0.95, n: 52 + mod(pc - 4, 12), v: 72, ch: 0, tr: 0 }); }
      t += d;
    }
    const tune = [[76, 2], [74, 1], [72, 1], [72, 2], [71, 1], [69, 1], [69, 1], [72, 1], [77, 2], [77, 1], [76, 1], [74, 2], [79, 2], [76, 1], [74, 1], [73, 2], [76, 1], [79, 1], [77, 1], [81, 1], [79, 1], [77, 1], [76, 4]];
    t = 0;
    for (const [n, d] of tune) { notes.push({ t, d: d * 0.9, n, v: 92, ch: 1, tr: 1 }); t += d; }
    notes.sort((a, b) => a.t - b.t || a.n - b.n);
    return { name: 'demo', demo: true, ppq: 480, format: 1, tracks: [{ index: 0, name: 'Chords', notes: 41, channels: [0], drums: false }, { index: 1, name: 'Tune', notes: tune.length, channels: [1], drums: false }],
      notes, tempos: [{ t: 0, bpm: 100, us: 600000 }], timesig: { num: 4, den: 4, t: 0 }, keysig: null, end: 32 };
  }

  K.gen = { demo, ROLES, GRIDS, CYCLES, PATTERNS, HARMONY, DELAYS, SOURCES, PRESETS, newLayer, layer, lineY, hash, dShift, setNextId: n => { nextId = Math.max(nextId, n); } };
})(typeof window !== 'undefined' ? (window.K = window.K || {}) : (globalThis.K = globalThis.K || {}));
