/* Turbo Tumble GP — all sound is synthesised with WebAudio.
 *
 * No audio files: a two-oscillator engine hum that tracks speed, wind
 * noise, countdown beeps, and little one-shot jingles for pickups, boosts,
 * banana slips and the finish. The context is created on the first user
 * gesture (browser autoplay rules) and everything degrades silently if
 * WebAudio is unavailable.
 */
(function () {
  'use strict';
  var TTG = (window.TTG = window.TTG || {});

  var ctx = null;
  var master = null;
  var engineOsc = null;
  var engineOsc2 = null;
  var engineGain = null;
  var engineFilter = null;
  var windSource = null;
  var windGain = null;
  var windFilter = null;
  var muted = false;
  var noiseBuffer = null;

  function init() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume();
      return true;
    }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      ctx = new AC();
    } catch (e) {
      return false;
    }
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.85;
    master.connect(ctx.destination);

    // shared white-noise buffer for wind / whooshes / thuds
    var len = ctx.sampleRate * 1.5;
    noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = noiseBuffer.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    // engine: saw + square sub-oscillator through a lowpass
    engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 700;
    engineGain = ctx.createGain();
    engineGain.gain.value = 0;
    engineOsc = ctx.createOscillator();
    engineOsc.type = 'sawtooth';
    engineOsc.frequency.value = 70;
    engineOsc2 = ctx.createOscillator();
    engineOsc2.type = 'square';
    engineOsc2.frequency.value = 35;
    var sub = ctx.createGain();
    sub.gain.value = 0.5;
    engineOsc.connect(engineFilter);
    engineOsc2.connect(sub);
    sub.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(master);
    engineOsc.start();
    engineOsc2.start();

    // wind: looping noise, gain follows speed
    windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 900;
    windFilter.Q.value = 0.6;
    windGain = ctx.createGain();
    windGain.gain.value = 0;
    windSource = ctx.createBufferSource();
    windSource.buffer = noiseBuffer;
    windSource.loop = true;
    windSource.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);
    windSource.start();
    return true;
  }

  function setMuted(m) {
    muted = m;
    if (master) master.gain.value = muted ? 0 : 0.85;
  }
  function isMuted() { return muted; }

  /* Called every frame while racing. speedRatio 0..1.3, drifting adds a
     tyre-squeal wobble to the engine note. */
  function engine(speedRatio, drifting, running) {
    if (!ctx) return;
    var t = ctx.currentTime;
    var target = running ? 0.028 + Math.min(1, speedRatio) * 0.05 : 0;
    engineGain.gain.setTargetAtTime(target, t, 0.08);
    var base = 65 + speedRatio * 190 + (drifting ? Math.sin(t * 31) * 14 : 0);
    engineOsc.frequency.setTargetAtTime(base, t, 0.05);
    engineOsc2.frequency.setTargetAtTime(base / 2, t, 0.05);
    engineFilter.frequency.setTargetAtTime(500 + speedRatio * 1600, t, 0.08);
    windGain.gain.setTargetAtTime(running ? Math.max(0, speedRatio - 0.35) * 0.05 : 0, t, 0.15);
    windFilter.frequency.setTargetAtTime(600 + speedRatio * 900, t, 0.15);
  }

  function tone(freq, dur, type, vol, when, slideTo) {
    if (!ctx) return;
    var t0 = ctx.currentTime + (when || 0);
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(vol || 0.18, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  function noiseBurst(dur, vol, freqFrom, freqTo, when) {
    if (!ctx) return;
    var t0 = ctx.currentTime + (when || 0);
    var src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    var filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.1;
    filter.frequency.setValueAtTime(freqFrom, t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqTo), t0 + dur);
    var gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(vol, t0 + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start(t0);
    src.stop(t0 + dur + 0.05);
  }

  var sfx = {
    click: function () { tone(660, 0.07, 'triangle', 0.14); },
    countBeep: function (go) {
      if (go) {
        tone(880, 0.45, 'square', 0.12);
        tone(1320, 0.45, 'triangle', 0.1);
      } else {
        tone(440, 0.18, 'square', 0.1);
      }
    },
    rouletteTick: function () { tone(980, 0.04, 'square', 0.05); },
    pickup: function () {
      tone(784, 0.1, 'triangle', 0.16);
      tone(988, 0.1, 'triangle', 0.16, 0.08);
      tone(1319, 0.18, 'triangle', 0.18, 0.16);
    },
    boost: function () {
      noiseBurst(0.7, 0.22, 400, 2600);
      tone(220, 0.55, 'sawtooth', 0.05, 0, 660);
    },
    driftBoost: function () { noiseBurst(0.45, 0.16, 600, 2200); },
    slip: function () {
      tone(900, 0.5, 'sine', 0.18, 0, 180);
      noiseBurst(0.35, 0.1, 1800, 500, 0.05);
    },
    bump: function () {
      noiseBurst(0.16, 0.25, 300, 90);
      tone(90, 0.18, 'sine', 0.25, 0, 45);
    },
    star: function () {
      var notes = [1047, 1319, 1568, 2093, 1568, 2093];
      notes.forEach(function (f, i) { tone(f, 0.16, 'triangle', 0.13, i * 0.09); });
    },
    lap: function () {
      tone(659, 0.12, 'triangle', 0.15);
      tone(988, 0.22, 'triangle', 0.15, 0.1);
    },
    fanfare: function () {
      var melody = [
        [523, 0], [523, 0.14], [523, 0.28], [659, 0.42],
        [784, 0.62], [659, 0.82], [784, 1.02], [1047, 1.3],
      ];
      melody.forEach(function (n) {
        tone(n[0], 0.3, 'triangle', 0.18, n[1]);
        tone(n[0] / 2, 0.3, 'sine', 0.1, n[1]);
      });
      noiseBurst(0.9, 0.05, 3000, 5000, 1.3); // confetti sparkle
    },
  };

  TTG.Audio = {
    init: init,
    engine: engine,
    setMuted: setMuted,
    isMuted: isMuted,
    sfx: sfx,
  };
})();
