/* ============================================================
 * 围环 · PUCT MCTS（神经网络版）
 *
 * 纯逻辑，不含推理后端：
 *   var m = new RingsMCTS.Search({
 *     rules: R,
 *     encode: function (g) { return planes; },       // Float32Array(9*N)
 *     evaluate: function (planes) { return Promise<{policy,value}>; },
 *     cPuct: 1.5
 *   });
 *   await m.run(game, { budgetMs: 4000, maxSims: 400, onProgress: fn });
 *   var move = m.bestMove({ temperature: 0.05 });
 *
 * 和 train/train.py 的 search_batched 对齐：
 *   - 候选 = sensible_list（剔掉对方正交密封的领地）
 *   - 先验 = softmax(policy) 在候选上重新归一化
 *   - PUCT：Q + c_puct * P * sqrt(N+1) / (1+n)
 *   - 叶子价值 = 网络 value（当前行棋方视角）
 *   - 回传时按实际行棋方转换分值视角
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && typeof module.exports === 'object') {
    module.exports = factory(require('./rules.js'));
  } else {
    root.RingsMCTS = factory(root.RingsRules);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R) {
  'use strict';

  var EMPTY = R.EMPTY, BLACK = R.BLACK;

  function now() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }

  /* 和 train/engine.py 的 sensible_list 一致：
     候选 = 所有合法空点（只剔掉对方 8 连通严密封住的禁着区）。
     v5 之后软环里的点不再算「送死」，己方领地内也可能为吃子落子，均保留。 */
  function sensibleMoves(g) {
    var opp = R.OTHER[g.turn];
    var out = [], i;
    for (i = 0; i < g.N; i++) {
      if (g.cells[i] !== EMPTY) continue;
      if (g.inside8[opp][i]) continue;      // 对方正交密封地：禁着
      out.push(i);
    }
    return out;
  }

  /* 终局价值：胜 +1 / 负 -1 / 和 0，视角 = 当前行棋方。
     胜负按 rules.resolveWinner（规则 8：比分相同 → 累计落子少者胜）。 */
  function terminalValue(g, valueTarget, scoreUtility) {
    var w = R.resolveWinner(g);
    var v = (w === 'black') ? 1 : (w === 'white' ? -1 : 0);
    if (valueTarget === 'score') {
      var score = R.scores(g);
      v = ((score.black - score.white) || 0.5 * v) / g.N;
    }
    if (valueTarget === 'joint') {
      var points = R.scores(g);
      v += scoreUtility * (points.black - points.white) / g.N;
    }
    return g.turn === BLACK ? v : -v;
  }

  function Node(st, prior) {
    this.st = st || null;
    this.prior = prior || 0;
    this.N = 0;
    this.W = 0;
    this.vl = 0;
    this.win = 0;
    this.loss = 0;
    this.wdlVisits = 0;
    this.children = null;    // null=没展开；[]=终局/无着
    this.value = 0;
    this.score = this.scoreSum = 0;
    this.ownershipVisits = 0;
  }

  function Search(opts) {
    opts = opts || {};
    this.R = opts.rules || R;
    this.encode = opts.encode;
    this.evaluate = opts.evaluate;
    this.evaluateBatch = opts.evaluateBatch || null;
    this.leafBatch = opts.leafBatch || 1;
    this.virtualLoss = opts.virtualLoss != null ? opts.virtualLoss : 1.0;
    this.valueTarget = opts.valueTarget;
    this.scoreUtility = opts.scoreUtility ?? 0.25;
    this.dynamicScoreUtility = opts.dynamicScoreUtility;
    this.scoreCenter = 0;
    this.trackWdl = opts.trackWdl === true;
    this.cPuct = opts.cPuct || 1.5;
    this.root = null;
    this.map = new Map();
    this.maxNodes = opts.maxNodes || 16000;
    this.lastDepth = 0;
    this.totalEvals = 0;
    this.totalEvalMs = 0;
    this.searches = 0;
  }

  Search.prototype._register = function (node) {
    if (!node || !node.st) return;
    this.map.set(R.posKey(node.st), node);
  };

  Search.prototype._rebuildMap = function () {
    this.map = new Map();
    var stack = [this.root], guard = 0;
    while (stack.length && guard++ < this.maxNodes * 2) {
      var nd = stack.pop();
      this._register(nd);
      if (nd.children) {
        for (var k = 0; k < nd.children.length; k++) {
          if (nd.children[k].child.st) stack.push(nd.children[k].child);
        }
      }
    }
  };

  Search.prototype._trimTree = function () {
    // Keep shallow branches and their visit totals during open-ended analysis.
    var queue = [this.root];
    for (var i = 0; i < queue.length; i++) {
      var node = queue[i];
      if (!node.children || !node.children.length) continue;
      if (i >= this.maxNodes / 2) {
        node.children = null;
      } else {
        for (var edge of node.children) {
          if (edge.child.st) queue.push(edge.child);
        }
      }
    }
    this._rebuildMap();
  };

  Search.prototype._newRoot = function (key, st) {
    // 新树：旧树整个丢掉（否则一局下来 map 会攒几十万个节点）
    this.map = new Map();
    var node = new Node(st, 1);
    this.root = node;
    this.map.set(key, node);
    return node;
  };

  /* 展开：返回该节点的价值（当前行棋方视角）。 */
  Search.prototype._terminal = function (node, game) {
    node.wdl = terminalWdl(game);
    if (this.dynamicScoreUtility == null) {
      node.value = terminalValue(game, this.valueTarget, this.scoreUtility);
    } else {
      var points = R.scores(game);
      node.score = (points.black - points.white) * (game.turn === BLACK ? 1 : -1);
      node.value = node.wdl[2] - node.wdl[0];
    }
    return node.value;
  };

  Search.prototype._applyEval = function (node, moves, out) {
    var logits = out.policy, value = out.value;
    var max = -Infinity, k;
    for (k = 0; k < moves.length; k++) {
      if (logits[moves[k]] > max) max = logits[moves[k]];
    }
    var ws = new Float64Array(moves.length), sum = 0;
    for (k = 0; k < moves.length; k++) {
      var w = Math.exp(logits[moves[k]] - max);
      if (!isFinite(w)) w = 0;
      ws[k] = w; sum += w;
    }
    if (!(sum > 0)) {
      for (k = 0; k < moves.length; k++) ws[k] = 1;
      sum = moves.length;
    }
    node.children = [];
    for (k = 0; k < moves.length; k++) {
      node.children.push({ move: moves[k], prior: ws[k] / sum, child: new Node() });
    }
    node.value = value;
    node.wdl = out.wdl;
    node.ownership = out.ownership;
    if (this.dynamicScoreUtility != null) {
      node.score = out.score;
      node.value = out.wdl[2] - out.wdl[0];
    }
    return node.value;
  };

  Search.prototype._expandBatch = async function (nodes) {
    var pending = [];
    var planesList = [];
    var seen = new Set();
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.children !== null || seen.has(node)) continue;
      seen.add(node);
      var g = node.st;
      if (g.over) {
        node.children = [];
        this._terminal(node, g);
        continue;
      }
      var moves = sensibleMoves(g);
      var banned = R.superkoBans(g, moves);
      moves = moves.filter(function (move) { return !banned[move]; });
      if (!moves.length) {
        var passed = R.cloneGame(g);
        R.pass(passed);
        if (passed.over) {
          node.children = [];
          this._terminal(node, passed);
          if (passed.turn !== g.turn) {
            node.value = -node.value;
            node.score = -node.score;
            node.wdl.reverse();
          }
        } else {
          node.children = [{ move: -1, prior: 1, child: new Node(passed, 1) }];
        }
        continue;
      }
      pending.push({ node: node, moves: moves });
      planesList.push(this.encode(g, banned));
    }
    if (!pending.length) return;
    var t0 = now();
    var outs;
    if (pending.length === 1 || !this.evaluateBatch) {
      outs = [];
      for (var j = 0; j < planesList.length; j++) {
        outs.push(await this.evaluate(planesList[j]));
      }
    } else {
      outs = await this.evaluateBatch(planesList);
    }
    this.totalEvals += pending.length;
    this.totalEvalMs += now() - t0;
    for (var m = 0; m < pending.length; m++) {
      this._applyEval(pending[m].node, pending[m].moves, outs[m]);
    }
  };

  Search.prototype._expand = async function (node) {
    await this._expandBatch([node]);
    return node.value;
  };

  function terminalWdl(game) {
    var winner = R.resolveWinner(game);
    if (winner === 'draw') return [0, 1, 0];
    var won = winner === (game.turn === BLACK ? 'black' : 'white');
    return won ? [0, 0, 1] : [1, 0, 0];
  }

  Search.prototype._q = function (node, turn) {
    if (!node.N) return 0;
    var sign = node.st.turn === turn ? 1 : -1;
    var result = sign * node.W / node.N;
    if (this.dynamicScoreUtility == null) return result;
    var margin = sign * node.scoreSum / node.N;
    var width = this.root.st.n;
    var center = this.root.st.turn === turn ? this.scoreCenter : -this.scoreCenter;
    return result + (2 / Math.PI) * (0.10 * Math.atan(margin / (2 * width)) +
      this.dynamicScoreUtility * Math.atan((margin - center) / (0.75 * width)));
  };

  Search.prototype._select = function (node) {
    var sqrtN = Math.sqrt(node.N + 1);
    var parentQ;
    if (node.N) {
      parentQ = this._q(node, node.st.turn);
    } else {
      parentQ = node.value;
      if (this.dynamicScoreUtility != null) {
        var width = this.root.st.n;
        var center = this.root.st.turn === node.st.turn ? this.scoreCenter : -this.scoreCenter;
        parentQ += (2 / Math.PI) * (0.10 * Math.atan(node.score / (2 * width)) +
          this.dynamicScoreUtility * Math.atan((node.score - center) / (0.75 * width)));
      }
    }
    var visitedPolicy = 0;
    if (node.N) {
      for (var j = 0; j < node.children.length; j++) {
        if (node.children[j].child.N) visitedPolicy += node.children[j].prior;
      }
    }
    var fpu = visitedPolicy > 0 ? parentQ - 0.20 * Math.sqrt(visitedPolicy) : parentQ;
    var vlVal = fpu - this.virtualLoss;
    var best = null, bestS = -Infinity, cPuct = this.cPuct;
    for (var k = 0; k < node.children.length; k++) {
      var e = node.children[k], ch = e.child;
      var v = ch.vl || 0;
      var nEff = ch.N + v;
      if (!nEff) {
        var u0 = fpu + cPuct * e.prior * sqrtN;
        if (u0 > bestS) { bestS = u0; best = e; }
        continue;
      }
      var qEff = ch.N ? (this._q(ch, node.st.turn) * ch.N + vlVal * v) / nEff : vlVal;
      var u = cPuct * e.prior * sqrtN / (1 + nEff);
      var s = qEff + u;
      if (s > bestS) { bestS = s; best = e; }
    }
    return best;
  };

  Search.prototype._ensureState = function (parent, edge) {
    var ch = edge.child;
    if (ch.st) return ch;
    var st = R.cloneGame(parent.st);
    var res = R.play(st, edge.move);
    if (!res.ok) return null; // 超级劫要等实际落子后才能判定
    ch.st = st;
    this._register(ch);
    return ch;
  };

  /* 跑一次搜索。state 会被 clone，调用方的棋局不会被搜索改动。 */
  Search.prototype.run = async function (state, opts) {
    opts = opts || {};
    var budget = opts.budgetMs != null ? opts.budgetMs : 4000;
    var maxSims = opts.maxSims != null ? opts.maxSims : 100000;
    var cancel = opts.cancel || null;
    var onProgress = opts.onProgress || null;
    var t0 = now();
    var key = R.posKey(state);
    var reuse = opts.reuse !== false;

    var node = null;
    if (reuse && this.root && R.posKey(this.root.st) === key) node = this.root;
    if (!node && reuse) node = this.map.get(key) || null;
    if (node && (node.st.passStreak !== state.passStreak ||
        node.st.capCount[1] !== state.capCount[1] || node.st.capCount[2] !== state.capCount[2] ||
        node.st.posSeen.length !== state.posSeen.length ||
        !node.st.posSeen.every(function (pos, i) { return pos === state.posSeen[i]; }))) {
      node = null;
    }
    if (node) {
      this.root = node;
      this._rebuildMap();
    } else {
      this._newRoot(key, R.cloneGame(state));
    }
    this.searches++;

    if (this.root.children === null) await this._expand(this.root);
    var expected = this.root.N ? this.root.scoreSum / this.root.N : this.root.score;
    var cap = 0.75 * state.n;
    this.scoreCenter = expected - Math.max(-cap, Math.min(cap, 0.20 * expected));

    var sims = 0, cancelled = false, lastReport = t0, depth = 0, pausedMs = 0;
    var batchSize = Math.max(1, opts.leafBatch || this.leafBatch || 1);
    while (sims < maxSims) {
      if (cancel && cancel()) { cancelled = true; break; }
      if (opts.commit && opts.commit()) break;
      if (opts.paused && opts.paused()) {
        var pauseStart = now();
        await new Promise(function (resolve) { setTimeout(resolve, 40); });
        pausedMs += now() - pauseStart;
        continue;
      }
      if (now() - t0 - pausedMs >= (opts.getBudget ? opts.getBudget() : budget)) break;
      var b = Math.min(batchSize, maxSims - sims);
      var leaves = [];
      var leafNodes = [];
      for (var bi = 0; bi < b; bi++) {
        var path = [this.root], cur = this.root, d = 0;
        while (cur.children && cur.children.length) {
          var edge = this._select(cur);
          if (!edge) break;
          var child = this._ensureState(cur, edge);
          if (!child) {
            cur.children.splice(cur.children.indexOf(edge), 1);
            continue;
          }
          cur = child;
          path.push(cur);
          d++;
          if (cur.children === null) break;
        }
        for (var pi = 0; pi < path.length; pi++) path[pi].vl++;
        leaves.push({ path: path, node: cur });
        leafNodes.push(cur);
        if (d > depth) depth = d;
      }
      try {
        await this._expandBatch(leafNodes);
      } catch (err) {
        for (var ci = 0; ci < leaves.length; ci++) {
          var pErr = leaves[ci].path;
          for (var cj = 0; cj < pErr.length; cj++) pErr[cj].vl = Math.max(0, pErr[cj].vl - 1);
        }
        throw err;
      }
      for (var li = 0; li < leaves.length; li++) {
        var pathL = leaves[li].path;
        var leaf = leaves[li].node;
        var val = leaf.value;
        var leafTurn = leaf.st.turn;
        if (leaf.ownership) {
          var root = this.root;
          var ownership = leaf.ownership;
          var ownerSign = root.st.turn === leafTurn ? 1 : -1;
          if (!root.ownershipSum) root.ownershipSum = new Float32Array(ownership.length);
          for (var p = 0; p < ownership.length; p++) root.ownershipSum[p] += ownerSign * ownership[p];
          root.ownershipVisits++;
        }
        for (var i = pathL.length - 1; i >= 0; i--) {
          var nd = pathL[i];
          nd.vl--;
          nd.N++;
          nd.W += (nd.st.turn === leafTurn) ? val : -val;
          if (this.dynamicScoreUtility != null) {
            nd.scoreSum += nd.st.turn === leafTurn ? leaf.score : -leaf.score;
          }
          if (this.trackWdl && leaf.wdl) {
            var sameTurn = nd.st.turn === leafTurn;
            nd.win += leaf.wdl[sameTurn ? 2 : 0];
            nd.loss += leaf.wdl[sameTurn ? 0 : 2];
            nd.wdlVisits++;
          }
        }
      }
      sims += leaves.length;
      if (sims % 256 < leaves.length && this.map.size >= this.maxNodes) this._trimTree();
      if (onProgress && now() - lastReport >= 160) {
        this.lastDepth = depth;
        lastReport = now();
        onProgress(this.stats(t0, sims, pausedMs));
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
      }
    }
    this.lastDepth = depth;

    var st = this.stats(t0, sims, pausedMs);
    st.sims = sims;
    st.newSims = sims;
    st.cancelled = cancelled;
    st.elapsed = now() - t0;
    st.evalCount = this.totalEvals;
    st.avgEvalMs = this.totalEvals ? this.totalEvalMs / this.totalEvals : 0;
    return st;
  };

  Search.prototype._extractPV = function (edge, rootTurn, maxPlies) {
    var seq = [];
    if (!edge || edge.move < 0) return seq;
    seq.push({ move: edge.move, color: rootTurn });
    var cur = edge.child;
    var limit = maxPlies || 8;
    while (cur && cur.st && cur.children && cur.children.length && seq.length < limit) {
      var best = null, bestN = 0, bestP = -1;
      for (var k = 0; k < cur.children.length; k++) {
        var e = cur.children[k];
        if (e.move < 0) continue;
        if (e.child.N > bestN || (e.child.N === bestN && bestN > 0 && e.prior > bestP)) {
          best = e; bestN = e.child.N; bestP = e.prior;
        }
      }
      if (!best) break;
      seq.push({ move: best.move, color: cur.st.turn });
      cur = best.child;
    }
    return seq;
  };

  Search.prototype.stats = function (t0, newSims, pausedMs) {
    var ch = this.root && this.root.children ? this.root.children : [];
    var rootTurn = this.root && this.root.st ? this.root.st.turn : BLACK;
    var rootValue = this.root ? this._q(this.root, rootTurn) : 0;
    var top = [];
    for (var k = 0; k < ch.length; k++) {
      var n = ch[k].child.N;
      var q = this._q(ch[k].child, rootTurn);
      var child = ch[k].child;
      var swapped = child.st && this.root.st && child.st.turn !== rootTurn;
      top.push({
        move: ch[k].move,
        visits: n,
        q: q,
        score: n > 0 ? ((swapped ? -1 : 1) * child.scoreSum / n) : null,
        win: child.wdlVisits ? (swapped ? child.loss : child.win) / child.wdlVisits : null,
        loss: child.wdlVisits ? (swapped ? child.win : child.loss) / child.wdlVisits : null,
        prior: ch[k].prior,
        _edge: ch[k]
      });
    }
    top.sort(function (a, b) { return (b.visits - a.visits) || (b.prior - a.prior); });
    var top8 = top.slice(0, 8);
    for (var t = 0; t < top8.length; t++) {
      top8[t].pv = top8[t].visits > 0 ? this._extractPV(top8[t]._edge, rootTurn, 8) : [];
      delete top8[t]._edge;
    }
    var elapsedSec = t0 ? Math.max(0.05, (now() - t0 - (pausedMs || 0)) / 1000) : 0;
    var speed = (newSims && elapsedSec > 0) ? Math.round(newSims / elapsedSec) : 0;
    return {
      visits: this.root ? this.root.N : 0,
      turn: rootTurn,
      value: rootValue,
      rootScore: this.root && this.root.N > 0 ? this.root.scoreSum / this.root.N : (this.root ? this.root.score : null),
      ownership: this.root && this.root.ownershipVisits
        ? this.root.ownershipSum.map((value) => value / this.root.ownershipVisits) : null,
      ownershipVisits: this.root ? this.root.ownershipVisits : 0,
      rootWin: this.root && this.root.wdlVisits ? this.root.win / this.root.wdlVisits : null,
      rootLoss: this.root && this.root.wdlVisits ? this.root.loss / this.root.wdlVisits : null,
      rootWdlVisits: this.root ? this.root.wdlVisits : 0,
      best: top8.length ? top8[0].move : -1,
      top: top8,
      depth: this.lastDepth,
      speed: speed
    };
  };

  Search.prototype._edgeWinrate = function (edge, rootTurn) {
    var ch = edge && edge.child;
    if (!ch || !ch.N) return 0;
    if (ch.wdlVisits > 0) {
      var swapped = ch.st && this.root && this.root.st && ch.st.turn !== rootTurn;
      var w = (swapped ? ch.loss : ch.win) / ch.wdlVisits;
      var l = (swapped ? ch.win : ch.loss) / ch.wdlVisits;
      return w + 0.5 * Math.max(0, 1 - w - l);
    }
    var q = this._q(ch, rootTurn);
    return Math.max(0, Math.min(1, (q + 1) * 0.5));
  };

  Search.prototype.bestMove = function (opts) {
    opts = opts || {};
    var ch = this.root && this.root.children;
    if (!ch || !ch.length) return -1;
    var temp = opts.temperature != null ? opts.temperature : 0.05;
    var maxWinDrop = opts.maxWinDrop != null ? opts.maxWinDrop : 1.0;
    var minVisitRatio = opts.minVisitRatio != null ? opts.minVisitRatio : 0.0;
    var rootTurn = this.root && this.root.st ? this.root.st.turn : BLACK;
    var total = 0, k;
    var best = null, bestN = -1, bestP = -1;
    for (k = 0; k < ch.length; k++) {
      var e0 = ch[k], n0 = e0.child.N;
      total += n0;
      if (n0 > bestN || (n0 === bestN && e0.prior > bestP)) {
        if (!this._ensureState(this.root, e0)) continue;
        best = e0; bestN = n0; bestP = e0.prior;
      }
    }
    if (!best) return -1;
    if (total === 0 || temp <= 0.05 || bestN <= 1) {
      return best.move;
    }
    var bestWr = this._edgeWinrate(best, rootTurn);
    var minVisits = Math.max(1, Math.ceil(bestN * minVisitRatio));
    var pool = [];
    for (k = 0; k < ch.length; k++) {
      var e = ch[k];
      if (e.child.N < minVisits) continue;
      if (e !== best) {
        if (!this._ensureState(this.root, e)) continue;
        if (bestWr - this._edgeWinrate(e, rootTurn) > maxWinDrop) continue;
      }
      pool.push(e);
    }
    if (pool.length <= 1) return best.move;
    var ws = new Float64Array(pool.length), sum = 0;
    var invT = 1 / temp;
    for (k = 0; k < pool.length; k++) {
      // 相对 bestN 归一化，避免大搜索数下 Math.pow 溢出
      var w = Math.pow(pool[k].child.N / bestN, invT);
      if (!isFinite(w) || w < 0) w = 0;
      ws[k] = w; sum += w;
    }
    if (!(sum > 0)) return best.move;
    var r = Math.random() * sum, acc = 0;
    for (k = 0; k < pool.length; k++) {
      acc += ws[k];
      if (acc >= r) return pool[k].move;
    }
    return pool[pool.length - 1].move;
  };

  /* 当前搜索树占用（调试/监控用） */
  Search.prototype.size = function () {
    return this.map.size;
  };

  Search.prototype.reset = function () {
    this.root = null;
    this.map = new Map();
    this.lastDepth = 0;
  };

  return {
    Search: Search,
    sensibleMoves: sensibleMoves,
    terminalValue: terminalValue
  };
});

