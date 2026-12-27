// guitar-worklet.js — runs on the audio thread. Finds the pitch of one guitar note at a time,
// as soon as there is enough sound to be sure, and posts note on / off / bend messages.
//
// How it stays quick: the signal is filtered and decimated to ~16 kHz, then YIN pitch detection runs
// every 128 samples (~2.7 ms). Right after a pluck, the window grows with the fresh sound, so high
// notes are found within a few periods. Low notes need a longer window. An early guess is marked
// provisional and corrected if the full-length window disagrees.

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
    this.set({ minHz: 78, gateDb: -50, chan: 0, bend: false, bendRange: 2, holdMs: 1000, quietDb: 20 });
    this.port.onmessage = e => this.set(e.data);
  }

  set(o) {
    if (o.minHz) {
      this.minHz = o.minHz;
      this.tauFull = Math.ceil(this.fs / o.minHz) + 2;
      this.d = new Float32Array(this.tauFull + 3);
      this.pkWin = Math.ceil(this.fs / o.minHz * 1.1);           // level = peak over just over one low-string cycle
      this.keep = 2 * this.tauFull + 16;
    }
    if (o.gateDb != null) this.gate = o.gateDb;
    if (o.chan != null) this.chan = o.chan;
    if (o.bend != null) this.bendOn = o.bend;
    if (o.bendRange) this.bendRange = o.bendRange;
    if (o.rise) this.rise = o.rise;
    if (o.holdMs != null) this.hold = o.holdMs / 1000 * this.fs;   // how long it must stay quiet before the note ends
    if (o.quietDb != null) this.quietDb = o.quietDb;                 // "quiet" = this many dB below the pluck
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

    // gate with 6 dB of hysteresis, and onsets: the gate opening, or a quick jump in level
    const wasOpen = this.open;
    if (db > this.gate) this.open = true; else if (db < this.gate - 6) this.open = false;
    const now = this.total;
    if (this.open && (!wasOpen || db - ago > this.rise) && now - this.onsetAt > this.fs * 0.06) {
      this.onsetAt = now; this.peak = db; this.pending = true; this.stable = 0; this.lastN = -1;
    }
    const since = now - this.onsetAt;
    if (since < this.fs * 0.025) this.peak = Math.max(this.peak, db);

    let r = null, prov = false;
    if (this.open) {
      const fresh = Math.min(since, this.p);
      const W = Math.min(this.tauFull, Math.floor(fresh / 2));
      if (W >= this.tauMin * 2) {
        const tmax = Math.min(this.tauFull, fresh - W);
        prov = W < this.tauFull;
        r = this.yin(W, tmax);
        if (r && (r.ap > (prov ? 0.1 : 0.2) || (prov && r.tau > tmax * 0.85) || r.hz < this.minHz * 0.97)) r = null;
      }
    }

    if (r) {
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
    if (this.cur >= 0 && !this.open) this.noteOff();
    if (this.cur >= 0) {                                        // end the note after a stretch of relative quiet
      if (db > this.notePeak) this.notePeak = db;
      if (db < this.notePeak - this.quietDb) {
        if (this.quietSince < 0) this.quietSince = now;
        else if (now - this.quietSince >= this.hold) this.noteOff();
      } else this.quietSince = -1;
    }

    if (this.hops % 10 === 0) this.port.postMessage({ t: 'm', db, hz: r ? r.hz : 0, ap: r ? r.ap : 1, on: this.cur });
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
        const y = bq(this.l2, bq(this.l1, h));
        if (++this.dc >= this.dec) { this.dc = 0; this.push(y); }
      }
      this.analyse();
    }
    return true;
  }
}

registerProcessor('guitar-pitch', GuitarPitch);
