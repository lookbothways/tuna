// Arpeggiator — plays a chord one note at a time, in time with Play.
trapdoor.module('Arpeggiator', ({ ui, midi, every }) => {
  const CHORDS = { maj: [0, 4, 7], min: [0, 3, 7], maj7: [0, 4, 7, 11], min7: [0, 3, 7, 10], sus2: [0, 2, 7], sus4: [0, 5, 7], dim: [0, 3, 6] };
  const root = ui.select('Root', ['C3', 'C#3', 'D3', 'D#3', 'E3', 'F3', 'F#3', 'G3', 'G#3', 'A3', 'A#3', 'B3'], 'A3');
  const kind = ui.select('Chord', Object.keys(CHORDS), 'min7');
  const pattern = ui.select('Pattern', ['up', 'down', 'up-down', 'random'], 'up');
  const rate = ui.select('Rate', [['0.5', '1/8'], ['0.25', '1/16'], ['0.333333', '1/8 triplet']], '0.25', restart);
  const octs = ui.slider('Octaves', { min: 1, max: 4, value: 2 });
  const gate = ui.slider('Gate', { min: 0.1, max: 1, step: 0.05, value: 0.6 });
  const vel = ui.slider('Velocity', { min: 20, max: 127, value: 96 });

  let unsubscribe = null;
  function restart() { if (unsubscribe) unsubscribe(); unsubscribe = every(+rate.value, step); }

  function notes() {
    const r = midi.toNote(root.value), out = [];
    for (let o = 0; o < octs.value; o++) for (const i of CHORDS[kind.value]) out.push(r + 12 * o + i);
    return out;
  }
  function step(time, n) {
    const s = notes(), len = s.length;
    let i;
    if (pattern.value === 'down') i = len - 1 - (n % len);
    else if (pattern.value === 'up-down') { const p = Math.max(1, len * 2 - 2), k = n % p; i = k < len ? k : p - k; }
    else if (pattern.value === 'random') i = Math.floor(Math.random() * len);
    else i = n % len;
    const stepMs = +rate.value * 60000 / midi.bpm;
    midi.note(s[i], vel.value, stepMs * gate.value, { at: time });
  }
  restart();
});
