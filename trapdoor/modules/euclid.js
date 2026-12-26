// Euclid — spreads N hits as evenly as possible over a loop of steps. Good for drum parts.
trapdoor.module('Euclid', ({ ui, midi, every, on }) => {
  const css = document.createElement('style');
  css.textContent = `.eu{flex:1 1 100%;display:flex;gap:3px;margin-top:2px}
    .eu i{flex:1;height:16px;border:1.3px solid var(--ink)} .eu i.p{background:var(--ink)}
    .eu i.now{background:var(--red);border-color:var(--red)}`;
  document.head.append(css);

  const steps = ui.slider('Steps', { min: 2, max: 32, value: 16 }, draw);
  const hits = ui.slider('Hits', { min: 0, max: 32, value: 5 }, draw);
  const turn = ui.slider('Rotate', { min: 0, max: 31, value: 0 }, draw);
  const sound = ui.select('Note', [['36', '36 kick'], ['38', '38 snare'], ['42', '42 closed hat'], ['46', '46 open hat'], ['39', '39 clap'], ['60', '60 C4']], '36');
  const vel = ui.slider('Velocity', { min: 20, max: 127, value: 110 });
  const strip = document.createElement('div'); strip.className = 'eu'; ui.el.append(strip);

  let pat = [];
  function draw() {
    const n = steps.value, k = Math.min(hits.value, n), r = turn.value % n;
    const base = Array.from({ length: n }, (_, i) => (i * k) % n < k ? 1 : 0);   // first hit lands on step 1
    pat = base.map((_, i) => base[(i - r + n) % n]);
    strip.innerHTML = pat.map(p => `<i class="${p ? 'p' : ''}"></i>`).join('');
  }
  draw();

  on('stop', () => strip.querySelector('.now')?.classList.remove('now'));

  every(0.25, (time, n) => {
    const i = n % pat.length;
    if (pat[i]) midi.note(+sound.value, vel.value, 60, { at: time });
    if (!document.hidden) setTimeout(() => {
      strip.querySelector('.now')?.classList.remove('now');
      strip.children[i]?.classList.add('now');
    }, Math.max(0, time - performance.now()));
  });
});
