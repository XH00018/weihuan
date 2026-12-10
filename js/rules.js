/* ============================================================
 * 围环 · 规则引擎 v9
 *
 *  1. 外缘预置：最外一圈按周长四等分，黑白相间
 *  2. 黑先下 1 子，之后双方每回合各下 2 子
 *  3. 棋子按 8 邻接（含斜角）连成一块
 *  4. 提子只有一种途径（拓扑包围）：新子必须参与成环，且只提它参与的
 *     那些简单环围住的敌子（8 连通棋子图里包含新子的双连通块，各算
 *     4 连通围区再取并集）。斜接环、正交环都算；只接在环外侧、和围住
 *     敌子的环只共用一个顶点的，不算参与那个环。
 *  5. 计分：己方棋子数 + 己方 8 连通严密封住的空点数（斜接软环不算地）
 *  6. 终局：无主空点归零且剩余填子无法形成提吃 / 连续两次停一手
 *  7. 超级劫：局面（棋盘 + 行棋方 + 剩余子数）一旦重复，这一手非法
 *  8. 平局：比分相同 → 累计落子少者胜；再相同才和棋
 *
 *  "围住"（提子）= 从棋盘边缘 4 连通地走不到的非己方格子
 *  "密封"（算地 / 禁着 / 结算）= 8 连通的水也灌不进去的正交环
 *  （对方棋子挡不住"水"，只有己方棋子是墙）。
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && typeof module.exports === 'object') module.exports = factory();
  else root.RingsRules = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var RULES_VERSION = 9;
  var EMPTY = 0, BLACK = 1, WHITE = 2;
  var OTHER = [0, 2, 1];

  /* ---------- 外缘 ---------- */
  function perimeterPath(n) {
    var p = [], c, r;
    for (c = 0; c < n; c++) p.push(c);
    for (r = 1; r < n; r++) p.push(r * n + (n - 1));
    for (c = n - 2; c >= 0; c--) p.push((n - 1) * n + c);
    for (r = n - 2; r >= 1; r--) p.push(r * n);
    return p;
  }

  /* ---------- 被围区域 ---------- */
  function computeInside(cells, n, color, eight) {
    var N = n * n;
    var reached = new Uint8Array(N);
    var stack = new Int32Array(N);
    var sp = 0, i, c, r;
    function push(x) { if (!reached[x] && cells[x] !== color) { reached[x] = 1; stack[sp++] = x; } }
    for (c = 0; c < n; c++) { push(c); push((n - 1) * n + c); }
    for (r = 1; r < n - 1; r++) { push(r * n); push(r * n + n - 1); }
    while (sp) {
      i = stack[--sp]; c = i % n; r = (i - c) / n;
      if (c > 0) push(i - 1);
      if (c < n - 1) push(i + 1);
      if (r > 0) push(i - n);
      if (r < n - 1) push(i + n);
      if (eight) {
        if (c > 0 && r > 0) push(i - n - 1);
        if (c < n - 1 && r > 0) push(i - n + 1);
        if (c > 0 && r < n - 1) push(i + n - 1);
        if (c < n - 1 && r < n - 1) push(i + n + 1);
      }
    }
    var mask = new Uint8Array(N), count = 0;
    for (i = 0; i < N; i++) {
      if (cells[i] !== color && !reached[i]) { mask[i] = 1; count++; }
    }
    return { mask: mask, count: count };
  }

  /* ---------- 棋块 ---------- */
  /* 8 连通取出 start 所在的己方棋块（同色棋子），返回掩码 */
  function groupMask(cells, n, start, color) {
    var N = n * n, grp = new Uint8Array(N), stack = [start], dc, dr, x, y, k;
    grp[start] = 1;
    while (stack.length) {
      var i = stack.pop(), c = i % n, r = (i - c) / n;
      for (dr = -1; dr <= 1; dr++) {
        for (dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          x = c + dc; y = r + dr;
          if (x < 0 || x >= n || y < 0 || y >= n) continue;
          k = y * n + x;
          if (!grp[k] && cells[k] === color) { grp[k] = 1; stack.push(k); }
        }
      }
    }
    return grp;
  }

  /* 只用 grp 里的棋子当墙，从棋盘边缘灌水，返回灌不进的格子（4 连通 = 提子用） */
  function computeInsideGroup(n, grp, eight) {
    var N = n * n, reached = new Uint8Array(N), stack = new Int32Array(N), sp = 0, i, c, r;
    function push(x) { if (!reached[x] && !grp[x]) { reached[x] = 1; stack[sp++] = x; } }
    for (c = 0; c < n; c++) { push(c); push((n - 1) * n + c); }
    for (r = 1; r < n - 1; r++) { push(r * n); push(r * n + n - 1); }
    while (sp) {
      i = stack[--sp]; c = i % n; r = (i - c) / n;
      if (c > 0) push(i - 1);
      if (c < n - 1) push(i + 1);
      if (r > 0) push(i - n);
      if (r < n - 1) push(i + n);
      if (eight) {
        if (c > 0 && r > 0) push(i - n - 1);
        if (c < n - 1 && r > 0) push(i - n + 1);
        if (c > 0 && r < n - 1) push(i + n - 1);
        if (c < n - 1 && r < n - 1) push(i + n + 1);
      }
    }
    var mask = new Uint8Array(N), count = 0;
    for (i = 0; i < N; i++) {
      if (!grp[i] && !reached[i]) { mask[i] = 1; count++; }
    }
    return { mask: mask, count: count };
  }

  /* 新子是否真的在某个环上：
     把它拿掉，看它的两个同色邻子是否还能连上（水从两条路流回来）。
     只斜贴着一颗子（吊坠）时拿掉就连不上了，不算环上的子。 */
  function onCycle(cells, n, i, color) {
    var c0 = i % n, r0 = (i - c0) / n, nbrs = [], dr, dc, x, y, k;
    for (dr = -1; dr <= 1; dr++) {
      for (dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        x = c0 + dc; y = r0 + dr;
        if (x < 0 || x >= n || y < 0 || y >= n) continue;
        k = y * n + x;
        if (cells[k] === color) nbrs.push(k);
      }
    }
    if (nbrs.length < 2) return false;
    var seen = new Uint8Array(n * n), targets = {}, j;
    for (j = 1; j < nbrs.length; j++) targets[nbrs[j]] = 1;
    var stack = [nbrs[0]];
    seen[nbrs[0]] = 1;
    while (stack.length) {
      var cur = stack.pop();
      if (targets[cur]) return true;
      var c = cur % n, r = (cur - c) / n;
      for (dr = -1; dr <= 1; dr++) {
        for (dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          x = c + dc; y = r + dr;
          if (x < 0 || x >= n || y < 0 || y >= n) continue;
          k = y * n + x;
          if (k === i || seen[k] || cells[k] !== color) continue;
          seen[k] = 1; stack.push(k);
        }
      }
    }
    return false;
  }

  /* 新子参与的所有简单环，在 4 连通意义上围住的格子（并集）。
     等价做法（已用随机局面和「枚举所有简单环」对拍验证）：
     8 连通棋子图里，取包含新子的双连通块（们），每块单独算 4 连通围区。
     只共用一个顶点的两个环属于不同块，所以“挂在环外侧”的新子不会误提。 */
  function cycleEnclosure(cells, n, start, candidates) {
    var N = n * n, color = cells[start], adj = [], i, dr, dc, c, r, x, y, k;
    var empty = new Uint8Array(N);
    if (!color) return empty;
    for (i = 0; i < N; i++) adj.push([]);
    for (i = 0; i < N; i++) {
      if (cells[i] !== color) continue;
      c = i % n; r = (i - c) / n;
      for (dr = -1; dr <= 1; dr++) {
        for (dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          x = c + dc; y = r + dr;
          if (x < 0 || x >= n || y < 0 || y >= n) continue;
          k = y * n + x;
          if (cells[k] === color) adj[i].push(k);
        }
      }
    }
    var disc = new Int32Array(N).fill(-1), low = new Int32Array(N);
    var est = [], blocks = [], time = 0;
    function dfs(u, parent) {
      disc[u] = low[u] = time++;
      for (var q = 0; q < adj[u].length; q++) {
        var v = adj[u][q];
        if (v === parent) continue;
        if (disc[v] === -1) {
          est.push(u, v);
          dfs(v, u);
          if (low[v] < low[u]) low[u] = low[v];
          if (low[v] >= disc[u]) {
            var verts = [];
            while (est.length) {
              var b = est.pop(), a = est.pop();
              verts.push(a, b);
              if (a === u && b === v) break;
            }
            blocks.push(verts);
          }
        } else if (disc[v] < disc[u]) {
          est.push(u, v);
          if (disc[v] < low[u]) low[u] = disc[v];
        }
      }
    }
    for (i = 0; i < N; i++) if (disc[i] === -1 && adj[i].length) dfs(i, -1);
    var union = new Uint8Array(N);
    for (i = 0; i < blocks.length; i++) {
      var verts = blocks[i], has = false, m = new Uint8Array(N), q;
      for (q = 0; q < verts.length; q++) {
        m[verts[q]] = 1;
      if (candidates ? candidates[verts[q]] : verts[q] === start) has = true;
      }
      if (!has) continue;
      var enc = computeInsideGroup(n, m, false);
      for (q = 0; q < N; q++) if (enc.mask[q]) union[q] = 1;
    }
    return union;
  }

  /* ---------- 开局 ---------- */
  function createGame(n, opts) {
    opts = opts || {};
    n = n || 18;
    var N = n * n, cells = new Uint8Array(N);
    var path = perimeterPath(n), L = path.length, arcLen = L / 4;
    var layout = opts.layout || 'side';
    var off = layout === 'corner' ? Math.floor(arcLen / 2) : 0;
    for (var i = 0; i < L; i++) {
      var k = (i + off) % L;
      var arc = Math.floor(k / arcLen);
      cells[path[i]] = (arc % 2 === 0) ? WHITE : BLACK;
    }
    var g = {
      n: n, N: N, cells: cells, layout: layout,
      inside: [null, null, null], insideCount: [0, 0, 0],
      inside8: [null, null, null], inside8Count: [0, 0, 0],
      turn: BLACK, stonesLeft: 1, passStreak: 0, over: false, endReason: null, moves: 0,
      capCount: [0, 0, 0],
      last: -1, history: [], posSeen: []
    };
    refreshInside(g);
    g.posSeen.push(posKey(g));
    return g;
  }

  function refreshInside(g) {
    for (var c = BLACK; c <= WHITE; c++) {
      var r = computeInside(g.cells, g.n, c, false);   // 4 连通：提子判定
      g.inside[c] = r.mask; g.insideCount[c] = r.count;
      var r8 = computeInside(g.cells, g.n, c, true);   // 8 连通：领地 / 终局判定
      g.inside8[c] = r8.mask; g.inside8Count[c] = r8.count;
    }
  }

  function cloneGame(g) {
    return {
      n: g.n, N: g.N, layout: g.layout,
      cells: new Uint8Array(g.cells),
      inside: [null, new Uint8Array(g.inside[1]), new Uint8Array(g.inside[2])],
      insideCount: [0, g.insideCount[1], g.insideCount[2]],
      inside8: [null, new Uint8Array(g.inside8[1]), new Uint8Array(g.inside8[2])],
      inside8Count: [0, g.inside8Count[1], g.inside8Count[2]],
      turn: g.turn, stonesLeft: g.stonesLeft, passStreak: g.passStreak,
      over: g.over, endReason: g.endReason, moves: g.moves,
      capCount: [0, g.capCount[1], g.capCount[2]],
      last: g.last, history: g.history.slice(),
      posSeen: g.posSeen.slice()
    };
  }

  function legalMoves(g) {
    var out = [], i;
    for (i = 0; i < g.N; i++) if (g.cells[i] === EMPTY) out.push(i);
    return out;
  }

  /* 无主空点：既不在黑地里也不在白地里的空点。 */
  function neutralCount(g) {
    var c = 0, i;
    for (i = 0; i < g.N; i++) {
      if (g.cells[i] !== EMPTY) continue;
      if (!g.inside8[BLACK][i] && !g.inside8[WHITE][i]) c++;
    }
    return c;
  }

  function canAutoSettle(g, options) {
    if (neutralCount(g) !== 0) return false;
    if (options && options.capture === false) return true;
    for (var color = BLACK; color <= WHITE; color++) {
      var opp = OTHER[color], filled = new Uint8Array(g.cells);
      var candidates = new Uint8Array(g.N), first = -1;
      for (var i = 0; i < g.N; i++) {
        if (filled[i] !== EMPTY) continue;
        if ((!options || options.enemyTerritory !== false) && g.inside8[opp][i]) continue;
        filled[i] = color;
        candidates[i] = 1;
        if (first < 0) first = i;
      }
      if (first < 0) continue;
      var enclosed = computeInside(filled, g.n, color, false).mask;
      if (!g.cells.some(function (stone, point) { return stone === opp && enclosed[point]; })) continue;

      // 首次提吃前，双方只会增加棋子。把己方可能填的格子一次填上，
      // 就能检查所有可能包含填子的环，包括需要数手铺垫的环。
      var enclosure = cycleEnclosure(filled, g.n, first, candidates);
      for (var j = 0; j < g.N; j++) {
        if (enclosure[j] && g.cells[j] === opp) return false;
      }
    }
    return true;
  }

  /* 局面指纹：棋盘 + 轮到谁 + 还剩几子。
     超级劫用它判断「这一手是否让局面回到了以前出现过的状态」。 */
  function posKey(g) {
    var s = '', i;
    for (i = 0; i < g.N; i++) s += g.cells[i];
    return s + '|' + g.turn + '|' + g.stonesLeft;
  }

  const koHistoryCache = new Map();
  function superkoBans(g, candidates) {
    const banned = new Uint8Array(g.N);
    if (g.over || (candidates && !candidates.length)) return banned;
    const next = g.stonesLeft === 1 ? '|' + OTHER[g.turn] + '|2' : '|' + g.turn + '|1';
    const permitted = candidates ? new Set(candidates) : null;
    let own = 0n, opponent = 0n;
    for (let i = g.N - 1; i >= 0; i--) {
      own = (own << 1n) | BigInt(g.cells[i] === g.turn);
      opponent = (opponent << 1n) | BigInt(g.cells[i] === OTHER[g.turn]);
    }
    for (const key of g.posSeen) {
      if (!key.endsWith(next)) continue;
      let masks = koHistoryCache.get(key);
      if (!masks) {
        masks = [0n, 0n, 0n];
        for (let i = g.N - 1; i >= 0; i--) {
          masks[BLACK] = (masks[BLACK] << 1n) | BigInt(key[i] === '1');
          masks[WHITE] = (masks[WHITE] << 1n) | BigInt(key[i] === '2');
        }
        koHistoryCache.set(key, masks);
        if (koHistoryCache.size > 4096) koHistoryCache.delete(koHistoryCache.keys().next().value);
      }
      const bit = masks[g.turn] ^ own;
      if (bit === 0n || (bit & (bit - 1n)) || (own & bit) || (masks[OTHER[g.turn]] & ~opponent)) continue;
      const point = bit.toString(2).length - 1;
      if (banned[point] || g.cells[point] !== EMPTY || g.inside8[OTHER[g.turn]][point]
          || (permitted && !permitted.has(point))) continue;
      const trial = cloneGame(g);
      if (play(trial, point, { superko: false }).ok && posKey(trial) === key) banned[point] = 1;
    }
    return banned;
  }

  /* 胜负判定：先比分（子 + 地）。
     分数相同时，累计落子多的一方输（子少者胜 = 效率高者胜）。
     累计落子 = 盘上剩余的子 + 被对方提掉的子。 */
  function resolveWinner(g) {
    var s = scores(g), i, b = 0, w = 0;
    for (i = 0; i < g.N; i++) {
      if (g.cells[i] === BLACK) b++; else if (g.cells[i] === WHITE) w++;
    }
    var pb = b + g.capCount[WHITE];   // 黑累计落子
    var pw = w + g.capCount[BLACK];   // 白累计落子
    if (s.black > s.white) return 'black';
    if (s.white > s.black) return 'white';
    if (pb < pw) return 'black';
    if (pw < pb) return 'white';
    return 'draw';
  }

  /* ---------- 落子 ---------- */
  function play(g, i, options) {
    if (g.over || i < 0 || i >= g.N || g.cells[i] !== EMPTY) return { ok: false };
    // 对方"全正交密封"的领地：永久禁着
    if ((!options || options.enemyTerritory !== false) && g.inside8[OTHER[g.turn]][i]) return { ok: false };
    var n = g.n, cells = g.cells, color = g.turn, opp = OTHER[color];
    var beforeArea = g.insideCount[color];
    // 超级劫需要的回滚快照
    var savedCells = new Uint8Array(cells);
    var savedLeft = g.stonesLeft, savedPass = g.passStreak;
    var savedMoves = g.moves, savedLast = g.last, savedCap = g.capCount[color];

    cells[i] = color;

    /* 规则 v8：只提「新子参与的简单环」围住的敌子。
       做法：8 连通棋子图里取包含新子的双连通块（们），每块单独算
       4 连通围区；斜接环、正交环都算。只是接在棋块外侧、和围住
       敌子的环只共用一个顶点的，不算参与那个环。 */
    var insideAfter = computeInside(cells, n, color, false);   // 己方有没有圈住东西（快速挡板）
    var captured = [];
    if ((!options || options.capture !== false) && insideAfter.count > 0) {
      var hasDead = false, j;
      for (j = 0; j < g.N; j++) {
        if (insideAfter.mask[j] && cells[j] === opp) { hasDead = true; break; }
      }
      if (hasDead) {
        var ring = cycleEnclosure(cells, n, i);
        for (j = 0; j < g.N; j++) {
          if (ring[j] && cells[j] === opp) { cells[j] = EMPTY; captured.push(j); }
        }
      }
    }

    // 提子前后己方包围区不变（被提的敌子对水来说是通的），直接复用
    g.inside[color] = insideAfter.mask; g.insideCount[color] = insideAfter.count;
    var r2 = computeInside(cells, n, opp, false);
    g.inside[opp] = r2.mask; g.insideCount[opp] = r2.count;
    for (var cc2 = BLACK; cc2 <= WHITE; cc2++) {
      var q8 = computeInside(cells, n, cc2, true);
      g.inside8[cc2] = q8.mask; g.inside8Count[cc2] = q8.count;
    }

    g.capCount[color] += captured.length;
    g.moves++; g.passStreak = 0; g.last = i;
    g.stonesLeft--;
    if (g.stonesLeft <= 0) { g.turn = opp; g.stonesLeft = (options && options.turnSize) || 2; }

    /* 超级劫：局面一旦重复即禁止落子。
       历史记录的是「每一颗子落下后」的局面（含剩余子数），
       所以同一回合内的中间局面也参与判定。
       配合"每回合 2 子"，天然产生围棋式打劫：
       想提回对方刚提的子，必须先下到别处让局面变化，才能回来提。 */
    var key = posKey(g);
    if ((!options || options.superko !== false) && g.posSeen.indexOf(key) >= 0) {
      cells.set(savedCells);
      g.turn = color; g.stonesLeft = savedLeft; g.passStreak = savedPass;
      g.moves = savedMoves; g.last = savedLast; g.capCount[color] = savedCap;
      refreshInside(g);
      return { ok: false, superko: true };
    }
    g.history.push(i);
    g.posSeen.push(key);

    if ((!options || options.autoSettle !== false) && canAutoSettle(g, options)) {
      g.over = true; g.endReason = 'settled';
    }

    return { ok: true, captured: captured, areaGain: insideAfter.count - beforeArea };
  }

  function pass(g) {
    if (g.over) return;
    g.passStreak++;
    if (g.passStreak >= 2) { g.over = true; g.endReason = 'twopass'; return; }
    g.turn = OTHER[g.turn];
    g.stonesLeft = 2;
  }

  /* 地被围住的空点（计分/显示用） */
  function territory(g) {
    var b = 0, w = 0, i;
    for (i = 0; i < g.N; i++) {
      if (g.cells[i] !== EMPTY) continue;
      if (g.inside8[BLACK][i]) b++;
      if (g.inside8[WHITE][i]) w++;
    }
    return { black: b, white: w };
  }

  function scores(g) {
    var b = 0, w = 0, i, v;
    for (i = 0; i < g.N; i++) {
      v = g.cells[i];
      if (v === BLACK) b++; else if (v === WHITE) w++;
    }
    var t = territory(g);
    return { black: b + t.black, white: w + t.white };
  }

  function preview(g, i) {
    if (g.cells[i] !== EMPTY) return { ok: false };
    var g2 = cloneGame(g);
    var r = play(g2, i);
    if (!r.ok) return { ok: false };
    return {
      ok: true, captured: r.captured, areaGain: r.areaGain,
      cells: g2.cells, inside: g2.inside, insideCount: g2.insideCount
    };
  }

  /* 斜接的"针孔"：两颗同色子斜点接触、两侧共用格都空 */
  function needlePoints(cells, n) {
    var W = n - 1, out = [];
    for (var r = 0; r < W; r++) {
      for (var c = 0; c < W; c++) {
        var i00 = r * n + c, i01 = i00 + 1, i10 = i00 + n, i11 = i10 + 1;
        var v = cells[i00];
        if (v !== EMPTY && v === cells[i11] && cells[i01] === EMPTY && cells[i10] === EMPTY) {
          out.push({ a: i01, b: i10, color: v });
        }
        v = cells[i01];
        if (v !== EMPTY && v === cells[i10] && cells[i00] === EMPTY && cells[i11] === EMPTY) {
          out.push({ a: i00, b: i11, color: v });
        }
      }
    }
    return out;
  }

  /* 测试用 */
  function setCells(g, list) {
    for (var k = 0; k < list.length; k++) {
      var v = list[k];
      g.cells[v[1] * g.n + v[0]] = v[2];
    }
    refreshInside(g);
  }

  return {
    RULES_VERSION: RULES_VERSION,
    EMPTY: EMPTY, BLACK: BLACK, WHITE: WHITE, OTHER: OTHER,
    createGame: createGame, cloneGame: cloneGame, refreshInside: refreshInside,
    computeInside: computeInside,
    legalMoves: legalMoves, play: play, pass: pass, neutralCount: neutralCount, canAutoSettle: canAutoSettle,
    isForbidden: function (g, i) { return !!g.inside8[OTHER[g.turn]][i]; },
    resolveWinner: resolveWinner,
    posKey: posKey, superkoBans: superkoBans,
    onCycle: onCycle,
    cycleEnclosure: cycleEnclosure,
    groupMask: groupMask,
    computeInsideGroup: computeInsideGroup,
    territory: territory, scores: scores,
    preview: preview, setCells: setCells, perimeterPath: perimeterPath,
    needlePoints: needlePoints
  };
});
