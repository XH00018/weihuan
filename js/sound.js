/* ============================================================
 * 围环 · 落子与提子音效（Web Audio API 程序化合成，零外部依赖）
 * ============================================================ */
(function (root) {
  'use strict';

  var STORAGE_KEY = 'rings.sound.enabled';
  var ctx = null;
  var master = null;
  var noiseBuf = null;
  var enabled = true;
  try {
    var saved = localStorage.getItem(STORAGE_KEY);
    if (saved === '0') enabled = false;
  } catch (e) {}

  function ensureCtx() {
    if (!enabled) return null;
    if (!ctx) {
      var AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      var comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 12;
      comp.ratio.value = 6;
      comp.attack.value = 0.001;
      comp.release.value = 0.08;
      var gain = ctx.createGain();
      gain.gain.value = 1.15;
      gain.connect(comp);
      comp.connect(ctx.destination);
      master = gain;
    }
    if (!noiseBuf) {
      var len = Math.floor(ctx.sampleRate * 0.045);
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      var data = noiseBuf.getChannelData(0);
      for (var i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.0055));
      }
    }
    return ctx;
  }

  function withAudio(fn) {
    var ac = ensureCtx();
    if (!ac) return;
    if (ac.state === 'suspended') {
      ac.resume().then(function () {
        if (enabled && ac.state === 'running') fn(ac);
      }).catch(function () {});
    } else {
      fn(ac);
    }
  }

  // 在用户首次点击/按键时提前解锁 AudioContext，避免首手或 AI 落子被静音
  function unlock() {
    if (!enabled) return;
    var ac = ensureCtx();
    if (ac && ac.state === 'suspended') {
      ac.resume().catch(function () {});
    }
  }
  if (typeof document !== 'undefined') {
    ['pointerdown', 'mousedown', 'touchstart', 'keydown'].forEach(function (ev) {
      document.addEventListener(ev, unlock, { passive: true, capture: true });
    });
  }

  function clickAt(ac, t, volume, pitchScale) {
    var p = pitchScale || (0.95 + Math.random() * 0.10);
    var out = master || ac.destination;

    // 1. 棋子触盘清脆瞬态“嗒”声（主频 + 高频脆点）
    var src1 = ac.createBufferSource();
    src1.buffer = noiseBuf;
    var bp1 = ac.createBiquadFilter();
    bp1.type = 'bandpass';
    bp1.frequency.setValueAtTime(2350 * p, t);
    bp1.Q.setValueAtTime(1.7, t);
    var ng1 = ac.createGain();
    ng1.gain.setValueAtTime(0.0001, t);
    ng1.gain.linearRampToValueAtTime(0.95 * volume, t + 0.0009);
    ng1.gain.exponentialRampToValueAtTime(0.0008, t + 0.022);
    src1.connect(bp1);
    bp1.connect(ng1);
    ng1.connect(out);
    src1.start(t);
    src1.stop(t + 0.028);

    var src2 = ac.createBufferSource();
    src2.buffer = noiseBuf;
    var hp = ac.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(4600 * p, t);
    hp.Q.setValueAtTime(2.1, t);
    var ng2 = ac.createGain();
    ng2.gain.setValueAtTime(0.0001, t);
    ng2.gain.linearRampToValueAtTime(0.65 * volume, t + 0.0007);
    ng2.gain.exponentialRampToValueAtTime(0.0008, t + 0.012);
    src2.connect(hp);
    hp.connect(ng2);
    ng2.connect(out);
    src2.start(t);
    src2.stop(t + 0.016);

    // 2. 实木棋盘腔体共鸣“笃”声（基频 + 木质泛音）
    var osc1 = ac.createOscillator();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(360 * p, t);
    osc1.frequency.exponentialRampToValueAtTime(125 * p, t + 0.048);
    var og1 = ac.createGain();
    og1.gain.setValueAtTime(0.0001, t);
    og1.gain.linearRampToValueAtTime(0.68 * volume, t + 0.0015);
    og1.gain.exponentialRampToValueAtTime(0.0008, t + 0.068);
    osc1.connect(og1);
    og1.connect(out);
    osc1.start(t);
    osc1.stop(t + 0.075);

    var osc2 = ac.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(780 * p, t);
    osc2.frequency.exponentialRampToValueAtTime(320 * p, t + 0.024);
    var og2 = ac.createGain();
    og2.gain.setValueAtTime(0.0001, t);
    og2.gain.linearRampToValueAtTime(0.38 * volume, t + 0.001);
    og2.gain.exponentialRampToValueAtTime(0.0008, t + 0.032);
    osc2.connect(og2);
    og2.connect(out);
    osc2.start(t);
    osc2.stop(t + 0.036);
  }

  function playStone(color) {
    withAudio(function (ac) {
      // 黑子略沉厚、白子略清脆
      var base = color === 2 ? 1.06 : 0.94;
      clickAt(ac, ac.currentTime, 1.0, base * (0.96 + Math.random() * 0.08));
    });
  }

  function playCapture(count) {
    withAudio(function (ac) {
      var now = ac.currentTime;
      var out = master || ac.destination;
      clickAt(ac, now, 1.05, 1.06);
      var extra = Math.min(6, Math.max(1, Math.ceil(count / 2)));
      for (var i = 0; i < extra; i++) {
        var dt = 0.048 + i * 0.038;
        // 提子清脆收子声（短促木珠碰击）
        clickAt(ac, now + dt, 0.42, 1.25 + i * 0.07);
        var osc = ac.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(540 + i * 70, now + dt);
        osc.frequency.exponentialRampToValueAtTime(360 + i * 45, now + dt + 0.065);
        var g = ac.createGain();
        g.gain.setValueAtTime(0.0001, now + dt);
        g.gain.linearRampToValueAtTime(0.16, now + dt + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0008, now + dt + 0.08);
        osc.connect(g);
        g.connect(out);
        osc.start(now + dt);
        osc.stop(now + dt + 0.085);
      }
    });
  }

  function playPass() {
    withAudio(function (ac) {
      clickAt(ac, ac.currentTime, 0.52, 0.74);
    });
  }

  function playGameOver(humanWon) {
    withAudio(function (ac) {
      var now = ac.currentTime;
      var out = master || ac.destination;
      var notes = humanWon ? [440, 554.37, 659.25] : [440, 392, 329.63];
      notes.forEach(function (freq, idx) {
        var t = now + idx * 0.11;
        var osc = ac.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t);
        var g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.16, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0008, t + 0.34);
        osc.connect(g);
        g.connect(out);
        osc.start(t);
        osc.stop(t + 0.36);
      });
    });
  }

  function setEnabled(v) {
    enabled = Boolean(v);
    try { localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0'); } catch (e) {}
  }

  root.RingsSound = {
    playStone: playStone,
    playCapture: playCapture,
    playPass: playPass,
    playGameOver: playGameOver,
    setEnabled: setEnabled,
    isEnabled: function () { return enabled; }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
