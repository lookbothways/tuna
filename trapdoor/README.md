# trapdoor

A MIDI hub page for Soundtrap. It sends MIDI out through a virtual MIDI port, and Soundtrap reads that port as if it were a keyboard. You can add your own modules to the page, and your other pages can send to it.

## Hooking it up (once)

1. **Make a virtual MIDI port.**
   - Mac: Audio MIDI Setup → Window → Show MIDI Studio → double-click *IAC Driver* → tick *Device is online*.
   - Windows: install [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html) and add a port. (Or use a loopback from Windows MIDI Services. Those are A/B pairs, so send on one side and listen on the other.)
   - Restart the browser afterwards.
2. Open trapdoor in Chrome or Edge, press **Enable MIDI** and choose the port as **Output**.
3. In Soundtrap, go to Settings → MIDI settings, choose the same port and select an instrument track. Record in Soundtrap to capture what you send.

## Built-in sound

With no MIDI output chosen, the page plays everything itself, so it works on a phone or on a computer without Soundtrap. The *Built-in sound* card (`sound.js`) picks the instrument:

- **Grand piano:** Salamander Grand Piano samples by Alexander Holm ([CC BY 3.0](http://creativecommons.org/licenses/by/3.0/)), loaded from tonejs.github.io (about 2 MB). Notes played before they arrive use the guitar sound.
- **Acoustic guitar** and **Power ballad electric:** plucked-string models that run on the audio thread, so pitch bend and the Microtonal card's quarter tones glide smoothly. The electric runs through a drive, a speaker cabinet, an echo and a big room. It feeds back on itself, so a held note keeps singing until you let go, and a slow vibrato comes in after half a second. Notes that start together are strummed low to high.
- **Euclid plays drums:** Euclid's kick, snare, hat and clap notes play on a small synth kit. Channel 10 always plays drums.
- Choose a MIDI output and the card goes quiet, unless **Play here even with a MIDI output** is on. The status line shows where notes are going, and the Monitor marks notes it played with "(played here)".
- Phones and browsers only start sound after a tap, so tap once. If you play the Guitar card into a phone's mic, use headphones, or the mic will hear these sounds.

## Guitar → MIDI

The *Guitar → MIDI* card listens to a mic or audio input and turns single notes into MIDI. Press **Start listening**, pick the input, and set **Gate** just above the level bar when you're not playing.

- Detection runs on the audio thread (`modules/guitar-worklet.js`). From pluck to MIDI it measured about 7–12 ms on the top strings, 15–23 ms on the middle strings and about 30 ms on low E, plus your audio input's latency (shown on the card). Low notes take longer because there's more time between their cycles.
- **Squelch** ends a note once it has been quieter than its pluck by **Squelch dB** for **Squelch s** seconds (default 20 dB, 1 s), or straight away if the sound drops below the gate. That way room noise, or Soundtrap heard through the speakers, can't hold it on. The fade after that is the Soundtrap instrument's own release. A new note needs a fresh pluck.
- **Detect chords** switches to chord mode. About 85 ms after a strum it names the chord (major, minor, 7, maj7, m7, sus2, sus4, dim, power chord), shows the name on the card, and plays it as a bass note plus the chord in the octave above. It's a best guess. On test strums of 24 common shapes it was right 94% of the time, and its misses were mostly a 7th dropped (E7 heard as E). A new chord needs a fresh strum, and squelch ends it as with single notes.
- In single-note mode: one note at a time. Chords and strings left ringing over each other confuse it, so mute as you go.
- Use headphones, or the mic will also hear Soundtrap playing back.
- **Pitch bend** sends bends and vibrato as MIDI pitch bend. It assumes the instrument's bend range is ±2 semitones. With it on, small slides are heard as bends and don't start new notes.
- An audio interface's guitar input works better than the built-in mic. Pick it under **Input**, and use **Mic channel** to choose its input 1 or 2.

## Microtonal

The *Microtonal* card reworks what the Guitar card plays, borrowing from how Angine de Poitrine build their songs. Turn on **Send to Microtonal** on the Guitar card (it works with chords too), press **Play**, and play a phrase. If the Microtonal card is switched off, the guitar goes straight out as normal.

- **Live:** every note you play comes out with an octave double a quarter tone sharp ("friction"), and a neutral third if you turn that on, all sitting on the current root.
- **Loops:** stop playing for a bar and the phrase becomes a loop. It's quantised to the meter, sized to 1, 2, 4 or 8 bars, and started at the next bar line. The meter is 7/8 as 2+2+3 by default, or 5/8, 12/8, 10/8, 17/8 or 4/4. Play again and the new phrase replaces the loop, or set **New phrase** to stack up to three loops, like the RC-600's three guitar tracks. **Loop now** grabs what you've played so far, and **Clear** empties it. **Demo riff** plays a riff in as if you had. The **Click** marks the meter's beat groups, higher on the first beat of the bar, so you can play on the grid the loops are cut to. The page plays it itself and doesn't send it to Soundtrap, so it's never recorded.
- **Layers** come in one per cycle under **Build and drop**, in this order:
  - **Bass:** on the beat groups. Or **four-square**, a steady half-note pulse over the odd meter that realigns every 4 bars of 7/8, like the drums in "Fabienk".
  - **Cubist approaches:** quarter-tone runs into the notes on strong beats.
  - **Octave ¼ friction.**
  - **Neutral thirds:** 350 cents. Off by default.
  - **Polymeter echo:** the phrase one eighth short per bar, so it drifts and realigns.

  Once all are in, it holds them for a cycle, drops to the bass, and builds again. **All on** skips the build.
- **Root drift** moves everything, live notes included, by quarter tones each cycle. The choices are wobble (0, +¼, 0, −¼), climb (up to a whole tone and back) or still.
- **Quarter tones** go out as pitch bend, sent one of three ways:
  - **One synth:** what Soundtrap's single track gets. Everything shares one bend, so when layers clash the melody's quarter tone wins and the rest round to the nearest note.
  - **Two channels:** the hub channel plays normal notes and the next channel is tuned a quarter tone up. This suits two instruments listening on separate channels.
  - **MPE:** every note gets its own channel (2–16).
- **Test ¼** plays C, C a quarter tone up, then C#. If the middle note sounds like one of the others, the synth is ignoring pitch bend. You'll still get the loops and layers, just in normal tuning.

What it borrows, and where from:
- 24 equal steps per octave (quarter tones). The harmony is mostly ordinary but can be rooted on a microtonal note. Quarter tones show up mainly in stepwise riff motion. (MusicRadar, MuseScore, Mixdown)
- Khn calls his quarter-tone use "cubist", because a chromatic approach can be twice as long as usual. (MusicRadar)
- Doubled notes an octave apart give "a lot of chromaticism and friction". Loop lengths are multiples of the first loop, and polyrhythms need a phrase long enough to drift apart and realign. (Guitar World interview)
- On the RC-600, the bass goes down first, then guitar parts are layered, then the loops are cleared for a new idea. Once a loop runs, layers are only added or muted. (MuseScore, MusicRadar)
- "Fabienk" is in 7/8 (2+2+3). Its drums play 3×4/4 + 2/4 = 14 beats = 4 bars of 7/8, and its build doubles a riff in thirds. The other meters: "Mata Zyklek" 10/4 or 5/8, "Sherpa" 17/4, "Sarniezz" 12/8. (MusicRadar, Guitar Pro)

Sources: [MusicRadar: the microtonal theory](https://www.musicradar.com/guitars/they-describe-themselves-as-a-mantra-rock-dada-pythago-cubist-orchestra-and-the-band-name-translates-to-angina-of-the-chest-the-microtonal-music-theory-behind-viral-math-rockers-angine-de-poitrine) · [MusicRadar: "Fabienk" dissected](https://musicradar.com/artists/in-actual-fact-its-pure-maths-just-what-are-angine-de-poitrine-actually-doing-musically-we-dissect-their-biggest-track) · [MuseScore: theory and looping](https://musescore.com/news/daily-score/angine-de-poitrine-music-theory-microtonality-looping-explained/) · [Guitar World interview](https://www.guitarworld.com/artists/guitarists/angine-de-poitrine-2026-interview) · [Mixdown gear rundown](https://mixdownmag.com.au/features/gear-rundown-angine-de-poitrine/) · [Guitar Pro extracts](https://www.guitar-pro.com/blog/p/59190-play-5-angine-de-poitrine-guitar-extracts-and-discover-their-gear-free-guitar-pro-files-included) · [Wikipedia](https://en.wikipedia.org/wiki/Angine_de_Poitrine)

## Recording

**● Rec** (or the R key) records everything the page sends or plays, from its cards and from other pages, and **Save .mid** saves the last take as a Standard MIDI File (`recorder.js`). It doesn't need a MIDI output, so you can record on a phone with the built-in sound and import the take into Soundtrap later (File → Import file, or a track's ⋯ menu → Import MIDI file).

- Each card gets its own track, named after the card (and one per channel if a card uses several). The file is type 1 at 480 ticks per beat, in 4/4, with the page's BPM and any BPM changes made while recording.
- Set the BPM to the Soundtrap project's tempo first. If Play is on, the take starts on the bar line before the first note, so clocked cards land on the grid. Otherwise it starts on the first note.
- Stop, Panic or changing the output cut held notes in the take, the same as they do on the output. Notes still held when you stop recording end there.
- Takes are kept in the browser (IndexedDB) and listed under **Recordings**, with Save, Share (where the phone can share files) and Delete. A take in progress is also kept whenever the page is hidden and every 30 s, so a phone dropping the tab doesn't lose it.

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
- `on('start' | 'stop', fn)`. `on(name, fn)` and `emit(name, data)` also pass messages between modules: the Guitar card emits `'guitar'` messages that the Microtonal card takes. `beatAt(time)` and `timeAt(beat)` convert between `performance.now()` and song position.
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
