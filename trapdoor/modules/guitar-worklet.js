// guitar-worklet.js — runs on the audio thread. Finds the pitch of one guitar note at a time,
// as soon as there is enough sound to be sure, and posts note on / off / bend messages.
//
// How it stays quick: the signal is filtered and decimated to ~16 kHz, then YIN pitch detection runs
// every 128 samples (~2.7 ms). Right after a pluck, the window grows with the fresh sound, so high
// notes are found within a few periods. Low notes need a longer window. An early guess is marked
// provisional and corrected if the full-length window disagrees.
//
// Chord mode: ~85 ms after a strum, an FFT of the fresh sound gives the strength of each of the
// 12 note names (a "chroma"). That is matched against chord shapes and the best one is sent as a
// voicing: bass note plus the chord in the octave above. At ~170 ms a longer look may correct it.

const FFT_N = 4096;
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// [suffix, intervals, penalty]: penalties make the plainer chord win a close call (maj7 is often a false
// reading, from overtones of the other notes)
const SHAPES = [['', [0, 4, 7], 0], ['m', [0, 3, 7], 0], ['7', [0, 4, 7, 10], 0], ['maj7', [0, 4, 7, 11], 0.04],
  ['m7', [0, 3, 7, 10], 0], ['sus4', [0, 5, 7], 0.04], ['sus2', [0, 2, 7], 0.04], ['dim', [0, 3, 6], 0.06], ['5', [0, 7], 0.05]];

