# trapdoor

A MIDI hub page for Soundtrap. It sends MIDI out through a virtual MIDI port, and Soundtrap reads that port as if it were a keyboard. You can add your own modules to the page, and your other pages can send to it.

## Hooking it up (once)

1. **Make a virtual MIDI port.**
   - Mac: Audio MIDI Setup → Window → Show MIDI Studio → double-click *IAC Driver* → tick *Device is online*.
   - Windows: install [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html) and add a port. (Or use a loopback from Windows MIDI Services. Those are A/B pairs, so send on one side and listen on the other.)
   - Restart the browser afterwards.
2. Open trapdoor in Chrome or Edge, press **Enable MIDI** and choose the port as **Output**.
3. In Soundtrap, go to Settings → MIDI settings, choose the same port and select an instrument track. Record in Soundtrap to capture what you send.

## Guitar → MIDI

The *Guitar → MIDI* card listens to a mic or audio input and turns single notes into MIDI. Press **Start listening**, pick the input, and set **Gate** just above the level bar when you're not playing.

- Detection runs on the audio thread (`modules/guitar-worklet.js`). From pluck to MIDI it measured about 7–12 ms on the top strings, 15–23 ms on the middle strings and about 30 ms on low E, plus your audio input's latency (shown on the card). Low notes take longer because there's more time between their cycles.
- **Squelch** ends a note once it has been quieter than its pluck by **Squelch dB** for **Squelch s** seconds (default 20 dB, 1 s), or straight away if the sound drops below the gate. That way room noise, or Soundtrap heard through the speakers, can't hold it on. The fade after that is the Soundtrap instrument's own release. A new note needs a fresh pluck.
- **Detect chords** switches to chord mode. About 85 ms after a strum it names the chord (major, minor, 7, maj7, m7, sus2, sus4, dim, power chord), shows the name on the card, and plays it as a bass note plus the chord in the octave above. It's a best guess. On test strums of 24 common shapes it was right 94% of the time, and its misses were mostly a 7th dropped (E7 heard as E). A new chord needs a fresh strum, and squelch ends it as with single notes.
- In single-note mode: one note at a time. Chords and strings left ringing over each other confuse it, so mute as you go.
- Use headphones, or the mic will also hear Soundtrap playing back.
- **Pitch bend** sends bends and vibrato as MIDI pitch bend. It assumes the instrument's bend range is ±2 semitones. With it on, small slides are heard as bends and don't start new notes.
- An audio interface's guitar input works better than the built-in mic. Pick it under **Input**, and use **Mic channel** to choose its input 1 or 2.

## Adding a module

Make `modules/my-thing.js` and add `<script src="modules/my-thing.js"></script>` at the bottom of `index.html`.

```js
trapdoor.module('My thing', ({ ui, midi, every, on, log }) => {
  const vel = ui.slider('Velocity', { min: 1, max: 127, value: 100 });
  ui.button('Hit', () => midi.note('C4', vel.value, 300));
  every(0.25, (time, step) => {            // every 16th while Play is on
    if (step % 4 === 0) midi.note(36, 110, 60, { at: time });
  });
});
```

- `midi`: `note(n, vel, ms, opts)`, `noteOn`, `noteOff`, `chord([..])`, `cc(num, val)`, `bend(-1..1)`, `program(n)`, `raw([bytes])`, `panic()`, `toNote('F#3')`, `noteName(60)`, `bpm`, `now()`
- opts: `{ ch: 1-16, at: performance.now() time, delay: ms }`
- `ui`: `button(label, fn)`, `select(label, options, default, fn)`, `slider(label, {min,max,step,value}, fn)`, `toggle(label, default, fn)`, `text(str)`, `el` (the card body). Values are remembered between visits.
- `every(beats, fn)` runs `fn(time, step)` on the shared clock (`1` = a beat, `0.25` = a 16th). Schedule notes with `{ at: time }` for tight timing.
- `on('start' | 'stop', fn)`
- Each card has an on/off switch that mutes it.

## Sending from another page

```html
<script src="https://lookbothways.github.io/tuna/trapdoor/trapdoor.js"></script>
<script>
  trapdoor.note('C4', 100, 300);
  trapdoor.chord(['C4', 'E4', 'G4'], 90, 800, { delay: 250 });
  trapdoor.cc(1, 64); trapdoor.bend(0.5); trapdoor.panic();
  trapdoor.start(); trapdoor.stop(); trapdoor.bpm(96);
  trapdoor.ping().then(status => console.log(status));   // null if trapdoor isn't open
</script>
```

Pages on lookbothways.github.io talk to an open trapdoor tab directly (BroadcastChannel). Pages on other sites or on localhost call `trapdoor.open()` from a click first. localhost is accepted by default. Other sites and local files need the switch under "Adding your own things". If two trapdoor tabs are open, only one takes messages, so notes never double. See `examples/sender.html`.
