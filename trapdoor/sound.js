/* trapdoor built-in sound — plays what the hub sends when no MIDI output is chosen, so the page works
   on its own: on a phone, or on a computer without Soundtrap.
   - Grand piano: Salamander Grand Piano by Alexander Holm (CC BY 3.0), loaded from tonejs.github.io.
   - Acoustic guitar and power ballad electric: plucked-string models (extended Karplus–Strong) on the
     audio thread, so they follow pitch bend (and the Microtonal card's quarter tones) smoothly.
     The electric is fed back to itself, so a held note sings on until you let go, with a slow vibrato.
   - Euclid's hits, and anything on channel 10, can play as a small synthesized drum kit. */
(() => {
  'use strict';
  const T = window.trapdoor;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!T || !T.module || !T.local) return;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const hz = n => 440 * Math.pow(2, (n - 69) / 12);
  const INSTRUMENTS = [['piano', 'Grand piano'], ['acoustic', 'Acoustic guitar'], ['electric', 'Power ballad electric']];
  const SAMPLE_URL = 'https://tonejs.github.io/audio/salamander/';
  const SAMPLES = [];             // every minor third from A0 to C8, named the way the set names them
  for (let m = 21; m <= 108; m += 3) SAMPLES.push([m, { 0: 'C', 3: 'Ds', 6: 'Fs', 9: 'A' }[m % 12] + (Math.floor(m / 12) - 1)]);

  // ---------- the string model, on the audio thread ----------
  // This function is never run here: its source is loaded into an AudioWorklet.
  function stringsWorklet() {
    const SIZE = 8192, MASK = SIZE - 1, SR = sampleRate;
    const SMOOTH = 1 - Math.exp(-1 / (0.003 * SR));    // pitch changes glide over ~3 ms, so bends don't click
    const DAMP = 1 - Math.exp(-1 / (0.008 * SR));      // and damping comes in over ~8 ms, so letting go doesn't click
    const ENV = 1 / (0.03 * SR);
    const RDC = 1 - 2 * Math.PI * 0.5 / SR;            // DC blocker in the electric's loop (its gain goes over 1)
    const cl = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

    // Loop filter for a given ring time (T60) at the fundamental and up at ~3 kHz,
    // and the loop delay that keeps the string in tune with that filter in it.
    function tune(v, t60f, t60h) {
      const f = v.f, wf = 2 * Math.PI * f / SR;
      const wh = 2 * Math.PI * Math.min(Math.max(3000, 3 * f), 0.42 * SR) / SR;
      const gf = Math.pow(10, -3 / (t60f * f)), gh = Math.pow(10, -3 / (t60h * f));
      const R2 = Math.pow(Math.min(0.999999, gh / gf), 2), c = Math.cos(wh);
      const B = 2 * (1 - R2 * c) / (1 - R2);
      const a = cl((B - Math.sqrt(Math.max(0, B * B - 4))) / 2, 0, 0.97);
      v.a = a;
      v.g = gf * Math.sqrt(1 - 2 * a * Math.cos(wf) + a * a) / (1 - a);
      v.D0 = SR / f - Math.atan2(a * Math.sin(wf), 1 - a * Math.cos(wf)) / wf;
    }

    class Strings extends AudioWorkletProcessor {
      constructor() {
        super();
        this.voices = Array.from({ length: 24 }, () => ({ buf: new Float32Array(SIZE), free: true }));
        this.q = []; this.bend = new Float64Array(16).fill(1); this.tmp = new Float32Array(SIZE); this.clock = 0;
        this.port.onmessage = e => { for (const m of [].concat(e.data)) this.add(m); };
      }
      add(m) {
        if (m.t === 'release' || m.t === 'cut') { this.q.length = 0; this.run(m); return; }
        let i = this.q.length;
        while (i && this.q[i - 1].at > m.at) i--;
        this.q.splice(i, 0, m);
      }
      run(m) {
        if (m.t === 'on') this.pluck(m);
        else if (m.t === 'off') { const v = this.find(m.key); if (v && !v.released) this.release(v); }
        else if (m.t === 'bend') this.bend[m.ch] = m.r;
        else if (m.t === 'release') { for (const v of this.voices) if (!v.free && !v.released) this.release(v); }
        else if (m.t === 'cut') { for (const v of this.voices) v.free = true; this.bend.fill(1); }
      }
      find(key) { for (const v of this.voices) if (!v.free && v.key === key) return v; return null; }
      steal() {
        let best = null;
        for (const v of this.voices) if (!best || (v.released && !best.released) || (v.released === best.released && v.age < best.age)) best = v;
        return best;
      }
      pluck(m) {
        let v = this.find(m.key);
        const again = !!v;
        if (!v) {
          v = this.voices.find(x => x.free) || this.steal();
          v.buf.fill(0); v.w = 0; v.lp = 0; v.dx = 0; v.dy = 0; v.env = 0; v.ph = 0;
        }
        Object.assign(v, { free: false, released: false, key: m.key, ch: m.ch, el: m.inst === 1, f: cl(m.f, 20, 5000), n: 0, age: this.clock++ });
        if (v.el) tune(v, 14, 1.4);
        else { const t = cl(7 * Math.pow(2, -(m.note - 40) / 22), 0.8, 9); tune(v, t, Math.min(t * 0.4, 1)); }
        v.Dt = v.D0 / this.bend[v.ch];
        if (!again) { v.Dc = v.Dt; v.ac = v.a; v.gc = v.g; }

        // The pick: a triangle bent at the pluck point, plus some noise, softened more for quieter notes.
        const vel = cl(m.vel / 127, 0, 1), L = Math.min(SIZE - 8, Math.ceil(v.Dc) + 2), e = this.tmp;
        const apex = Math.max(1, Math.round((v.el ? 0.13 : 0.21) * L)), noise = v.el ? 0.5 : 0.3;
        for (let j = 0; j < L; j++) e[j] = (j < apex ? j / apex : (L - j) / (L - apex)) + (Math.random() * 2 - 1) * noise;
        const k = v.el ? 0.18 + 0.6 * vel * vel : 0.05 + 0.55 * vel * vel;
        let y = e[0];
        for (let j = 0; j < L; j++) { y += k * (e[j] - y); e[j] = y; }
        y = e[L - 1];
        for (let j = L - 1; j >= 0; j--) { y += k * (e[j] - y); e[j] = y; }
        let mean = 0, peak = 1e-9;
        for (let j = 0; j < L; j++) mean += e[j];
        mean /= L;
        for (let j = 0; j < L; j++) { e[j] -= mean; peak = Math.max(peak, Math.abs(e[j])); }
        const amp = (v.el ? 0.5 : 0.6) * Math.pow(vel, 1.5);
        if (again) for (let i = 0; i < SIZE; i++) v.buf[i] *= 0.3;     // the pick stops the string for a moment
        for (let j = 0; j < L; j++) v.buf[(v.w - L + j) & MASK] += e[j] * amp / peak;
        v.tgt = amp * 0.2;          // the level the electric settles at while it's held
      }
      release(v) { v.released = true; tune(v, v.el ? 0.22 : 0.2, v.el ? 0.1 : 0.08); }

      process(_, outs) {
        const a = outs[0][0], b = outs[1][0], N = a.length;
        a.fill(0); b.fill(0);
        let pos = 0;
        while (pos < N) {
          let end = N;
          while (this.q.length) {
            const fr = Math.round((this.q[0].at - currentTime) * SR);
            if (fr <= pos) { this.run(this.q.shift()); continue; }
            if (fr < N) end = fr;
            break;
          }
          this.render(a, b, pos, end);
          pos = end;
        }
        return true;
      }
      render(a, b, from, to) {
        for (const v of this.voices) {
          if (v.free) continue;
          const out = v.el ? b : a, buf = v.buf, A = v.a, el = v.el;
          let vib = 1, g = v.g;
          if (el && !v.released) {
            const s = v.n / SR, depth = 0.0115 * cl((s - 0.45) / 0.9, 0, 1);     // vibrato fades in after the pick
            v.ph += 2 * Math.PI * 5.3 * (to - from) / SR;
            vib = 1 + depth * Math.sin(v.ph);
            if (v.n > 0.12 * SR) g *= 1 + 1.6 * (Math.min(3, v.tgt / (v.env + 1e-9)) - 1) / v.f;   // feedback: sustain
          }
          const Dt = v.D0 / this.bend[v.ch] / vib;
          let w = v.w, Dc = v.Dc, lp = v.lp, dx = v.dx, dy = v.dy, env = v.env, Ac = v.ac, G = v.gc;
          for (let i = from; i < to; i++) {
            Dc += (Dt - Dc) * SMOOTH;
            Ac += (A - Ac) * DAMP; G += (g - G) * DAMP;
            const p = w - Dc, ip = Math.floor(p), t = p - ip;
            const x0 = buf[(ip - 1) & MASK], x1 = buf[ip & MASK], x2 = buf[(ip + 1) & MASK], x3 = buf[(ip + 2) & MASK];
            const x = x1 + 0.5 * t * (x2 - x0 + t * (2 * x0 - 5 * x1 + 4 * x2 - x3 + t * (3 * (x1 - x2) + x3 - x0)));
            lp += (1 - Ac) * (x - lp);
            let y = lp * G;
            if (el) {
              dy = y - dx + RDC * dy; dx = y; y = dy;
              y = y > 1.5 ? 1.5 : y < -1.5 ? -1.5 : y;
              y = y * (27 + y * y) / (27 + 9 * y * y);
            }
            buf[w] = y; w = (w + 1) & MASK;
            out[i] += y;
            env += (Math.abs(y) - env) * ENV;
          }
          v.w = w; v.Dc = Dc; v.lp = lp; v.dx = dx; v.dy = dy; v.env = env; v.ac = Ac; v.gc = G; v.n += to - from;
          if ((v.released || !el) && env < 2e-5 && v.n > 0.05 * SR) v.free = true;
        }
      }
    }
    registerProcessor('trapdoor-strings', Strings);
  }

  // ---------- the engine, on the page ----------
  const E = {
    ctx: null, ready: false, outName: null, ui: null, power: null,
    samples: new Map(), loading: null, loaded: 0, failed: 0,
    chs: Array.from({ length: 16 }, () => ({ ratio: 1, range: 2, rpn: [127, 127], pedal: false, pedaled: new Set() })),
    held: new Map(), kind: new Map(), lastOn: new Map(), piano: new Map(), drums: [], openHat: null,
    msgs: [], strum: { t: -1, k: 0 }, off: null, lastP: 0,

    enabled() { return !this.power || this.power.checked; },
    live() { return this.enabled() && (!this.outName || (this.ui && this.ui.also.value)); },

    // core asks this whenever its status line changes
    label(outName) {
      this.outName = outName || null;
      this.paint();
      return this.live() ? 'this device' : null;
    },
    paint() {
      if (!this.ui) return;
      const o = this.outName;
      let t = !this.enabled() ? 'Off.'
        : o && !this.ui.also.value ? 'Quiet: notes are going to ' + o + '.'
        : 'Playing here' + (o ? ' and to ' + o : ', because no MIDI output is chosen') + '.';
      if (this.loading && this.ui.inst.value === 'piano') {
        const n = SAMPLES.length;
        t += this.failed === n ? ' The piano samples didn’t load, so piano notes use the guitar sound.'
          : this.loaded < n ? ' Loading piano ' + this.loaded + '/' + n + '…' : '';
      }
      if (this.ctx && this.ctx.state !== 'running' && this.live()) t += ' Tap anywhere to start the sound.';
      if (this.ui.info.textContent !== t) this.ui.info.textContent = t;
    },

    // ---------- audio graph ----------
    ensure() {
      if (this.ctx) { if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {}); return this.ctx; }
      if (!AC) return null;
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}   // iPhone: ignore the silent switch
      let c;
      try { c = this.ctx = new AC({ latencyHint: 'interactive' }); } catch { return null; }
      c.onstatechange = () => this.paint();
      c.resume().catch(() => {});
      const node = (make, props) => { const n = make; for (const k in props) { if (n[k] instanceof AudioParam) n[k].value = props[k]; else n[k] = props[k]; } return n; };
      // (for lowpass and highpass, Q is a resonance in dB: -3 is a plain Butterworth slope)
      const biq = (type, frequency, gain = 0, Q = /pass$/.test(type) && type !== 'bandpass' ? -3 : 0.7) => node(c.createBiquadFilter(), { type, frequency, gain, Q });
      const gain = v => node(c.createGain(), { gain: v });
      const chain = (...ns) => { for (let i = 0; i < ns.length - 1; i++) ns[i].connect(ns[i + 1]); return ns[ns.length - 1]; };

      // master: volume → limiter → speakers, with one shared reverb
      this.limiter = node(c.createDynamicsCompressor(), { threshold: -6, knee: 6, ratio: 12, attack: 0.002, release: 0.2 });
      this.master = gain(this.vol());
      chain(this.master, this.limiter, c.destination);
      this.reverb = c.createConvolver();
      this.reverb.buffer = this.room(2.6);
      chain(this.reverb, gain(0.9), this.master);
      const bus = (level, verb) => { const g = gain(level); g.connect(this.master); chain(g, gain(verb), this.reverb); return g; };

      this.pianoBus = bus(3.6, 0.22);   // the samples are quiet
      this.drumBus = bus(0.75, 0.06);
      const acBus = bus(0.8, 0.15), elBus = bus(0.6, 0.3);

      // acoustic: a guitar body's resonances
      this.acIn = gain(1);
      chain(this.acIn, biq('highpass', 70), biq('peaking', 105, 6, 1.4), biq('peaking', 230, 2, 1.2),
        biq('peaking', 3000, 2.5, 0.9), biq('highshelf', 8000, 3), gain(0.9), acBus);

      // electric: drive into a tanh amp, a speaker cabinet, then a dotted-eighth echo and a big room
      this.elIn = gain(1);
      const shaper = node(c.createWaveShaper(), { oversample: '4x' });
      const curve = new Float32Array(2048), K = 16, bias = 0.25, nb = Math.tanh(bias), norm = Math.tanh(K + bias) - nb;
      for (let i = 0; i < curve.length; i++) { const x = i / (curve.length - 1) * 2 - 1; curve[i] = (Math.tanh(K * x + bias) - nb) / norm; }
      shaper.curve = curve;
      const amp = chain(this.elIn, biq('highpass', 120), gain(2.2), shaper, biq('highpass', 70), biq('lowpass', 5200),
        biq('lowpass', 5200), biq('peaking', 1700, 4, 1), biq('lowshelf', 200, 4), gain(0.2));
      amp.connect(elBus);
      const echo = node(c.createDelay(1), { delayTime: 0.38 }), fb = gain(0.3), wet = gain(0.2);
      chain(amp, echo, biq('lowpass', 3200), fb, echo);
      chain(echo, wet, elBus);

      this.noise = c.createBuffer(1, c.sampleRate, c.sampleRate);
      const nd = this.noise.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

      if (c.audioWorklet) {
        const url = URL.createObjectURL(new Blob(['(' + stringsWorklet.toString() + ')()'], { type: 'text/javascript' }));
        c.audioWorklet.addModule(url).then(() => {
          this.strings = new AudioWorkletNode(c, 'trapdoor-strings', { numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [1, 1] });
          this.strings.connect(this.acIn, 0);
          this.strings.connect(this.elIn, 1);
          this.ready = true;
          this.flush();
        }).catch(e => { console.warn('trapdoor sound: no string model', e); });
      }
      this.paint();
      return c;
    },
    vol() { const v = this.ui ? this.ui.vol.value : 80; return Math.pow(v / 100, 2) * 1.2; },
    room(sec) {
      const c = this.ctx, sr = c.sampleRate, len = Math.round(sr * sec), ir = c.createBuffer(2, len, sr);
      for (let ch = 0; ch < 2; ch++) {
        const d = ir.getChannelData(ch);
        let lp = 0;
        for (let i = Math.round(sr * 0.012); i < len; i++) {
          lp += (0.85 - 0.6 * i / len) * (Math.random() * 2 - 1 - lp);
          d[i] = lp * Math.pow(10, -3 * i / len);
        }
      }
      return ir;
    },

    // performance.now() milliseconds → audio clock seconds. The audio clock moves in steps, so keep
    // the largest offset seen (lightly decayed, for drift): that removes the steps' jitter.
    time(at) {
      const c = this.ctx, nowP = performance.now() / 1000;
      if (c.state !== 'running') { this.off = null; return c.currentTime; }
      const m = c.currentTime - nowP;
      this.off = this.off == null || m > this.off ? m : Math.max(m, this.off - (nowP - this.lastP) * 0.002);
      this.lastP = nowP;
      return Math.max(c.currentTime, (at == null ? nowP : at / 1000) + this.off);
    },
    post(m) { this.msgs.push(m); if (this.msgs.length === 1) queueMicrotask(() => this.flush()); },
    flush() { if (this.ready && this.msgs.length) { this.strings.port.postMessage(this.msgs); this.msgs = []; } },

    // ---------- piano samples ----------
    loadPiano() {
      if (this.loading || !this.ctx) return;
      const c = this.ctx, list = SAMPLES.slice().sort((a, b) => Math.abs(a[0] - 62) - Math.abs(b[0] - 62));
      this.loading = true;
      const go = async () => {          // four at a time, nearest middle C first
        while (list.length) {
          const [m, name] = list.shift();
          try {
            const r = await fetch(SAMPLE_URL + name + '.mp3');
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const bytes = await r.arrayBuffer();
            const raw = await new Promise((ok, no) => c.decodeAudioData(bytes, ok, no));
            this.samples.set(m, this.trim(raw, m));
          } catch { this.failed++; }
          this.loaded++; this.paint();
        }
      };
      for (let i = 0; i < 4; i++) go();
    },
    trim(buf, m) {            // long low notes are cut (with a fade) to keep memory down on phones
      const sec = m <= 45 ? 10 : m <= 69 ? 8 : m <= 84 ? 5 : 3.5, sr = buf.sampleRate;
      const len = Math.min(buf.length, Math.round(sec * sr));
      if (len === buf.length) return buf;
      const out = this.ctx.createBuffer(buf.numberOfChannels, len, sr), fade = Math.round(0.4 * sr);
      for (let ch = 0; ch < buf.numberOfChannels; ch++) {
        const d = out.getChannelData(ch);
        d.set(buf.getChannelData(ch).subarray(0, len));
        for (let i = 0; i < fade; i++) d[len - 1 - i] *= i / fade;
      }
      return out;
    },
    nearest(n) {
      let best = null, bd = 99;
      for (const [m, buf] of this.samples) { const d = Math.abs(n - m) + (m > n ? 0.1 : 0); if (d < bd) { bd = d; best = [m, buf]; } }
      return bd <= 6 ? best : null;
    },

    // ---------- MIDI in ----------
    send(b, at, hasOut, src) {
      const st = b[0] & 0xF0, ch = b[0] & 15;
      if (st === 0x90 && b[2] > 0) {
        if (!this.live() || !this.ensure()) return;
        this.noteOn(ch, b[1], b[2], this.time(at), src);
      } else if (!this.ctx) {
        if (st === 0xE0 || st === 0xB0) this.state(st, ch, b, null);
      } else if (st === 0x80 || st === 0x90) this.noteOff(ch, b[1], this.time(at));
      else if (st === 0xE0 || st === 0xB0) this.state(st, ch, b, this.time(at));
    },
    state(st, ch, b, t) {           // pitch bend and controllers; t is null before there's any sound
      const C = this.chs[ch];
      if (st === 0xE0) {
        C.semis = ((((b[2] << 7) | b[1]) - 8192) / 8192) * C.range;
        this.bendTo(ch, Math.pow(2, C.semis / 12), t);
        return;
      }
      const [num, val] = [b[1], b[2]];
      if (num === 101) C.rpn[0] = val;
      else if (num === 100) C.rpn[1] = val;
      else if ((num === 6 || num === 38) && C.rpn[0] === 0 && C.rpn[1] === 0) {   // RPN 0: bend range
        C.range = num === 6 ? val + (C.range % 1) : Math.floor(C.range) + val / 100;
      } else if (num === 64) {
        const down = val >= 64;
        if (C.pedal && !down && t != null) for (const key of C.pedaled) if (!this.held.get(key)) this.release(key, t, true);
        if (!down) C.pedaled.clear();
        C.pedal = down;
      } else if ((num === 120 || num === 123) && t != null) {
        for (const key of [...this.kind.keys()]) if (key >> 7 === ch) this.release(key, t, true);
      } else if (num === 121) { C.pedal = false; C.pedaled.clear(); this.bendTo(ch, 1, t); C.semis = 0; }
    },
    bendTo(ch, r, t) {
      this.chs[ch].ratio = r;
      if (t == null) return;
      this.post({ t: 'bend', at: t, ch, r });
      for (const list of this.piano.values()) for (const v of list) if (v.ch === ch) v.src.playbackRate.setTargetAtTime(v.rate * r, t, 0.004);
    },

    noteOn(ch, n, vel, t, src) {
      const key = ch * 128 + n;
      if (ch === 9 || (src === 'Euclid' && this.ui.drums.value && n >= 35 && n <= 59)) return this.drum(n, vel, t);
      this.held.set(key, (this.held.get(key) || 0) + 1);
      const inst = this.ui.inst.value;
      if (inst === 'piano') this.loadPiano();
      if (inst === 'piano' && this.pianoOn(key, ch, n, vel, t)) return;
      if (inst !== 'piano') {          // notes struck together are strummed, low to high as they arrive
        const s = this.strum;
        s.k = Math.abs(t - s.t) < 0.003 ? s.k + 1 : 0;
        s.t = t; t += s.k * 0.011;
      }
      this.kind.set(key, 'string');
      this.lastOn.set(key, t);
      this.post({ t: 'on', at: t, key, ch, note: n, f: hz(n), vel, inst: inst === 'electric' ? 1 : 0 });
    },
    noteOff(ch, n, t) {
      const key = ch * 128 + n, c = this.held.get(key) || 0;
      c > 1 ? this.held.set(key, c - 1) : this.held.delete(key);
      if (!this.kind.has(key)) return;
      if (this.chs[ch].pedal) { this.chs[ch].pedaled.add(key); return; }
      this.release(key, t, false);
    },
    release(key, t, all) {
      if (this.kind.get(key) === 'string') {
        this.post({ t: 'off', at: Math.max(t, (this.lastOn.get(key) || 0) + 0.001), key });
        this.kind.delete(key);
        return;
      }
      const list = this.piano.get(key) || [];
      for (const v of list) if (!v.released) { this.letGo(v, t); if (!all) break; }
      if (!list.some(v => !v.released)) this.kind.delete(key);
    },

    pianoOn(key, ch, n, vel, t) {
      const s = this.nearest(n);
      if (!s) return false;
      const c = this.ctx, x = vel / 127;
      const src = c.createBufferSource(), lp = c.createBiquadFilter(), g = c.createGain();
      src.buffer = s[1];
      const rate = Math.pow(2, (n - s[0]) / 12);
      src.playbackRate.setValueAtTime(rate * this.chs[ch].ratio, t);
      lp.type = 'lowpass'; lp.Q.value = -3; lp.frequency.value = 1000 + 17000 * x * x;     // softer = darker
      g.gain.setValueAtTime((0.12 + 0.88 * Math.pow(x, 1.7)) * 0.9, t);
      src.connect(lp); lp.connect(g); g.connect(this.pianoBus);
      const v = { src, g, n, ch, t, rate, released: false };
      const list = this.piano.get(key) || [];
      for (const o of list) if (!o.released) this.letGo(o, t, 0.05);       // striking a key again damps it first
      list.push(v); this.piano.set(key, list);
      this.kind.set(key, 'piano');
      src.onended = () => {
        src.disconnect(); g.disconnect();
        const l = this.piano.get(key); if (!l) return;
        const i = l.indexOf(v); if (i >= 0) l.splice(i, 1);
        if (!l.length) this.piano.delete(key);
      };
      src.start(t);
      return true;
    },
    letGo(v, t, tau) {
      v.released = true;
      t = Math.max(t, v.t);
      if (tau == null) tau = v.n >= 89 ? 0.6 : 0.07 + 0.22 * clamp((60 - v.n) / 36, 0, 1);   // top notes have no dampers
      v.g.gain.setTargetAtTime(0, t, tau);
      try { v.src.stop(t + tau * 7); } catch {}
    },

    drum(n, vel, t) {
      const c = this.ctx, a = Math.pow(vel / 127, 1.3), out = this.drumBus;
      const keep = s => { this.drums.push({ s, t }); s.onended = () => { const i = this.drums.findIndex(d => d.s === s); if (i >= 0) this.drums.splice(i, 1); }; };
      const env = (from, peak, tau) => {
        const g = c.createGain();
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + 0.002); g.gain.setTargetAtTime(0, t + 0.002, tau);
        from.connect(g); g.connect(out); return g;
      };
      const noise = (len, ...filters) => {
        const s = c.createBufferSource(); s.buffer = this.noise;
        let last = s;
        for (const [type, f, Q = type === 'bandpass' ? 1 : -3] of filters) { const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = Q; last.connect(b); last = b; }
        s.start(t, Math.random() * 0.5); s.stop(t + len); keep(s);
        return last;
      };
      const tone = (type, f0, f1, glide, len) => {
        const o = c.createOscillator(); o.type = type;
        o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + glide);
        o.start(t); o.stop(t + len); keep(o);
        return o;
      };
      if (n === 35 || n === 36) {                                   // kick
        env(tone('sine', 150, 46, 0.12, 0.9), a, 0.16);
        env(noise(0.04, ['highpass', 2000]), a * 0.25, 0.004);
      } else if (n === 37 || n === 38 || n === 40) {                // snare
        env(tone('triangle', 200, 170, 0.05, 0.4), a * 0.5, 0.05);
        env(noise(0.5, ['highpass', 1500]), a * 0.6, 0.07);
      } else if (n === 39) {                                         // clap: three quick hits and a tail
        const g = c.createGain(); noise(0.4, ['bandpass', 1200, 1]).connect(g); g.connect(out);
        [0, 0.011, 0.022].forEach(d => { g.gain.setValueAtTime(0.8 * a, t + d); g.gain.setValueAtTime(0.1 * a, t + d + 0.008); });
        g.gain.setValueAtTime(0.8 * a, t + 0.023); g.gain.setTargetAtTime(0, t + 0.024, 0.06);
      } else if (n === 42 || n === 44 || n === 46) {                // hats: closed ones choke the open one
        if (n !== 46 && this.openHat) { this.openHat.gain.cancelScheduledValues(t); this.openHat.gain.setTargetAtTime(0, t, 0.008); this.openHat = null; }
        const g = env(noise(n === 46 ? 1.2 : 0.2, ['highpass', 7500]), a * 0.35, n === 46 ? 0.15 : 0.015);
        if (n === 46) this.openHat = g;
      } else if ([41, 43, 45, 47, 48, 50].includes(n)) {            // toms
        const f = 80 + (n - 41) * 15;
        env(tone('sine', f, f * 0.75, 0.2, 0.8), a * 0.8, 0.15);
      } else if ([49, 51, 52, 53, 55, 57, 59].includes(n)) {        // cymbals
        env(noise(2.5, ['highpass', n === 51 || n === 53 || n === 59 ? 6000 : 5000]), a * 0.28, n === 51 || n === 53 || n === 59 ? 0.25 : 0.45);
      } else env(noise(0.15, ['highpass', 4000]), a * 0.3, 0.03);  // everything else: a short tick
    },

    allOff(hard) {
      for (const C of this.chs) { C.pedal = false; C.pedaled.clear(); }
      this.held.clear(); this.kind.clear(); this.lastOn.clear();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      for (const list of this.piano.values()) for (const v of list) {
        if (v.t > now + 0.002) { v.released = true; try { v.src.stop(now); } catch {} }   // scheduled but not started
        else if (!v.released || hard) this.letGo(v, now, hard ? 0.015 : undefined);
      }
      for (const d of this.drums) if (d.t > now + 0.002 || hard) try { d.s.stop(now); } catch {}
      this.msgs = this.msgs.filter(m => m.t === 'bend');
      this.post({ t: hard ? 'cut' : 'release' });
    },
    panic() {
      this.allOff(true);
      for (const C of this.chs) { C.ratio = 1; C.semis = 0; }
    },
  };

  // something to hear straight away
  const DEMO = {
    piano: m => [48, 55, 64, 71, 74].forEach((n, i) => m.note(n, 78 + i * 3, 2600 - i * 70, { delay: i * 70 })),
    acoustic: m => {
      [43, 47, 50, 55, 59, 67].forEach(n => m.note(n, 92, 1150));                       // G
      [48, 52, 55, 62, 67].forEach(n => m.note(n, 88, 2000, { delay: 1250 }));          // Cadd9
    },
    electric: m => {
      m.note(64, 110, 280); m.note(67, 110, 280, { delay: 300 });
      m.note(69, 115, 2700, { delay: 600 });
      for (let i = 1; i <= 8; i++) m.bend(i / 8, { delay: 1150 + i * 18 });          // bend up a tone and hold
      for (let i = 7; i >= 0; i--) m.bend(i / 8, { delay: 2250 + (7 - i) * 18 });     // and back down
    },
  };

  T.module('Built-in sound', ({ ui, midi }) => {
    const inst = ui.select('Instrument', INSTRUMENTS, 'piano', v => { if (v === 'piano' && E.ensure()) E.loadPiano(); E.paint(); });
    ui.button('Try it', () => { E.ensure(); DEMO[inst.value](midi); });
    const vol = ui.slider('Volume', { min: 0, max: 100, value: 80 }, () => { if (E.master) E.master.gain.setTargetAtTime(E.vol(), E.ctx.currentTime, 0.02); });
    const drums = ui.toggle('Euclid plays drums', true);
    const also = ui.toggle('Play here even with a MIDI output', false, () => { E.allOff(); T.local(); });
    const info = ui.text('');
    ui.text('With no MIDI output chosen, everything this page plays comes out of this device instead. Playing the Guitar card into a phone? Use headphones, or its mic will hear these sounds. Piano: Salamander Grand Piano by Alexander Holm (CC BY 3.0).');
    E.ui = { inst, vol, drums, also, info };
    E.power = ui.el.closest('.mod').querySelector('h3 input');
    E.power.addEventListener('change', () => { if (!E.power.checked) E.allOff(); T.local(); });
  });

  // Browsers only start sound after a tap or key, so start (or wake) it on the first one.
  // Fetch the piano then too, unless the tap is Enable MIDI (a MIDI output will probably take over).
  const wake = e => {
    if (!E.live() || !E.ensure()) return;
    if (E.ui.inst.value === 'piano' && !(e.target.closest && e.target.closest('#enable'))) E.loadPiano();
    E.paint();
  };
  for (const ev of ['pointerdown', 'keydown', 'touchend']) addEventListener(ev, wake, true);
  addEventListener('visibilitychange', () => { if (!document.hidden && E.ctx && E.live()) E.ctx.resume().catch(() => {}); });
  // On a phone, fetch the piano now so it's ready by the first tap.
  if (matchMedia('(pointer: coarse)').matches && E.live() && E.ui.inst.value === 'piano' && E.ensure()) E.loadPiano();

  T.local(E);
  T.sound = E;              // for poking at from the console
})();
