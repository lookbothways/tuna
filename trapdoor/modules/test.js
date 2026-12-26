// Test — quick checks that notes are reaching Soundtrap.
trapdoor.module('Test', ({ ui, midi }) => {
  ui.button('Middle C', () => midi.note('C4', 100, 400));
  ui.button('Chord', () => midi.chord(['C4', 'E4', 'G4', 'B4'], 90, 900));
  ui.button('Scale', () => ['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4', 'C5']
    .forEach((n, i) => midi.note(n, 90, 110, { delay: i * 130 })));
  ui.text('If these show in the Monitor but Soundtrap stays quiet, check the input in Soundtrap → Settings → MIDI settings.');
});
