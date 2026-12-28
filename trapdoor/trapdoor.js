/* trapdoor.js — send MIDI to an open trapdoor page from any of your pages.
 *
 *   <script src="https://lookbothways.github.io/tuna/trapdoor/trapdoor.js"></script>
 *   trapdoor.note('C4', 100, 300)                     // note, velocity, length in ms
 *   trapdoor.chord(['C4','E4','G4'], 90, 800, { delay: 250, ch: 2 })
 *   trapdoor.cc(1, 64)  trapdoor.bend(-0.5)  trapdoor.program(5)  trapdoor.panic()
 *   trapdoor.start()  trapdoor.stop()  trapdoor.bpm(96)  // drive trapdoor's own clock
 *   trapdoor.ping().then(status => ...)               // null if no trapdoor is open
 *
 * Same site (lookbothways.github.io): just keep trapdoor open in another tab.
 * Other sites / localhost: call trapdoor.open() from a click first.
 */
(function (g) {
  'use strict';
  var me = document.currentScript && document.currentScript.src;
  var BRIDGE = me ? new URL('./', me).href : 'https://lookbothways.github.io/tuna/trapdoor/';
  var ORIGIN = new URL(BRIDGE).origin;
  var bc = location.origin === ORIGIN && 'BroadcastChannel' in g ? new BroadcastChannel('trapdoor') : null;
  var win = null, waiting = [];

  function got(m) {
    if (!m || m.type !== 'status') return;
    var w = waiting; waiting = [];
    w.forEach(function (f) { f(m); });
    if (typeof api.onstatus === 'function') api.onstatus(m);
  }
  if (bc) bc.onmessage = function (e) { got(e.data); };
  g.addEventListener('message', function (e) {
    if (e.origin === ORIGIN && e.data && e.data.trapdoor) got(e.data.trapdoor);
  });

  function send(m) {
    m = Object.assign({ from: document.title || location.pathname }, m);
    if (bc) bc.postMessage(m);
    else if (win && !win.closed) win.postMessage({ trapdoor: m }, ORIGIN);
    else console.warn('trapdoor: this page is on another site, so call trapdoor.open() from a click first');
  }
  function o(x) { return x || {}; }

  var api = {
    url: BRIDGE,
    send: send,
    noteOn: function (note, vel, opt) { send(Object.assign({ type: 'noteon', note: note, vel: vel == null ? 100 : vel }, o(opt))); },
    noteOff: function (note, opt) { send(Object.assign({ type: 'noteoff', note: note }, o(opt))); },
    note: function (note, vel, dur, opt) { send(Object.assign({ type: 'note', note: note, vel: vel == null ? 100 : vel, dur: dur == null ? 200 : dur }, o(opt))); },
    chord: function (notes, vel, dur, opt) { send(Object.assign({ type: 'chord', notes: notes, vel: vel == null ? 100 : vel, dur: dur == null ? 400 : dur }, o(opt))); },
    cc: function (cc, value, opt) { send(Object.assign({ type: 'cc', cc: cc, value: value }, o(opt))); },
    bend: function (value, opt) { send(Object.assign({ type: 'bend', value: value }, o(opt))); },
    program: function (program, opt) { send(Object.assign({ type: 'program', program: program }, o(opt))); },
    raw: function (data, opt) { send(Object.assign({ type: 'raw', data: Array.from(data) }, o(opt))); },
    panic: function () { send({ type: 'panic' }); },
    start: function () { send({ type: 'start' }); },
    stop: function () { send({ type: 'stop' }); },
    bpm: function (value) { send({ type: 'bpm', value: value }); },
    // Opens trapdoor in a tab (call from a click, or popup blockers step in).
    open: function () { win = g.open(BRIDGE, 'trapdoor'); return win; },
    ping: function (timeout) {
      return new Promise(function (resolve) {
        var done = false;
        function f(m) { if (!done) { done = true; resolve(m); } }
        waiting.push(f);
        setTimeout(function () { waiting = waiting.filter(function (x) { return x !== f; }); f(null); }, timeout || 700);
        if (bc || (win && !win.closed)) send({ type: 'ping' });
      });
    },
    onstatus: null
  };
  g.trapdoor = api;
})(window);
