/* ============================================================
 * 围环 · 统一对局计时引擎（保留时间 + 3 次读秒，超时 3 次判负）
 *
 * 规则：
 *   - 支持 5 档好友房计时（5分+20秒、10分+30秒、20分+30秒、30分+40秒、不计时）
 *     以及天梯人机（20分+30秒）、天梯真人匹配（15分+30秒）。
 *   - 保留时间用尽后自动进入读秒阶段，每人拥有 3 次超时机会：
 *     每次读秒归零消耗 1 次机会并重置为满读秒；第 3 次读秒归零立即判超时负！
 *   - 读秒阶段每成功落子一次，当前步读秒重置为满秒数（剩余机会保留）。
 * ============================================================ */
(function (root) {
  'use strict';

  var PRESETS = {
    '5m20s':  { id: '5m20s',  label: '5分钟 + 20秒',  short: '5分+20秒',  mainSec: 5 * 60,  byoSec: 20, periods: 3 },
    '10m30s': { id: '10m30s', label: '10分钟 + 30秒', short: '10分+30秒', mainSec: 10 * 60, byoSec: 30, periods: 3 },
    '15m30s': { id: '15m30s', label: '15分钟 + 30秒', short: '15分+30秒', mainSec: 15 * 60, byoSec: 30, periods: 3 },
    '20m30s': { id: '20m30s', label: '20分钟 + 30秒', short: '20分+30秒', mainSec: 20 * 60, byoSec: 30, periods: 3 },
    '30m40s': { id: '30m40s', label: '30分钟 + 40秒', short: '30分+40秒', mainSec: 30 * 60, byoSec: 40, periods: 3 },
    'none':   { id: 'none',   label: '不计时',        short: '不计时',    mainSec: 0,       byoSec: 0,  periods: 0 }
  };

  var FRIEND_ROOM_PRESETS = ['5m20s', '10m30s', '20m30s', '30m40s', 'none'];

  function getPreset(id) {
    return PRESETS[id] || PRESETS['10m30s'];
  }

  function createState(presetId) {
    var p = getPreset(presetId);
    function mkSide() {
      return {
        mainMs: p.mainSec * 1000,
        byoMs: p.byoSec * 1000,
        byoSec: p.byoSec,
        inByo: false,
        periodsLeft: p.periods,
        timeouts: 0
      };
    }
    return {
      presetId: p.id,
      enabled: p.id !== 'none',
      sides: { 1: mkSide(), 2: mkSide() }
    };
  }

  function cloneState(st) {
    if (!st) return null;
    return {
      presetId: st.presetId,
      enabled: st.enabled,
      sides: {
        1: Object.assign({}, st.sides[1]),
        2: Object.assign({}, st.sides[2])
      }
    };
  }

  // 对指定执棋方扣除 elapsedMs；返回 { timeout: bool, periodLost: bool, periodsLeft: number }
  function tick(st, side, elapsedMs) {
    if (!st || !st.enabled || elapsedMs <= 0) return { timeout: false, periodLost: false };
    var s = st.sides[side];
    if (!s) return { timeout: false, periodLost: false };
    var rem = elapsedMs;
    var periodLost = false;

    if (!s.inByo) {
      if (s.mainMs > rem) {
        s.mainMs -= rem;
        return { timeout: false, periodLost: false, periodsLeft: s.periodsLeft };
      }
      rem -= s.mainMs;
      s.mainMs = 0;
      s.inByo = true;
      s.byoMs = s.byoSec * 1000;
    }

    while (rem > 0) {
      if (s.byoMs > rem) {
        s.byoMs -= rem;
        rem = 0;
      } else {
        rem -= s.byoMs;
        s.timeouts++;
        s.periodsLeft = Math.max(0, s.periodsLeft - 1);
        periodLost = true;
        if (s.periodsLeft <= 0) {
          s.byoMs = 0;
          return { timeout: true, periodLost: true, periodsLeft: 0 };
        }
        s.byoMs = s.byoSec * 1000;
      }
    }
    return { timeout: false, periodLost: periodLost, periodsLeft: s.periodsLeft };
  }

  // 落子完成时：若已进入读秒，重置当前步读秒为满秒数（保留已扣的超时次数）
  function onMoveDone(st, side) {
    if (!st || !st.enabled) return;
    var s = st.sides[side];
    if (s && s.inByo && s.periodsLeft > 0) {
      s.byoMs = s.byoSec * 1000;
    }
  }

  function fmtMs(ms) {
    var sec = Math.max(0, Math.ceil(ms / 1000));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function formatSide(st, side) {
    if (!st || !st.enabled) return { main: '不计时', sub: '', danger: false, inByo: false };
    var s = st.sides[side];
    if (!s) return { main: '--:--', sub: '', danger: false, inByo: false };
    if (!s.inByo) {
      return {
        main: fmtMs(s.mainMs),
        sub: '+' + s.byoSec + 's×' + s.periodsLeft,
        danger: s.mainMs <= 30000,
        inByo: false
      };
    }
    return {
      main: '读秒 ' + Math.max(0, Math.ceil(s.byoMs / 1000)) + 's',
      sub: '剩 ' + s.periodsLeft + ' 次（超3次负）',
      danger: s.byoMs <= 10000 || s.periodsLeft === 1,
      inByo: true
    };
  }

  var api = {
    PRESETS: PRESETS,
    FRIEND_ROOM_PRESETS: FRIEND_ROOM_PRESETS,
    getPreset: getPreset,
    createState: createState,
    cloneState: cloneState,
    tick: tick,
    onMoveDone: onMoveDone,
    formatSide: formatSide
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RingsClock = api;
}(typeof window !== 'undefined' ? window : globalThis));