function lowpass(sr, f, q) {
  const w = 2 * Math.PI * f / sr, c = Math.cos(w), a = Math.sin(w) / (2 * q), a0 = 1 + a;
  return { b0: (1 - c) / 2 / a0, b1: (1 - c) / a0, b2: (1 - c) / 2 / a0, a1: -2 * c / a0, a2: (1 - a) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
}
function bq(f, x) {
  const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y;
  return y;
}

class GuitarPitch extends AudioWorkletProcessor {
  constructor() {
    super();
    const sr = sampleRate;
    this.dec = Math.max(1, Math.round(sr / 16000));
    this.fs = sr / this.dec;
    this.ha = Math.exp(-2 * Math.PI * 40 / sr); this.hx = 0; this.hy = 0;   // DC / rumble blocker
    this.hpA = Math.exp(-2 * Math.PI * 2500 / sr); this.qx = 0; this.qy = 0; // pick-noise detector for strums
    this.hfE = 0; this.hfN = 0; this.hfHist = new Float32Array(8).fill(-140); this.hfi = 0;
    this.hfJump = 18; this.hfRel = 40;
    this.l1 = lowpass(sr, 2000, 0.541); this.l2 = lowpass(sr, 2000, 1.307); // 4th-order Butterworth
    this.dc = 0;
    this.buf = new Float32Array(16384); this.p = 0; this.total = 0;
    this.tauMin = Math.floor(this.fs / 1600);
    this.rise = 4;                                                // dB jump that counts as a new pluck
    this.hist = new Float32Array(8).fill(-120); this.hi = 0;
    this.open = false; this.onsetAt = -1e9; this.peak = -120; this.pending = false;
    this.cur = -1; this.curProv = false; this.lastN = -1; this.stable = 0;
    this.lastBend = 0; this.bendHop = 0; this.hops = 0;
    this.notePeak = -120; this.quietSince = -1;
    this.chords = false; this.chord = null; this.chordName = null; this.chordScore = 0; this.chordFix = false;
    this.cw1 = Math.round(this.fs * 0.085); this.cw2 = Math.round(this.fs * 0.17);
    this.fre = new Float32Array(FFT_N); this.fim = new Float32Array(FFT_N); this.mag = new Float32Array(FFT_N / 2);
    this.chroma = new Float64Array(12);
    this.rev = new Uint16Array(FFT_N); this.cosT = new Float32Array(FFT_N / 2); this.sinT = new Float32Array(FFT_N / 2);
    for (let i = 0, bits = Math.log2(FFT_N); i < FFT_N; i++) { let r = 0; for (let k = 0; k < bits; k++) r |= ((i >> k) & 1) << (bits - 1 - k); this.rev[i] = r; }
    for (let k = 0; k < FFT_N / 2; k++) { this.cosT[k] = Math.cos(2 * Math.PI * k / FFT_N); this.sinT[k] = Math.sin(2 * Math.PI * k / FFT_N); }
    this.set({ minHz: 78, gateDb: -50, chan: 0, bend: false, bendRange: 2, holdMs: 1000, quietDb: 20 });
    this.port.onmessage = e => this.set(e.data);
  }

  set(o) {
    if (o.minHz) {
      this.minHz = o.minHz;
      this.tauFull = Math.ceil(this.fs / o.minHz) + 2;
      this.d = new Float32Array(this.tauFull + 3);
      this.pkWin = Math.ceil(this.fs / o.minHz * 1.1);           // level = peak over just over one low-string cycle
      this.keep = Math.max(2 * this.tauFull + 16, Math.round(this.fs * 0.17) + 16);
    }
    if (o.gateDb != null) this.gate = o.gateDb;
    if (o.chan != null) this.chan = o.chan;
    if (o.bend != null) this.bendOn = o.bend;
    if (o.bendRange) this.bendRange = o.bendRange;
    if (o.rise) this.rise = o.rise;
    if (o.holdMs != null) this.hold = o.holdMs / 1000 * this.fs;   // how long it must stay quiet before the note ends
    if (o.quietDb != null) this.quietDb = o.quietDb;                 // "quiet" = this many dB below the pluck
    if (o.hfJump) this.hfJump = o.hfJump;
    if (o.hfRel) this.hfRel = o.hfRel;
    if (o.chords != null && o.chords !== this.chords) { this.release(); this.chords = o.chords; }
  }

  push(v) {
    if (this.p === this.buf.length) { this.buf.copyWithin(0, this.p - this.keep, this.p); this.p = this.keep; }
    this.buf[this.p++] = v; this.total++;
  }

  // YIN over the last W + tmax samples. Returns { hz, ap, tau } or null. Lower ap = more periodic.
  yin(W, tmax) {
    const b = this.buf, s = this.p - W - tmax, d = this.d;
    if (s < 0 || tmax <= this.tauMin + 1) return null;
    let run = 0;
    d[0] = 1;
    for (let tau = 1; tau <= tmax; tau++) {
      let sum = 0;
      for (let j = s, e = s + W; j < e; j++) { const x = b[j] - b[j + tau]; sum += x * x; }
      run += sum;
      d[tau] = run > 0 ? sum * tau / run : 1;
    }
    let tau = -1;
    for (let t = this.tauMin; t < tmax; t++) {
      if (d[t] < 0.15) { while (t + 1 < tmax && d[t + 1] < d[t]) t++; tau = t; break; }
    }
    if (tau < 0) {
      let m = 2;
      for (let t = this.tauMin; t < tmax; t++) if (d[t] < m) { m = d[t]; tau = t; }
    }
    if (tau < 1) return null;
    const a = d[tau - 1], c = d[tau + 1] ?? d[tau], m = d[tau], den = a + c - 2 * m;
    const shift = den > 0 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den))) : 0;
    return { hz: this.fs / (tau + shift), ap: m, tau };
  }

  analyse() {
    if (this.p < this.keep) return;
    this.hops++;
    const b = this.buf;
    let pk = 0;
    for (let i = this.p - this.pkWin; i < this.p; i++) { const a = b[i] < 0 ? -b[i] : b[i]; if (a > pk) pk = a; }
    const db = 20 * Math.log10(pk + 1e-9);
    const ago = this.hist[(this.hi + 4) & 7];          // ~4 blocks (≈11 ms) back
    this.hist[this.hi] = db; this.hi = (this.hi + 1) & 7;
    const hf = 10 * Math.log10(this.hfE / Math.max(1, this.hfN) + 1e-14);
    this.hfE = 0; this.hfN = 0;
    let hfMin = 1e9;
    for (let i = 0; i < 8; i++) if (this.hfHist[i] < hfMin) hfMin = this.hfHist[i];
    this.hfHist[this.hfi] = hf; this.hfi = (this.hfi + 1) & 7;
    this.dbg = { hf, jump: hf - hfMin, rel: hf - db };

    // gate with 6 dB of hysteresis, and onsets: the gate opening, or a quick jump in level
    const wasOpen = this.open;
    if (db > this.gate) this.open = true; else if (db < this.gate - 6) this.open = false;
    const now = this.total;
    const struck = this.chords ? (hf - hfMin > this.hfJump && hf > db - this.hfRel) : db - ago > this.rise;
    if (this.open && (!wasOpen || struck) && now - this.onsetAt > this.fs * (this.chords ? 0.12 : 0.06)) {
      this.onsetAt = now; this.peak = db; this.pending = true; this.stable = 0; this.lastN = -1;
    }
    const since = now - this.onsetAt;
    if (since < this.fs * 0.025) this.peak = Math.max(this.peak, db);

    let r = null, prov = false;
    if (this.chords) {
      if (this.open && this.pending && since >= this.cw1) {
        this.pending = false;
        const c = this.detectChord(this.cw1);
        if (c) { this.chordOn(c, since, false); this.chordFix = true; }
      } else if (this.open && this.chordFix && this.chord && since >= this.cw2) {
        this.chordFix = false;
        const c = this.detectChord(this.cw2);
        if (c && c.name !== this.chordName && c.score > this.chordScore + 0.03) this.chordOn(c, -1, true);
      }
    } else if (this.open) {
      const fresh = Math.min(since, this.p);
      const W = Math.min(this.tauFull, Math.floor(fresh / 2));
      if (W >= this.tauMin * 2) {
        const tmax = Math.min(this.tauFull, fresh - W);
        prov = W < this.tauFull;
        r = this.yin(W, tmax);
        if (r && (r.ap > (prov ? 0.1 : 0.2) || (prov && r.tau > tmax * 0.85) || r.hz < this.minHz * 0.97)) r = null;
      }
    }

    if (r && !this.chords) {
      const f = 69 + 12 * Math.log2(r.hz / 440), note = Math.round(f);
      this.stable = note === this.lastN ? this.stable + 1 : 1;
      this.lastN = note;
      if (this.stable >= 2) {
        if (this.pending) this.noteOn(note, prov, since);            // new notes only start on a pluck
        else if (this.cur < 0) { /* ringing or room sound after a note ended: ignore */ }
        else if (note !== this.cur) {
          const dev = f - this.cur;
          if (this.bendOn && !this.curProv && Math.abs(dev) <= this.bendRange + 0.4) this.bend(dev);
          else if (this.curProv || (this.stable >= 3 && db > this.gate + 6)) this.noteOn(note, prov, -1);
        } else {
          if (!prov) this.curProv = false;
          if (this.bendOn) this.bend(f - this.cur);
        }
      }
    } else { this.stable = 0; this.lastN = -1; }

    if (this.pending && since > this.fs * 0.1) this.pending = false;
    const on = this.cur >= 0 || this.chord;
    if (on && !this.open) this.release();
    else if (on) {                                              // squelch: end the note after a stretch of relative quiet
      if (db > this.notePeak) this.notePeak = db;
      if (db < this.notePeak - this.quietDb) {
        if (this.quietSince < 0) this.quietSince = now;
        else if (now - this.quietSince >= this.hold) this.release();
      } else this.quietSince = -1;
    }

    if (this.hops % 10 === 0) this.port.postMessage({ t: 'm', db, hz: r ? r.hz : 0, ap: r ? r.ap : 1, on: this.cur, chord: this.chordName });
  }

  noteOn(n, prov, since) {
    if (this.cur >= 0) this.port.postMessage({ t: 'off', n: this.cur });
    const v = Math.round(Math.max(1, Math.min(127, 24 + (this.peak - this.gate) * 103 / 42)));
    this.cur = n; this.curProv = prov; this.pending = false; this.lastBend = 0;
    this.notePeak = since >= 0 ? this.peak : this.notePeak; this.quietSince = -1;
    this.port.postMessage({ t: 'on', n, v, ms: since >= 0 ? since / this.fs * 1000 : null, prov });
  }
  noteOff() {
    this.port.postMessage({ t: 'off', n: this.cur });
    this.cur = -1; this.curProv = false; this.pending = false; this.lastBend = 0; this.quietSince = -1;
  }
  release() {
    if (this.chord) { this.port.postMessage({ t: 'chordoff' }); this.chord = null; this.chordName = null; this.chordFix = false; this.quietSince = -1; }
    if (this.cur >= 0) this.noteOff();
  }

  // ---- chords ----
  fft(re, im) {
    const n = FFT_N, rev = this.rev, cs = this.cosT, sn = this.sinT;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j, b = a + half;
          const tr = re[b] * cs[k] + im[b] * sn[k], ti = im[b] * cs[k] - re[b] * sn[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
  }
  detectChord(W) {
    if (this.p < W) return null;
    const re = this.fre, im = this.fim, mag = this.mag, b = this.buf, s = this.p - W, fs = this.fs, N = FFT_N;
    re.fill(0); im.fill(0);
    for (let i = 0; i < W; i++) re[i] = b[s + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (W - 1)));
    this.fft(re, im);
    const kLo = Math.ceil(70 * N / fs), kHi = Math.min(N / 2 - 2, Math.floor(1900 * N / fs));
    let mx = 0;
    for (let k = kLo - 1; k <= kHi + 1; k++) { mag[k] = Math.hypot(re[k], im[k]); if (k >= kLo && k <= kHi && mag[k] > mx) mx = mag[k]; }
    if (mx <= 0) return null;
    const ch = this.chroma; ch.fill(0);
    let bass = -1, bassF = 1e9;
    const pk = [];                                     // spectral peaks: [freq, magnitude, pitch]
    for (let k = kLo; k <= kHi; k++) {
      const m = mag[k];
      if (m < mx * 0.03 || m <= mag[k - 1] || m < mag[k + 1]) continue;
      const a = Math.log(mag[k - 1] + 1e-12), c = Math.log(mag[k + 1] + 1e-12), den = a - 2 * Math.log(m) + c;
      const d = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)) : 0;
      const f = (k + d) * fs / N;
      pk.push([f, m, 69 + 12 * Math.log2(f / 440)]);
    }
    for (const [f, m, p] of pk) {
      const r = Math.round(p), dev = Math.abs(p - r);
      if (dev > 0.4) continue;
      let w = Math.sqrt(m / mx) * (1 - dev * 1.5);
      if (f > 500) w *= 500 / f;                       // upper partials mostly echo the lower notes
      const pc = ((r % 12) + 12) % 12;
      ch[pc] += w;
      if (f < 330 && m > mx * 0.12 && f < bassF) { bassF = f; bass = pc; }
    }
    let norm = 0;
    for (let i = 0; i < 12; i++) norm += ch[i] * ch[i];
    norm = Math.sqrt(norm);
    if (!norm) return null;
    let best = null;
    for (let root = 0; root < 12; root++) {
      for (const [suf, iv, pen] of SHAPES) {
        let sum = 0;
        for (const i of iv) sum += ch[(root + i) % 12];
        let score = sum / Math.sqrt(iv.length) / norm - pen;
        if (bass === root) score += 0.06;
        else if (bass >= 0 && iv.some(i => (root + i) % 12 === bass)) score += 0.02;
        if (!best || score > best.score) best = { root, suf, iv, score };
      }
    }
    if (best.score < 0.6) return null;
    const pcs = best.iv.map(i => (best.root + i) % 12);
    const bassPc = bass >= 0 && pcs.includes(bass) ? bass : best.root;
    const notes = [40 + ((bassPc - 4 + 12) % 12)];
    for (const pc of pcs) notes.push(52 + ((pc - 4 + 12) % 12));
    notes.sort((x, y) => x - y);
    const name = NAMES[best.root] + best.suf + (bassPc !== best.root ? '/' + NAMES[bassPc] : '');
    return { name, notes, score: best.score };
  }
  chordOn(c, since, fix) {
    if (this.cur >= 0) this.noteOff();
    const v = Math.round(Math.max(1, Math.min(127, 24 + (this.peak - this.gate) * 103 / 42)));
    if (since >= 0) this.notePeak = this.peak;
    this.chord = c.notes; this.chordName = c.name; this.chordScore = c.score; this.quietSince = -1;
    this.port.postMessage({ t: 'chord', notes: c.notes, name: c.name, v, fix, ms: since >= 0 ? since / this.fs * 1000 : null });
  }
  bend(dev) {
    if (Math.abs(dev - this.lastBend) < 0.03 || this.hops - this.bendHop < 2) return;
    this.lastBend = dev; this.bendHop = this.hops;
    this.port.postMessage({ t: 'bend', st: Math.max(-this.bendRange, Math.min(this.bendRange, dev)) });
  }

  process(inputs) {
    const ins = inputs[0];
    if (ins && ins.length) {
      const x = ins[Math.min(this.chan, ins.length - 1)];
      for (let i = 0; i < x.length; i++) {
        const v = x[i], h = v - this.hx + this.ha * this.hy;
        this.hx = v; this.hy = h;
        const q = this.hpA * (this.qy + v - this.qx); this.qx = v; this.qy = q; this.hfE += q * q; this.hfN++;
        const y = bq(this.l2, bq(this.l1, h));
        if (++this.dc >= this.dec) { this.dc = 0; this.push(y); }
      }
      this.analyse();
    }
    return true;
  }
}

registerProcessor('guitar-pitch', GuitarPitch);
