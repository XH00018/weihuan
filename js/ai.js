/* ============================================================
 * 围环 · 陪练 AI  (规则 v8：拓扑包围提子 + 禁着点 + 超级劫)
 *
 * 结构：时间预算内的平坦蒙特卡洛 + 启发式先验
 *   1. 有提子 → 直接提（最大的那个）
 *   2. 排除非法点（对方正交密封的禁着区 / 超级劫）；软环里的点可以下
 *   3. 用启发式给所有候选排序，取前 K 个
 *   4. 在时间预算内对候选轮流跑随机对局，取平均分差最高者
 *
 * 之所以不用深度搜索：这个游戏一手棋的影响是全局拓扑的，
 * 短视搜索还不如多跑几局随机模拟。
 *
 * 非法点（对方正交密封的领地、会让局面重复的超级劫）一律靠 rules.play
 * 判定：随机对局里被拒就换一个点，界面上不做任何提示。
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && typeof module.exports === 'object') module.exports = factory(require('./rules.js'));
  else root.RingsAI = factory(root.RingsRules);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R) {
  'use strict';

  var EMPTY = R.EMPTY, BLACK = R.BLACK, WHITE = R.WHITE, OTHER = R.OTHER;
  var clone = R.cloneGame, play = R.play, pass = R.pass, scores = R.scores, legalMoves = R.legalMoves;

  var LEVELS = {
    easy:   { cands: 12, ms: 120,  maxPer: 2,  depth: 90,  missCapture: 0.28, noise: 2.5, random: 0.14 },
    normal: { cands: 24, ms: 550,  maxPer: 10, depth: 160, missCapture: 0.0,  noise: 0.7, random: 0.02 },
    hard:   { cands: 36, ms: 1600, maxPer: 26, depth: 240, missCapture: 0.0,  noise: 0.25, random: 0.0 },
    max:    { cands: 56, ms: 4200, maxPer: 60, depth: 320, missCapture: 0.0,  noise: 0.08, random: 0.0 }
  };

  function localShape(g, i, color) {
    var n = g.n, c = i % n, r = (i - c) / n, own = 0, opp = 0;
    for (var dr = -1; dr <= 1; dr++) {
      for (var dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        var cc = c + dc, rr = r + dr;
        if (cc < 0 || cc >= n || rr < 0 || rr >= n) continue;
        var v = g.cells[rr * n + cc];
        if (v === color) own++; else if (v === OTHER[color]) opp++;
      }
    }
    return { own: own, opp: opp };
  }

  /* 启发式先验：成环得地 / 贴自己 / 贴对方 */
  function priorOf(g, i, color) {
    var g2 = clone(g); g2.turn = color; g2.stonesLeft = 2;
    var r = play(g2, i);
    if (!r.ok) return null;
    var ls = localShape(g, i, color);
    return {
      i: i,
      p: 1 + r.areaGain * 7 + ls.own * 1.6 + ls.opp * 1.0,
      cap: r.captured.length,
      area: r.areaGain
    };
  }

  /* 随机对局：偏向"贴着棋子走"，让模拟里能长出形状。
     - 规则 4：对方 8 连通严密封住的领地直接不选（永久禁着）
     - 规则 7：超级劫靠 play 判定，被拒就换一个候选点；全都被拒 = 停一手
     以前这里是先挑点再 play，点非法时石头没落下、手数却加了 1，
     模拟出来的局面是死棋 —— 这就是要修的 bug。 */
  function playout(g0, maxPlies, color) {
    var g = clone(g0), plies = 0, i, k;
    while (!g.over && plies < maxPlies) {
      var opp = OTHER[g.turn];
      var cand = [], near = [];
      for (i = 0; i < g.N; i++) {
        if (g.cells[i] !== EMPTY) continue;
        if (g.inside8[opp][i]) continue;      // 规则 4：对方正交密封地，禁着
        cand.push(i);
        if (localShape(g, i, g.turn).own > 0) near.push(i);
      }
      if (!cand.length) { pass(g); plies++; continue; }
      var placed = false;
      while (cand.length) {                   // 被超级劫拒了就换下一个点
        var pool = (near.length && Math.random() < 0.7) ? near : cand;
        var pick = pool[(Math.random() * pool.length) | 0];
        if (play(g, pick).ok) { placed = true; break; }
        k = cand.indexOf(pick);
        if (k >= 0) cand.splice(k, 1);
        k = near.indexOf(pick);
        if (k >= 0) near.splice(k, 1);
      }
      if (!placed) pass(g);                   // 一个点都下不了 → 停一手
      plies++;
    }
    var s = scores(g);
    return (color === BLACK ? s.black - s.white : s.white - s.black);
  }

  /* 主入口 */
  function choose(g, difficulty) {
    if (g.over) return -1;
    var cfg = LEVELS[difficulty] || LEVELS.normal;
    var color = g.turn;
    var lm = legalMoves(g);
    if (!lm.length) return -1;

    var t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    var deadline = t0 + cfg.ms;

    /* 1) 候选 + 先验 */
    var caps = [], prior = [], i, k, st;
    for (k = 0; k < lm.length; k++) {
      i = lm[k];
      // v5：软环里的点不再算送死，能占就占；非法点由 priorOf 里的 play 拒绝
      st = priorOf(g, i, color);
      if (!st) continue;
      prior.push(st);
      if (st.cap) caps.push(st);
    }
    if (!prior.length) return -1;

    /* 2) 提子优先 */
    if (caps.length && Math.random() >= cfg.missCapture) {
      caps.sort(function (a, b) { return (b.cap - a.cap) || (b.area - a.area); });
      return caps[0].i;
    }

    /* 3) 取先验前 K 个 */
    prior.sort(function (a, b) { return b.p - a.p; });
    var K = Math.min(cfg.cands, prior.length);
    var cand = prior.slice(0, K);
    var sum = new Float64Array(K), cnt = new Int32Array(K);

    /* 4) 时间预算内轮流模拟 */
    var rounds = 0;
    while (true) {
      var progressed = false;
      for (k = 0; k < K; k++) {
        if (cnt[k] >= cfg.maxPer) continue;
        if ((typeof performance !== 'undefined' ? performance.now() : Date.now()) > deadline) break;
        var h = clone(g); h.turn = color; h.stonesLeft = 2;
        if (!play(h, cand[k].i).ok) { cnt[k] = cfg.maxPer; continue; }
        sum[k] += playout(h, cfg.depth, color);
        cnt[k]++;
        progressed = true;
      }
      rounds++;
      if (!progressed) break;
      if (rounds > 400) break;
    }

    /* 5) 取平均最高者 */
    var best = cand[0].i, bestV = -1e18;
    for (k = 0; k < K; k++) {
      if (!cnt[k]) continue;
      var v = sum[k] / cnt[k] + (Math.random() - 0.5) * cfg.noise;
      if (v > bestV) { bestV = v; best = cand[k].i; }
    }
    if (Math.random() < cfg.random) best = cand[(Math.random() * K) | 0].i;
    return best;
  }

  /* 供 UI 用：可提子点 / 可成环点 / 对方威胁点 */
  function analyze(g, color) {
    color = color || g.turn;
    var opp = OTHER[color];
    var mineCap = [], mineArea = [], oppCap = [], i;
    for (i = 0; i < g.N; i++) {
      if (g.cells[i] !== EMPTY || g.inside8[opp][i]) continue;
      var g2 = clone(g);
      if (g2.turn !== color) { g2.turn = color; g2.stonesLeft = 2; }
      var r = play(g2, i);
      if (!r.ok) continue;
      if (r.captured.length) mineCap.push({ i: i, n: r.captured.length });
      if (r.areaGain > 0) mineArea.push({ i: i, n: r.areaGain });
    }
    for (i = 0; i < g.N; i++) {
      if (g.cells[i] !== EMPTY || g.inside8[color][i]) continue;
      var h = clone(g); h.turn = opp; h.stonesLeft = 2;
      var r2 = play(h, i);
      if (r2.ok && r2.captured.length) oppCap.push({ i: i, n: r2.captured.length });
    }
    return { mineCap: mineCap, mineArea: mineArea, oppCap: oppCap };
  }

  return { choose: choose, analyze: analyze, playout: playout, LEVELS: LEVELS };
});
