/* 围环 · 多形状通用图拓扑规则引擎（方形 18×18 / 圆形 / 正六边形）
 * 严格遵循围环 v9 正式规则（Tarjan 双连通闭环提子 + 密封领地禁入 + 超级劫 + 终局保留反击）。
 * 仅供好友约战与本地双人使用；AI 陪练与训练继续使用 js/rules.js 的 18×18 方形引擎。
 */
(function (root) {
  'use strict';

  const RULES_VERSION = 9;
  const EMPTY = 0, BLACK = 1, WHITE = 2;
  const OTHER = [0, WHITE, BLACK];

  const SHAPES = {
    square: {
      id: 'square',
      name: '方形（18×18）',
      short: '方形 18×18',
      desc: '标准 18×18 方形棋盘，324 格，八邻接合环 / 四邻接密封',
      defaultOpening: 'corner',
      openings: [
        { id: 'corner', name: '角式开局', desc: '黑白各占两个对角（默认）' },
        { id: 'side', name: '边式开局', desc: '白占上下两边、黑占左右两边' },
      ],
    },
    circle: {
      id: 'circle',
      name: '圆形（261 格）',
      short: '圆形棋盘',
      desc: '圆盘棋局，261 格（外缘 48 子），八邻接合环 / 四邻接密封',
      defaultOpening: 'quad',
      openings: [
        { id: 'half', name: '两段对半', desc: '半圈黑边连在一起，半圈白边连在一起' },
        { id: 'quad', name: '四段交替', desc: '外缘分为四段 90° 圆弧，黑白交替' },
        { id: 'hex', name: '六段交替', desc: '外缘分为六段 60° 圆弧，黑白交替' },
      ],
    },
    hex: {
      id: 'hex',
      name: '正六边形（217 格）',
      short: '正六边形',
      desc: '每边 9 格正六边形蜂巢棋盘，217 格（外缘 48 子），六邻接闭环即密封',
      defaultOpening: 'alt6',
      openings: [
        { id: 'split3', name: '三黑连三白', desc: '三条黑边连在一起，三条白边连在一起' },
        { id: 'alt6', name: '黑白边交替', desc: '六条边按黑、白、黑、白、黑、白交替出现' },
        { id: 'corner6', name: '六角错位交替', desc: '以六个顶点为中心分段，黑白六段交替' },
      ],
    },
  };

  const topoCache = Object.create(null);

  function buildSquareTopo() {
    const n = 18;
    const N = n * n;
    const coords = new Array(N);
    const labels = new Array(N);
    const isBoundary = new Uint8Array(N);
    const adjRing = new Array(N);
    const adjWaterCap = new Array(N);
    const adjWaterSeal = new Array(N);

    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const i = r * n + c;
        coords[i] = { x: c - (n - 1) / 2, y: r - (n - 1) / 2, r, c };
        labels[i] = String.fromCharCode(65 + c) + (r + 1);
        if (r === 0 || r === n - 1 || c === 0 || c === n - 1) isBoundary[i] = 1;
        const n4 = [];
        const n8 = [];
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (!dr && !dc) continue;
            const nr = r + dr, nc = c + dc;
            if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
            const ni = nr * n + nc;
            n8.push(ni);
            if (!dr || !dc) n4.push(ni);
          }
        }
        adjRing[i] = n8;
        adjWaterCap[i] = n4;
        adjWaterSeal[i] = n8;
      }
    }

    const perimeter = [];
    for (let c = 0; c < n; c++) perimeter.push(c);
    for (let r = 1; r < n; r++) perimeter.push(r * n + (n - 1));
    for (let c = n - 2; c >= 0; c--) perimeter.push((n - 1) * n + c);
    for (let r = n - 2; r >= 1; r--) perimeter.push(r * n);

    const boundaryList = [];
    for (let i = 0; i < N; i++) if (isBoundary[i]) boundaryList.push(i);

    return {
      shape: 'square',
      N,
      gridN: n,
      cellRadius: 0.44,
      minX: -9, maxX: 9, minY: -9, maxY: 9,
      coords,
      labels,
      isBoundary,
      boundaryList,
      perimeter,
      adjRing,
      adjWaterCap,
      adjWaterSeal,
      cellKind: 'square',
    };
  }

  function buildCircleTopo() {
    const R2 = 82;
    const Rmax = 9;
    const keyToIdx = new Map();
    const rcList = [];
    for (let r = -Rmax; r <= Rmax; r++) {
      for (let c = -Rmax; c <= Rmax; c++) {
        if (r * r + c * c <= R2) {
          keyToIdx.set(r + ',' + c, rcList.length);
          rcList.push([r, c]);
        }
      }
    }
    const N = rcList.length;
    const coords = new Array(N);
    const labels = new Array(N);
    const isBoundary = new Uint8Array(N);
    const adjRing = new Array(N);
    const adjWaterCap = new Array(N);
    const adjWaterSeal = new Array(N);

    for (let i = 0; i < N; i++) {
      const [r, c] = rcList[i];
      coords[i] = { x: c, y: r, r, c };
      labels[i] = String.fromCharCode(65 + c + Rmax) + (r + Rmax + 1);
      const n4 = [];
      const n8 = [];
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const ni = keyToIdx.get((r + dr) + ',' + (c + dc));
          if (ni === undefined) {
            if (!dr || !dc) isBoundary[i] = 1;
          } else {
            n8.push(ni);
            if (!dr || !dc) n4.push(ni);
          }
        }
      }
      adjRing[i] = n8;
      adjWaterCap[i] = n4;
      adjWaterSeal[i] = n8;
    }

    const boundaryList = [];
    for (let i = 0; i < N; i++) if (isBoundary[i]) boundaryList.push(i);
    // 顺时针排序外缘（从正上方 12 点钟方向开始）
    const perimeter = boundaryList.slice().sort((a, b) => {
      const ca = coords[a], cb = coords[b];
      const angA = (Math.atan2(ca.y, ca.x) + Math.PI * 2.5) % (Math.PI * 2);
      const angB = (Math.atan2(cb.y, cb.x) + Math.PI * 2.5) % (Math.PI * 2);
      return angA - angB;
    });

    return {
      shape: 'circle',
      N,
      gridN: 19,
      cellRadius: 0.44,
      minX: -9.6, maxX: 9.6, minY: -9.6, maxY: 9.6,
      coords,
      labels,
      isBoundary,
      boundaryList,
      perimeter,
      adjRing,
      adjWaterCap,
      adjWaterSeal,
      cellKind: 'circle',
    };
  }

  function buildHexTopo() {
    // 正六边形：轴坐标 (q, r)，满足 max(|q|, |r|, |q+r|) <= R，R=8 -> 217 格，外缘 48 格（每边 8 步）
    const R = 8;
    const SQRT3 = Math.sqrt(3);
    const keyToIdx = new Map();
    const qrList = [];
    for (let r = -R; r <= R; r++) {
      const qMin = Math.max(-R, -r - R);
      const qMax = Math.min(R, -r + R);
      for (let q = qMin; q <= qMax; q++) {
        keyToIdx.set(q + ',' + r, qrList.length);
        qrList.push([q, r]);
      }
    }
    const N = qrList.length;
    const coords = new Array(N);
    const labels = new Array(N);
    const isBoundary = new Uint8Array(N);
    const adjRing = new Array(N);
    const adjWaterCap = new Array(N);
    const adjWaterSeal = new Array(N);
    const DIRS6 = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < N; i++) {
      const [q, r] = qrList[i];
      // 平顶六边形布局（上、下为水平直边，视觉端庄对称）
      const x = 1.5 * q;
      const y = SQRT3 * (r + q * 0.5);
      coords[i] = { x, y, q, r };
      labels[i] = String.fromCharCode(65 + q + R) + (r + R + 1);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const s = -q - r;
      if (Math.abs(q) === R || Math.abs(r) === R || Math.abs(s) === R) isBoundary[i] = 1;
      const n6 = [];
      for (const [dq, dr] of DIRS6) {
        const ni = keyToIdx.get((q + dq) + ',' + (r + dr));
        if (ni !== undefined) n6.push(ni);
      }
      adjRing[i] = n6;
      adjWaterCap[i] = n6;
      adjWaterSeal[i] = n6;
    }

    // 严格按 6 条直边顺时针走完 48 个外缘格（起点：左上角 q=-R, r=0，沿 6 条边每边 R=8 步）
    // 边 0（右上斜边 -> 上边 -> ...）：直接按 6 个顶点依次步进，保证每边精确 R=8 格！
    const corners = [
      [0, -R],   // 正上顶点
      [R, -R],   // 右上顶点
      [R, 0],    // 右下顶点
      [0, R],    // 正下顶点
      [-R, R],   // 左下顶点
      [-R, 0],   // 左上顶点
    ];
    // 顺时针行走方向（从 (-R,0) -> (0,-R) -> (R,-R) -> (R,0) -> (0,R) -> (-R,R) -> 回到 (-R,0)）
    const walkStart = [-R, 0];
    const walkDirs = [
      [1, -1], // 边 0：左上 -> 正上
      [1, 0],  // 边 1：正上 -> 右上
      [0, 1],  // 边 2：右上 -> 右下
      [-1, 1], // 边 3：右下 -> 正下
      [-1, 0], // 边 4：正下 -> 左下
      [0, -1], // 边 5：左下 -> 左上
    ];
    const perimeter = [];
    let cq = walkStart[0], cr = walkStart[1];
    for (let side = 0; side < 6; side++) {
      const [dq, dr] = walkDirs[side];
      for (let step = 0; step < R; step++) {
        perimeter.push(keyToIdx.get(cq + ',' + cr));
        cq += dq;
        cr += dr;
      }
    }

    const boundaryList = [];
    for (let i = 0; i < N; i++) if (isBoundary[i]) boundaryList.push(i);

    return {
      shape: 'hex',
      N,
      hexR: R,
      cellRadius: 0.96,
      minX: minX - 1.15, maxX: maxX + 1.15,
      minY: minY - 1.15, maxY: maxY + 1.15,
      coords,
      labels,
      isBoundary,
      boundaryList,
      perimeter,
      adjRing,
      adjWaterCap,
      adjWaterSeal,
      cellKind: 'hex',
    };
  }

  function getTopology(shape) {
    if (!SHAPES[shape]) shape = 'square';
    if (!topoCache[shape]) {
      if (shape === 'circle') topoCache[shape] = buildCircleTopo();
      else if (shape === 'hex') topoCache[shape] = buildHexTopo();
      else topoCache[shape] = buildSquareTopo();
    }
    return topoCache[shape];
  }

  function applyOpening(topo, cells, opening) {
    const P = topo.perimeter;
    const L = P.length;

    if (topo.shape === 'square') {
      const arc = L / 4;
      const off = opening === 'side' ? 0 : Math.floor(arc / 2);
      for (let i = 0; i < L; i++) {
        const a = Math.floor(((i + off) % L) / arc);
        cells[P[i]] = a % 2 === 0 ? WHITE : BLACK;
      }
      return;
    }

    if (topo.shape === 'circle') {
      const segs = opening === 'half' ? 2 : opening === 'hex' ? 6 : 4;
      const arc = L / segs;
      for (let i = 0; i < L; i++) {
        const a = Math.floor(i / arc);
        cells[P[i]] = a % 2 === 0 ? WHITE : BLACK;
      }
      return;
    }

    if (topo.shape === 'hex') {
      if (opening === 'split3') {
        // 连续三条黑边 + 连续三条白边（各 24 子）
        const half = L / 2;
        for (let i = 0; i < L; i++) {
          cells[P[i]] = i < half ? BLACK : WHITE;
        }
      } else if (opening === 'corner6') {
        // 六角错位交替（以 6 个顶点为中心各占 8 格）
        const arc = L / 6;
        const off = Math.floor(arc / 2);
        for (let i = 0; i < L; i++) {
          const a = Math.floor(((i + off) % L) / arc);
          cells[P[i]] = a % 2 === 0 ? BLACK : WHITE;
        }
      } else {
        // alt6：六条边黑白交替出现（每边 8 格）
        const arc = L / 6;
        for (let i = 0; i < L; i++) {
          const a = Math.floor(i / arc);
          cells[P[i]] = a % 2 === 0 ? BLACK : WHITE;
        }
      }
    }
  }

  // 从外缘洪泛计算被 wallMask 围住的区域
  function enclosedByMask(topo, wallMask, adjWater) {
    const N = topo.N;
    const vis = new Uint8Array(N);
    const q = new Int32Array(N);
    let head = 0, tail = 0;
    const bList = topo.boundaryList;
    for (let k = 0; k < bList.length; k++) {
      const idx = bList[k];
      if (!wallMask[idx] && !vis[idx]) {
        vis[idx] = 1;
        q[tail++] = idx;
      }
    }
    while (head < tail) {
      const cur = q[head++];
      const nbrs = adjWater[cur];
      for (let j = 0; j < nbrs.length; j++) {
        const ni = nbrs[j];
        if (!vis[ni] && !wallMask[ni]) {
          vis[ni] = 1;
          q[tail++] = ni;
        }
      }
    }
    const inside = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (!wallMask[i] && !vis[i]) inside[i] = 1;
    }
    return inside;
  }

  function computeInside(topo, cells, color, sealMode) {
    const N = topo.N;
    const wall = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (cells[i] === color) wall[i] = 1;
    return enclosedByMask(topo, wall, sealMode ? topo.adjWaterSeal : topo.adjWaterCap);
  }

  // Tarjan 双连通分量：仅计算包含新落子 start 的简单环（过滤仅共单点的挂件）
  function cycleEnclosure(topo, cells, color, start) {
    const N = topo.N;
    const adj = topo.adjRing;
    const disc = new Int32Array(N).fill(-1);
    const low = new Int32Array(N);
    const parent = new Int32Array(N).fill(-1);
    const stack = [];
    const comps = [];
    let timer = 0;

    function dfs(u) {
      disc[u] = low[u] = timer++;
      const nbrs = adj[u];
      for (let k = 0; k < nbrs.length; k++) {
        const v = nbrs[k];
        if (cells[v] !== color) continue;
        if (disc[v] === -1) {
          parent[v] = u;
          stack.push([u, v]);
          dfs(v);
          if (low[v] < low[u]) low[u] = low[v];
          if (low[v] >= disc[u]) {
            const verts = new Set();
            let edges = 0;
            while (stack.length) {
              const e = stack.pop();
              verts.add(e[0]);
              verts.add(e[1]);
              edges++;
              if (e[0] === u && e[1] === v) break;
            }
            if (verts.size >= 3 && edges >= verts.size && verts.has(start)) {
              comps.push(verts);
            }
          }
        } else if (v !== parent[u] && disc[v] < disc[u]) {
          stack.push([u, v]);
          if (disc[v] < low[u]) low[u] = disc[v];
        }
      }
    }

    dfs(start);
    const total = new Uint8Array(N);
    if (!comps.length) return total;
    for (let c = 0; c < comps.length; c++) {
      const wall = new Uint8Array(N);
      for (const v of comps[c]) wall[v] = 1;
      const enc = enclosedByMask(topo, wall, topo.adjWaterCap);
      for (let i = 0; i < N; i++) if (enc[i]) total[i] = 1;
    }
    return total;
  }

  function posKey(g) {
    let s = '';
    for (let i = 0; i < g.N; i++) s += g.cells[i];
    return g.shape + '|' + g.turn + '|' + g.stonesLeft + '|' + s;
  }

  function refreshInside(g) {
    g.insideCap = [null, computeInside(g.topo, g.cells, BLACK, false), computeInside(g.topo, g.cells, WHITE, false)];
    g.insideSeal = [null, computeInside(g.topo, g.cells, BLACK, true), computeInside(g.topo, g.cells, WHITE, true)];
    // 兼容字段名 inside8，方便 UI 提示
    g.inside8 = g.insideSeal;
  }

  function normalizeOpening(shape, opening) {
    const def = SHAPES[shape] || SHAPES.square;
    return def.openings.some(o => o.id === opening) ? opening : def.defaultOpening;
  }

  function createGame(shape, opening) {
    const s = SHAPES[shape] ? shape : 'square';
    const op = normalizeOpening(s, opening);
    const topo = getTopology(s);
    const cells = new Uint8Array(topo.N);
    applyOpening(topo, cells, op);
    const g = {
      shape: s,
      opening: op,
      layout: op,
      topo,
      n: topo.gridN || 18,
      N: topo.N,
      cells,
      turn: BLACK,
      stonesLeft: 1,
      moveCount: 0,
      placedCount: [0, 0, 0],
      capCount: [0, 0, 0],
      passStreak: 0,
      over: false,
      history: new Set(),
      insideCap: null,
      insideSeal: null,
      inside8: null,
    };
    refreshInside(g);
    g.history.add(posKey(g));
    return g;
  }

  function cloneGame(g) {
    const copy = {
      shape: g.shape,
      opening: g.opening,
      layout: g.layout,
      topo: g.topo,
      n: g.n,
      N: g.N,
      cells: new Uint8Array(g.cells),
      turn: g.turn,
      stonesLeft: g.stonesLeft,
      moveCount: g.moveCount,
      placedCount: g.placedCount.slice(),
      capCount: g.capCount.slice(),
      passStreak: g.passStreak,
      over: g.over,
      history: new Set(g.history),
      insideCap: [null, new Uint8Array(g.insideCap[1]), new Uint8Array(g.insideCap[2])],
      insideSeal: [null, new Uint8Array(g.insideSeal[1]), new Uint8Array(g.insideSeal[2])],
      inside8: null,
    };
    copy.inside8 = copy.insideSeal;
    return copy;
  }

  function scores(g) {
    let black = 0, white = 0, neutral = 0;
    const bIn = g.insideSeal[BLACK], wIn = g.insideSeal[WHITE];
    for (let i = 0; i < g.N; i++) {
      const c = g.cells[i];
      if (c === BLACK) black++;
      else if (c === WHITE) white++;
      else if (bIn[i]) black++;
      else if (wIn[i]) white++;
      else neutral++;
    }
    return { black, white, neutral };
  }

  // v9 终局判定：无主空点归零，且双方后续任意填子都再也无法形成提吃
  function canAutoSettle(g) {
    if (scores(g).neutral > 0) return false;
    for (const color of [BLACK, WHITE]) {
      const opp = OTHER[color];
      let hasOwnEmpty = false;
      const filled = new Uint8Array(g.cells);
      for (let i = 0; i < g.N; i++) {
        if (g.cells[i] === EMPTY && g.insideSeal[color][i]) {
          filled[i] = color;
          hasOwnEmpty = true;
        }
      }
      if (!hasOwnEmpty) continue;
      const enc = computeInside(g.topo, filled, color, false);
      for (let i = 0; i < g.N; i++) {
        if (enc[i] && filled[i] === opp) return false;
      }
    }
    return true;
  }

  function play(g, idx) {
    if (g.over) return { ok: false, reason: 'over' };
    if (!Number.isInteger(idx) || idx < 0 || idx >= g.N) return { ok: false, reason: 'range' };
    if (g.cells[idx] !== EMPTY) return { ok: false, reason: 'occupied' };
    const color = g.turn;
    const opp = OTHER[color];
    if (g.insideSeal[opp][idx]) return { ok: false, reason: 'forbidden' };

    const trial = new Uint8Array(g.cells);
    trial[idx] = color;
    const enc = cycleEnclosure(g.topo, trial, color, idx);
    const captured = [];
    for (let i = 0; i < g.N; i++) {
      if (enc[i] && trial[i] === opp) {
        trial[i] = EMPTY;
        captured.push(i);
      }
    }

    let nextTurn = color;
    let nextLeft = g.stonesLeft - 1;
    if (nextLeft <= 0) {
      nextTurn = opp;
      nextLeft = 2;
    }

    const trialObj = { shape: g.shape, N: g.N, cells: trial, turn: nextTurn, stonesLeft: nextLeft };
    const key = posKey(trialObj);
    if (g.history.has(key)) return { ok: false, reason: 'superko' };

    g.cells = trial;
    g.turn = nextTurn;
    g.stonesLeft = nextLeft;
    g.moveCount++;
    g.placedCount[color]++;
    g.capCount[color] += captured.length;
    g.passStreak = 0;
    g.history.add(key);
    refreshInside(g);
    if (canAutoSettle(g)) g.over = true;
    return { ok: true, captured };
  }

  function pass(g) {
    if (g.over) return { ok: false };
    g.turn = OTHER[g.turn];
    g.stonesLeft = 2;
    g.passStreak++;
    g.moveCount++;
    if (g.passStreak >= 2) g.over = true;
    return { ok: true };
  }

  function resolveWinner(g) {
    const s = scores(g);
    if (s.black !== s.white) return s.black > s.white ? 'black' : 'white';
    if (g.placedCount[BLACK] !== g.placedCount[WHITE]) {
      return g.placedCount[BLACK] < g.placedCount[WHITE] ? 'black' : 'white';
    }
    return 'draw';
  }

  const api = {
    RULES_VERSION,
    EMPTY, BLACK, WHITE, OTHER,
    SHAPES,
    getTopology,
    normalizeOpening,
    createGame,
    cloneGame,
    play,
    pass,
    scores,
    canAutoSettle,
    resolveWinner,
    posKey,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RingsMultiBoard = api;
}(typeof window !== 'undefined' ? window : globalThis));
