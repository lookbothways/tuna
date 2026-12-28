// Guitar → MIDI — listens to a microphone or audio input and turns single guitar notes into MIDI.
// The pitch detection runs on the audio thread in guitar-worklet.js.
(() => {
  const WORKLET = new URL('guitar-worklet.js', document.currentScript.src).href;
  const DEV_KEY = 'trapdoor:guitar:device';

  trapdoor.module('Guitar → MIDI', ({ ui, midi, log, emit }) => {
    const css = document.createElement('style');
    css.textContent = `
      .gt{flex:1 1 100%;display:grid;grid-template-columns:minmax(86px,auto) 1fr;gap:6px 14px;align-items:center;margin:2px 0 4px}
      .gt b{font:700 40px/1 Roboto,sans-serif;grid-row:span 2;letter-spacing:-.02em;color:#c8c8c8;white-space:nowrap}
      .gt b.on{color:var(--red)} .gt b.heard{color:var(--ink)}
      .gt .lv{position:relative;height:10px;border:1.3px solid var(--ink)}
      .gt .lv i{position:absolute;left:0;top:0;bottom:0;width:0;background:var(--ink)}
      .gt .lv s{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--red)}
      .gt small{font:12px 'Roboto Mono',monospace;color:var(--mute)}`;
    document.head.append(css);

    const go = ui.button('Start listening', () => running ? stop() : start());
    const dev = ui.select('Input', [['', 'default input']], '', () => { remember(); if (running) { stop(); start(); } });
    const side = ui.select('Mic channel', [['0', '1 / left'], ['1', '2 / right']], '0', push);
    const lowest = ui.select('Lowest note', [['70', 'D2 · drop D'], ['78', 'E2 · standard'], ['63', 'C2 · drop C']], '78', push);

    const view = document.createElement('div'); view.className = 'gt';
    view.innerHTML = '<b>—</b><div class="lv"><i></i><s></s></div><small>not listening</small>';
    ui.el.append(view);
    const [big, bar, info] = [view.querySelector('b'), view.querySelector('.lv i'), view.querySelector('small')];
    const mark = view.querySelector('.lv s');

    const gate = ui.slider('Gate dB', { min: -80, max: -10, value: -50 }, () => { push(); drawGate(); });
    const hold = ui.slider('Squelch (s)', { min: 0.2, max: 3, step: 0.1, value: 1 }, push);
    const quiet = ui.slider('Squelch (dB)', { min: 6, max: 40, value: 20 }, push);
    const trans = ui.slider('Transpose', { min: -24, max: 24, value: 0 });
    const chords = ui.toggle('Detect chords', false, () => { releaseAll(); push(); });
    const micro = ui.toggle('Send to Microtonal', false, () => releaseAll());
    const dyn = ui.toggle('Dynamic velocity', true);
    const bends = ui.toggle('Pitch bend (±2)', false, () => { push(); midi.bend(0); });
    ui.text('Squelch: a note ends once it has been quieter than its pluck by “Squelch dB” for “Squelch s” seconds. Its fade after that is the Soundtrap instrument’s release.');
    ui.text('Detect chords: about 85 ms after a strum it names the chord (major, minor, 7ths, sus, power chords) and plays it as bass plus chord. It’s a best guess and doesn’t copy your exact voicing.');
    ui.text('Send to Microtonal: notes and chords go through the Microtonal card, which adds quarter tones and loops, instead of straight to Soundtrap.');
    ui.text('Single notes: one at a time, because strings left ringing confuse it, so mute as you go. Use headphones, or the mic will hear Soundtrap too. Set the gate just above the level bar when you’re not playing.');

    let running = false, ctx = null, stream = null, node = null;
    let cur = null, chordName = null, meter = null, gid = 0, lastMs = null, inMs = null, raf = 0;
    const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const nameOf = n => NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
    const LO = -80, HI = 0, pct = db => Math.max(0, Math.min(100, (db - LO) / (HI - LO) * 100));

    function drawGate() { mark.style.left = pct(gate.value) + '%'; }
    drawGate();
    function remember() { try { localStorage.setItem(DEV_KEY, dev.value); } catch {} }
    function push() {
      if (node) node.port.postMessage({ minHz: +lowest.value, gateDb: gate.value, chan: +side.value, bend: bends.value, bendRange: 2, chords: chords.value,
        holdMs: hold.value * 1000, quietDb: quiet.value });
    }

    async function listDevices() {
      const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
      let saved = ''; try { saved = localStorage.getItem(DEV_KEY) || ''; } catch {}
      const sel = dev.el, keep = sel.value || saved;
      sel.innerHTML = '';
      sel.append(new Option('default input', ''));
      all.filter(d => d.deviceId && d.deviceId !== 'default').forEach(d => sel.append(new Option(d.label || 'input', d.deviceId)));
      sel.value = keep; if (sel.selectedIndex < 0) sel.value = '';
    }

    async function start() {
      if (!navigator.mediaDevices || !window.AudioWorkletNode) { info.textContent = 'this browser can’t do it — use Chrome'; return; }
      go.textContent = 'Starting…';
      try {
        const id = dev.value;
        stream = await navigator.mediaDevices.getUserMedia({ audio: {
          deviceId: id ? { exact: id } : undefined,
          echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          channelCount: { ideal: 2 }, latency: { ideal: 0 } } });
        ctx = new AudioContext({ latencyHint: 'interactive' });
        await ctx.audioWorklet.addModule(WORKLET);
        node = new AudioWorkletNode(ctx, 'guitar-pitch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
        const silent = ctx.createGain(); silent.gain.value = 0;     // keeps the graph running; nothing is heard
        ctx.createMediaStreamSource(stream).connect(node).connect(silent).connect(ctx.destination);
        node.port.onmessage = onMessage;
        push();
        await ctx.resume();
        const s = stream.getAudioTracks()[0].getSettings();
        inMs = s.latency ? s.latency * 1000 : null;
        running = true; go.textContent = 'Stop listening'; go.classList.add('on');
        listDevices().catch(() => {});
        raf = requestAnimationFrame(draw);
        log('listening' + (s.sampleRate ? ' at ' + s.sampleRate + ' Hz' : '') + (s.channelCount ? ', ' + s.channelCount + ' ch' : ''));
      } catch (e) {
        info.textContent = e.name === 'NotAllowedError' ? 'microphone blocked — allow it from the address bar' : 'couldn’t start: ' + e.message;
        stop(true);
      }
    }

    // What's sounding: { notes, id }. id is set when the notes went to the Microtonal card.
    const clampN = n => Math.max(0, Math.min(127, n + trans.value));
    function begin(notes, v, ms, chord) {
      if (micro.value) {
        const id = ++gid;
        if (emit('guitar', { t: 'on', id, notes, v, chord, at: performance.now() - (ms || 0) })) { cur = { notes, id }; return; }
      }
      notes.forEach(n => midi.noteOn(n, v));
      cur = { notes, id: null };
    }
    function end() {
      if (!cur) return;
      if (cur.id) emit('guitar', { t: 'off', id: cur.id, notes: cur.notes });
      else cur.notes.forEach(n => midi.noteOff(n));
      cur = null;
    }
    function releaseAll() { end(); chordName = null; }

    function stop(failed) {
      running = false;
      releaseAll();
      if (bends.value) midi.bend(0);
      if (stream) stream.getTracks().forEach(t => t.stop());
      if (ctx) ctx.close().catch(() => {});
      stream = ctx = node = null; meter = null;
      cancelAnimationFrame(raf);
      go.textContent = 'Start listening'; go.classList.remove('on');
      big.textContent = '—'; big.className = ''; bar.style.width = '0';
      if (!failed) info.textContent = 'not listening';
    }

    function onMessage({ data: m }) {
      if (m.t === 'chord') {
        const next = m.notes.map(clampN);
        const v = dyn.value ? m.v : 100;
        if (m.fix && cur && !cur.id) {                 // a corrected guess: change only the notes that differ
          cur.notes.filter(n => !next.includes(n)).forEach(n => midi.noteOff(n));
          next.filter(n => !cur.notes.includes(n)).forEach(n => midi.noteOn(n, v));
          cur.notes = next;
        } else { end(); begin(next, v, m.fix ? 0 : m.ms, m.name); }
        chordName = m.name;
        if (m.ms != null) lastMs = m.ms;
        return;
      }
      if (m.t === 'chordoff') { end(); chordName = null; return; }
      if (m.t === 'on') {
        end();
        const direct = !micro.value;
        if (bends.value && direct) midi.bend(0);
        begin([clampN(m.n)], dyn.value ? m.v : 100, m.ms, null);
        if (m.ms != null) lastMs = m.ms;
      } else if (m.t === 'off') {
        end();
        if (bends.value && !micro.value) midi.bend(0);
      } else if (m.t === 'bend') {
        if (bends.value && cur && !cur.id) midi.bend(m.st / 2);
      } else if (m.t === 'm') meter = m;
    }

    function draw() {
      if (!running) return;
      raf = requestAnimationFrame(draw);
      if (document.hidden || !meter) return;
      bar.style.width = pct(meter.db) + '%';
      if (chordName) { big.textContent = chordName; big.className = 'on'; }
      else if (chords.value) { big.textContent = '—'; big.className = ''; }
      else if (cur) { big.textContent = nameOf(cur.notes[0]); big.className = 'on'; }
      else if (meter.hz) { big.textContent = nameOf(Math.round(69 + 12 * Math.log2(meter.hz / 440)) + trans.value); big.className = 'heard'; }
      else big.className = '';
      const bits = [];
      if (meter.hz) bits.push(meter.hz.toFixed(1) + ' Hz');
      if (lastMs != null) bits.push('found in ' + Math.round(lastMs) + ' ms');
      bits.push('input ' + (inMs != null ? '~' + Math.round(inMs) + ' ms' : '? ms'));
      info.textContent = bits.join(' · ');
    }

    if (navigator.mediaDevices) listDevices().catch(() => {});
  });
})();
