/* ============================================================
 * 围环 · 界面 v1.1
 * ============================================================ */
(function () {
  'use strict';

  var R = window.RingsRules, AI = window.RingsAI;
  var NN = window.RingsNN, MCTS = window.RingsMCTS;
  var Sound = window.RingsSound || null;
  var Clock = window.RingsClock || null;
  var Accounts = window.RingsAccounts || null;
  var EMPTY = 0, BLACK = 1, WHITE = 2;
  var mode = new URLSearchParams(location.search).get('mode');
  var rankedAI = mode === 'ranked-ai';
  var latestSelfplay = mode === 'latest-selfplay';
  var selfplay = mode === 'selfplay' || latestSelfplay;
  var watching = false, singleMove = false;
  var saveMode = selfplay ? 'selfplay' : (rankedAI ? 'ranked-ai' : 'human');
  var saveRecord = null;
  var lastSavedMatchId = null;
  var record = window.RingsRecord;
  var rankedClock = null, rankedClockTimer = null, rankedLastTick = 0, matchFinished = false;

  var cvs = document.getElementById('board');
  var ctx = cvs.getContext('2d');
  var wrap = document.getElementById('boardWrap');
  var $ = function (id) { return document.getElementById(id); };

  var S = {
    n: 18, layout: 'corner', g: null,
    human: selfplay ? EMPTY : BLACK,
    diff: 'nn',
    thinkMs: selfplay ? 750 : 3000,
    arenaBlackThinkMs: 750,
    arenaWhiteThinkMs: 750,
    leafBatch: 24,
    rankedSims: 800,
    showWinrate: readToggle('rings_show_ai_winrate'),
    showScoreForecast: readToggle('rings_show_ai_score'),
    lastScoreForecast: null,
    gen: 0,
    autoThink: true, commitAI: false,
    ponder: false, pondering: false, paused: false, searchId: 0,
    thinking: false, hover: -1, hoverRowMove: -1,
    anim: [], started: false, nnStats: null, lastWinrate: null, history: [],
    showCandidates: (function () {
      try { return localStorage.getItem('rings_show_candidates') !== '0'; } catch (_) { return true; }
    })(),
    aiAutoResign: (function () {
      try { return localStorage.getItem('rings_ai_resign') !== '0'; } catch (_) { return true; }
    })(),
    aiLowWrStreak: 0,
    showOwnership: false, ownershipMap: null, ownershipGen: 0, ownershipNote: ''
  };

  function readToggle(key) {
    try { return localStorage.getItem(key) !== '0'; } catch (_) { return true; }
  }

  var Tiers = window.RingsAITiers;
  function resolveTierUrl(name) {
    return Tiers ? Tiers.url(name) : 'js/rings-50k.onnx';
  }
  function initTierSelects() {
    if (!Tiers) return;
    var previousArenaModel = Tiers.uniqueModels().at(-1).id;
    Tiers.populateModelSelect($('humanModel'));
    Tiers.populateModelSelect($('startModel'));
    document.querySelector('label[for="humanModel"]').textContent = 'AI 权重';
    document.querySelector('label[for="startModel"]').textContent = 'AI 权重';
    if (rankedAI) {
      $('rankedSearchField').classList.remove('hidden');
      $('rankedSearch').replaceChildren(...Tiers.rankedBudgets.map(function (n) {
        return new Option(n.toLocaleString('zh-CN') + ' 次', String(n));
      }));
      $('rankedSearch').addEventListener('change', syncRankedStartUI);
    }
    var arenaLatest = Tiers.latestArenaModel.id;
    Tiers.populateModelSelect($('arenaBlack'), arenaLatest, true);
    Tiers.populateModelSelect($('arenaWhite'), latestSelfplay ? arenaLatest : previousArenaModel, true);
  }
  var networks = new Map();
  var searchJob = Promise.resolve();
  var aiWorker = null, aiTimer = null;

  var geom = { size: 600, pad: 24, boardSize: 552, cell: 30, dpr: 1 };
  var dirty = true;
  function requestDraw() { dirty = true; }

  /* ---------------- 尺寸 ---------------- */
  function resize() {
    var availW = wrap.clientWidth || 600;
    var availH = window.innerHeight - 96;
    var size = Math.min(availW, Math.max(320, availH), 820);
    var pad = Math.round(Math.max(18, Math.min(28, size * 0.036)));
    var boardSize = size - pad * 2;
    var dpr = window.devicePixelRatio || 1;
    geom.size = size;
    geom.pad = pad;
    geom.boardSize = boardSize;
    geom.cell = boardSize / S.n;
    geom.dpr = dpr;
    cvs.width = Math.round(size * dpr);
    cvs.height = Math.round(size * dpr);
    cvs.style.width = size + 'px';
    cvs.style.height = size + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    requestDraw();
  }
  function cx(i) { var c = i % S.n; return geom.pad + (c + 0.5) * geom.cell; }
  function cy(i) { var n = S.n, c = i % n; return geom.pad + ((i - c) / n + 0.5) * geom.cell; }

  /* ---------------- 绘制 ---------------- */
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawGrid() {
    var n = S.n, cell = geom.cell, pad = geom.pad, bs = geom.boardSize;

    // 微妙木纹纹理
    ctx.save();
    ctx.strokeStyle = 'rgba(118, 76, 36, 0.055)';
    ctx.lineWidth = 1;
    for (var y = 6; y < geom.size; y += 9) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(geom.size * 0.33, y + ((y % 18) - 9) * 0.18,
        geom.size * 0.66, y - ((y % 18) - 9) * 0.18, geom.size, y);
      ctx.stroke();
    }
    ctx.restore();

    // 外缘预置环柔和底色（区分外缘与内圈 16×16 主战场）
    ctx.save();
    ctx.fillStyle = 'rgba(92, 58, 26, 0.095)';
    ctx.fillRect(pad, pad, bs, cell);
    ctx.fillRect(pad, pad + bs - cell, bs, cell);
    ctx.fillRect(pad, pad + cell, cell, bs - cell * 2);
    ctx.fillRect(pad + bs - cell, pad + cell, cell, bs - cell * 2);
    ctx.restore();

    // 棋盘格线
    ctx.strokeStyle = 'rgba(72, 46, 22, 0.32)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var k = 0; k <= n; k++) {
      var px = Math.round(pad + k * cell) + 0.5;
      ctx.moveTo(px, pad); ctx.lineTo(px, pad + bs);
      ctx.moveTo(pad, px); ctx.lineTo(pad + bs, px);
    }
    ctx.stroke();

    // 外框与内圈 16×16 分界线
    ctx.strokeStyle = 'rgba(66, 41, 18, 0.58)';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(pad + 0.5, pad + 0.5, bs - 1, bs - 1);
    ctx.strokeStyle = 'rgba(66, 41, 18, 0.42)';
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad + cell + 0.5, pad + cell + 0.5, bs - cell * 2 - 1, bs - cell * 2 - 1);

    // 坐标标尺（A-R / 1-18）
    var fontSize = Math.max(9, Math.round(pad * 0.44));
    ctx.fillStyle = 'rgba(70, 46, 24, 0.68)';
    ctx.font = '600 ' + fontSize + 'px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (var i = 0; i < n; i++) {
      var letter = String.fromCharCode(65 + i);
      var pos = pad + (i + 0.5) * cell;
      ctx.fillText(letter, pos, pad * 0.5);
      ctx.fillText(letter, pos, geom.size - pad * 0.5);
      var num = String(i + 1);
      ctx.fillText(num, pad * 0.5, pos);
      ctx.fillText(num, geom.size - pad * 0.5, pos);
    }
  }

  function drawStone(i, color, alpha) {
    var rad = geom.cell * 0.43;
    var x = cx(i), y = cy(i);
    ctx.save();
    ctx.globalAlpha = alpha === undefined ? 1 : alpha;
    // 柔落地阴影
    ctx.beginPath();
    ctx.arc(x + rad * 0.08, y + rad * 0.13, rad * 1.01, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(30, 18, 7, 0.34)';
    ctx.fill();

    var g = ctx.createRadialGradient(x - rad * 0.32, y - rad * 0.35, rad * 0.08, x, y, rad * 1.04);
    if (color === BLACK) {
      g.addColorStop(0, '#545b69');
      g.addColorStop(0.45, '#22262e');
      g.addColorStop(1, '#090a0d');
    } else {
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.58, '#f5f1e7');
      g.addColorStop(1, '#cbc2b2');
    }
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = color === BLACK ? 'rgba(255,255,255,0.11)' : 'rgba(72,56,36,0.22)';
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.restore();
  }

  function drawStones() {
    var g = S.g, i;
    for (i = 0; i < g.N; i++) if (g.cells[i] !== EMPTY) drawStone(i, g.cells[i]);
    if (g.last >= 0 && g.cells[g.last] !== EMPTY) {
      var lx = cx(g.last), ly = cy(g.last);
      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, Math.max(3.2, geom.cell * 0.17), 0, Math.PI * 2);
      ctx.strokeStyle = g.cells[g.last] === BLACK ? '#ecc38a' : 'rgba(26, 28, 34, 0.72)';
      ctx.lineWidth = Math.max(1.8, geom.cell * 0.068);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawHover() {
    if (S.hover < 0 || !S.g || S.g.over || S.thinking || S.g.turn !== S.human) return;
    var i = S.hover;
    if (S.g.cells[i] !== EMPTY) return;
    if (S.g.inside8 && S.g.inside8[R.OTHER[S.human]][i]) {
      var x = cx(i), y = cy(i), d = geom.cell * 0.22;
      ctx.save();
      ctx.strokeStyle = 'rgba(210, 62, 74, 0.78)';
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x - d, y - d); ctx.lineTo(x + d, y + d);
      ctx.moveTo(x + d, y - d); ctx.lineTo(x - d, y + d);
      ctx.stroke();
      ctx.restore();
      return;
    }
    drawStone(i, S.human, 0.42);
  }

  function drawAnim() {
    var now = performance.now();
    var alive = [];
    for (var k = 0; k < S.anim.length; k++) {
      var a = S.anim[k];
      var t = (now - a.t0) / 380;
      if (t < 0) { alive.push(a); continue; }
      if (t >= 1) continue;
      alive.push(a);
      ctx.save();
      ctx.globalAlpha = 1 - t;
      ctx.beginPath();
      ctx.arc(cx(a.cell), cy(a.cell), Math.max(1, geom.cell * 0.42 * (1 - t)), 0, Math.PI * 2);
      ctx.fillStyle = a.color === BLACK ? 'rgba(255,120,120,0.9)' : 'rgba(255,200,120,0.95)';
      ctx.fill();
      ctx.restore();
    }
    S.anim = alive;
    if (alive.length) dirty = true;
  }

  function coordName(move) {
    if (move < 0) return '停手';
    return String.fromCharCode(65 + move % S.n) + (Math.floor(move / S.n) + 1);
  }

  function activeCandidates() {
    if (rankedAI) S.showCandidates = false;
    if (!S.showCandidates) return [];
    if (!((S.thinking || S.pondering) && S.nnStats)) return [];
    return S.nnStats.top.filter(function (c) { return c.visits > 0 && c.move >= 0; });
  }

  function hoveredCandidate() {
    var list = activeCandidates();
    if (!list.length) return null;
    var target = S.hoverRowMove >= 0 ? S.hoverRowMove : S.hover;
    if (target < 0) return null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].move === target) return list[i];
    }
    return null;
  }

  function drawPVSequence(cand) {
    var pv = cand && cand.pv ? cand.pv : [];
    if (!pv.length) return;
    var rad = geom.cell * 0.41;
    var drawn = {};
    for (var k = 0; k < pv.length; k++) {
      var step = pv[k];
      if (step.move < 0 || drawn[step.move]) continue;
      drawn[step.move] = true;
      var x = cx(step.move), y = cy(step.move);
      var isBlack = step.color === BLACK;
      ctx.save();
      ctx.globalAlpha = k === 0 ? 0.94 : Math.max(0.68, 0.88 - k * 0.03);
      var grad = ctx.createRadialGradient(x - rad * 0.3, y - rad * 0.3, rad * 0.08, x, y, rad);
      if (isBlack) {
        grad.addColorStop(0, '#5a6374');
        grad.addColorStop(0.55, '#20242c');
        grad.addColorStop(1, '#090b0f');
      } else {
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.6, '#f4efe4');
        grad.addColorStop(1, '#c9c0af');
      }
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = k === 0 ? '#f0c878' : (isBlack ? 'rgba(255,255,255,0.42)' : 'rgba(42,36,28,0.45)');
      ctx.lineWidth = k === 0 ? 2.4 : 1.3;
      ctx.stroke();
      ctx.fillStyle = isBlack ? '#f8f3e6' : '#181a20';
      ctx.font = '700 ' + Math.round(geom.cell * 0.36) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(k + 1), x, y + 0.5);
      ctx.restore();
    }
  }

  function updatePVPill(cand) {
    var pill = $('pvPill');
    if (!pill) return;
    if (!cand) {
      pill.classList.add('hidden');
      $('thinking').classList.toggle('hidden', !S.thinking);
      return;
    }
    var win = S.pondering ? cand.loss : cand.win;
    var pct = win == null ? '—' : (100 * win).toFixed(1) + '%';
    var steps = cand.pv ? cand.pv.length : 1;
    pill.textContent = '推演分支 ' + coordName(cand.move) + ' · 胜率 ' + pct + ' · 后续 ' + steps + ' 手';
    pill.classList.remove('hidden');
    $('thinking').classList.add('hidden');
  }

  function drawOwnershipUnderlay() {
    if (!S.showOwnership || !S.ownershipMap || !S.g) return;
    var map = S.ownershipMap, n = S.n, cell = geom.cell, pad = geom.pad, cells = S.g.cells;
    ctx.save();
    for (var i = 0; i < S.g.N; i++) {
      var v = map[i];
      var av = Math.abs(v);
      if (av < 0.06) continue;
      var strength = Math.pow(Math.min(1, av), 0.82);
      var c = i % n, r = (i - c) / n;
      var x0 = pad + c * cell, y0 = pad + r * cell;
      // 整格柔和底色：黑领地深墨色，白领地象牙白，把握越大颜色越深
      ctx.fillStyle = v > 0
        ? 'rgba(12, 16, 24, ' + (0.56 * strength).toFixed(3) + ')'
        : 'rgba(255, 252, 244, ' + (0.64 * strength).toFixed(3) + ')';
      ctx.fillRect(x0 + 1, y0 + 1, cell - 2, cell - 2);
      // 空点内部叠加高对比度归属块（越大越深代表越确定）
      if (cells[i] === EMPTY) {
        var box = cell * (0.28 + 0.30 * strength);
        var bx = x0 + (cell - box) * 0.5;
        var by = y0 + (cell - box) * 0.5;
        roundRect(bx, by, box, box, Math.max(2, box * 0.22));
        if (v > 0) {
          ctx.fillStyle = 'rgba(10, 13, 20, ' + (0.84 * strength).toFixed(3) + ')';
          ctx.fill();
          ctx.strokeStyle = 'rgba(255, 255, 255, ' + (0.18 * strength).toFixed(3) + ')';
          ctx.lineWidth = 0.8;
          ctx.stroke();
        } else {
          ctx.fillStyle = 'rgba(255, 255, 255, ' + (0.90 * strength).toFixed(3) + ')';
          ctx.fill();
          ctx.strokeStyle = 'rgba(54, 46, 36, ' + (0.30 * strength).toFixed(3) + ')';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  function drawOwnershipDeadOverlay() {
    if (!S.showOwnership || !S.ownershipMap || !S.g) return;
    var map = S.ownershipMap, cell = geom.cell, cells = S.g.cells;
    ctx.save();
    for (var i = 0; i < S.g.N; i++) {
      var st = cells[i];
      if (st === EMPTY) continue;
      var v = map[i];
      // 如果棋子被预测归属对方（即将被提或死子），在子面上叠加对方颜色小方块醒目标出
      var deadConf = st === WHITE ? v : -v;
      if (deadConf < 0.22) continue;
      var strength = Math.pow(Math.min(1, deadConf), 0.85);
      var box = cell * (0.24 + 0.16 * strength);
      var x = cx(i) - box * 0.5, y = cy(i) - box * 0.5;
      roundRect(x, y, box, box, Math.max(2, box * 0.2));
      if (st === WHITE) {
        ctx.fillStyle = 'rgba(12, 16, 24, ' + (0.85 * strength).toFixed(3) + ')';
        ctx.fill();
        ctx.strokeStyle = 'rgba(240, 200, 120, ' + (0.65 * strength).toFixed(3) + ')';
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(255, 252, 245, ' + (0.88 * strength).toFixed(3) + ')';
        ctx.fill();
        ctx.strokeStyle = 'rgba(240, 200, 120, ' + (0.65 * strength).toFixed(3) + ')';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function formatMargin(margin) {
    if (Math.abs(margin) < 0.05) return '约 0 目';
    return (margin > 0 ? '黑 +' : '白 +') + Math.abs(margin).toFixed(1) + ' 目';
  }

  function updateOwnershipLegend() {
    var leg = $('ownershipLegend');
    if (!leg) return;
    if (!S.showOwnership) {
      leg.classList.add('hidden');
      return;
    }
    leg.classList.remove('hidden');
    if (S.ownershipNote) {
      leg.textContent = S.ownershipNote;
      return;
    }
    if (!S.ownershipMap) {
      leg.textContent = '正在计算领地归属…';
      return;
    }
    if (S.hover >= 0 && S.hover < S.ownershipMap.length) {
      var v = S.ownershipMap[S.hover];
      var pct = Math.round(Math.abs(v) * 100);
      var label = Math.abs(v) < 0.08 ? '胶着 / 中立' :
        (v > 0 ? '黑归属 ' + pct + '%' : '白归属 ' + pct + '%');
      leg.innerHTML = '<span><i class="own-swatch b"></i>黑 <i class="own-swatch w"></i>白</span><span>' +
        coordName(S.hover) + ' · ' + label + '</span>';
      return;
    }
    leg.innerHTML = '<span><i class="own-swatch b"></i>黑领地　<i class="own-swatch w"></i>白领地</span><span>颜色越深把握越大</span>';
  }

  function applySearchOwnership(stats) {
    if (!S.showOwnership || !stats?.ownership) return false;
    var sign = stats.turn === BLACK ? 1 : -1;
    S.ownershipMap = stats.ownership.map(value => value * sign);
    S.ownershipNote = '';
    return true;
  }

  function refreshOwnership() {
    if (!S.showOwnership || !S.g || S.diff !== 'nn') {
      updateOwnershipLegend();
      return;
    }
    if (applySearchOwnership(S.nnStats)) {
      updateOwnershipLegend();
      requestDraw();
      return;
    }
    var gen = ++S.ownershipGen;
    S.ownershipMap = null;
    var pos = R.cloneGame(S.g);
    var name = selfplay ? $(pos.turn === WHITE ? 'arenaWhite' : 'arenaBlack').value : $('humanModel').value;
    S.ownershipNote = '';
    updateOwnershipLegend();
    ensureNN(name).then(function (model) {
      if (gen !== S.ownershipGen || !S.showOwnership || S.nnStats?.ownership) return;
      if (!model.hasOwnership) {
        S.ownershipMap = null;
        S.ownershipNote = '当前权重不含领地预测，请切换至含领地预测的神经网络权重';
        updateOwnershipLegend();
        requestDraw();
        return;
      }
      var planes = model.encode(pos);
      return model.evaluate(planes).then(function (res) {
        if (gen !== S.ownershipGen || !S.showOwnership || S.nnStats?.ownership) return;
        if (!res || !res.ownership) {
          S.ownershipMap = null;
          S.ownershipNote = '当前权重未输出领地归属';
          updateOwnershipLegend();
          requestDraw();
          return;
        }
        var sign = pos.turn === BLACK ? 1 : -1;
        var out = new Float32Array(res.ownership.length);
        for (var i = 0; i < out.length; i++) out[i] = res.ownership[i] * sign;
        S.ownershipMap = out;
        S.ownershipNote = '';
        updateOwnershipLegend();
        requestDraw();
      });
    }).catch(function () {
      if (gen !== S.ownershipGen) return;
      S.ownershipNote = '领地预测加载失败';
      updateOwnershipLegend();
    });
  }

  function draw() {
    if (!S.g) return;
    var size = geom.size;
    ctx.clearRect(0, 0, size, size);
    var bg = ctx.createLinearGradient(0, 0, size, size);
    bg.addColorStop(0, '#e6c592');
    bg.addColorStop(0.5, '#d8ae73');
    bg.addColorStop(1, '#c49457');
    roundRect(0, 0, size, size, 14);
    ctx.fillStyle = bg;
    ctx.fill();

    // 棋盘内高光边框
    ctx.save();
    roundRect(1, 1, size - 2, size - 2, 13);
    ctx.strokeStyle = 'rgba(255, 245, 224, 0.32)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    drawGrid();
    drawOwnershipUnderlay();
    drawStones();
    drawOwnershipDeadOverlay();
    drawAnim();

    var pvCand = hoveredCandidate();
    updatePVPill(pvCand);
    if (pvCand) {
      drawPVSequence(pvCand);
    } else {
      var list = activeCandidates();
      if (list.length) {
        list.forEach(function (candidate, rank) {
          var mx = cx(candidate.move), my = cy(candidate.move), r = geom.cell * 0.33;
          ctx.save();
          ctx.beginPath();
          ctx.arc(mx, my, r, 0, Math.PI * 2);
          ctx.fillStyle = rank === 0 ? 'rgba(24, 122, 82, 0.92)' : 'rgba(34, 52, 74, 0.84)';
          ctx.fill();
          ctx.strokeStyle = rank === 0 ? '#f0ca8b' : 'rgba(255,255,255,0.35)';
          ctx.lineWidth = rank === 0 ? 1.8 : 1;
          ctx.stroke();
          ctx.fillStyle = '#fff';
          ctx.font = '700 ' + Math.round(geom.cell * 0.33) + 'px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(rank + 1), mx, my + 0.5);
          ctx.restore();
        });
      }
      drawHover();
    }
  }

  /* ---------------- 面板 ---------------- */
  /* 累计落子（规则 8）：盘上子 + 被对方提掉的子。
     rules.js 的 resolveWinner 里也是这么算的。 */
  function placedCounts(g) {
    var b = 0, w = 0, i;
    for (i = 0; i < g.N; i++) {
      if (g.cells[i] === BLACK) b++; else if (g.cells[i] === WHITE) w++;
    }
    return { black: b + g.capCount[WHITE], white: w + g.capCount[BLACK] };
  }

  function updatePanel() {
    var g = S.g;
    if (!g) return;
    var s = R.scores(g);
    var t = R.territory(g);
    var b = 0, w = 0, i;
    for (i = 0; i < g.N; i++) { if (g.cells[i] === BLACK) b++; else if (g.cells[i] === WHITE) w++; }
    $('scoreBlack').textContent = s.black;
    $('scoreWhite').textContent = s.white;
    $('detailBlack').textContent = b + ' 子 + ' + t.black + ' 空';
    $('detailWhite').textContent = w + ' 子 + ' + t.white + ' 空';
    $('capBlack').textContent = g.capCount[BLACK];
    $('capWhite').textContent = g.capCount[WHITE];

    $('turnDot').className = 'dot ' + (g.turn === BLACK ? 'black' : 'white');
    if ($('scoreSideBlack')) $('scoreSideBlack').classList.toggle('active', !g.over && g.turn === BLACK);
    if ($('scoreSideWhite')) $('scoreSideWhite').classList.toggle('active', !g.over && g.turn === WHITE);
    if ($('stonePips')) {
      var pips = $('stonePips').querySelectorAll('.pip');
      for (var pi = 0; pi < pips.length; pi++) {
        pips[pi].classList.toggle('on', !g.over && pi < g.stonesLeft);
      }
    }
    var txt = $('turnText');
    if (g.over) {
      var win = R.resolveWinner(g);
      txt.textContent = '对局结束';
      if (s.black !== s.white) {
        $('stonesLeft').textContent = (win === 'black' ? '黑方胜 ' : '白方胜 ') +
          Math.abs(s.black - s.white) + ' 分';
      } else {
        var p = placedCounts(g);
        $('stonesLeft').textContent = win === 'draw'
          ? '平局 · 比分和累计落子都相同（黑 ' + p.black + ' / 白 ' + p.white + '）'
          : (win === 'black' ? '黑方胜' : '白方胜') +
            ' · 比分相同，累计落子黑 ' + p.black + ' / 白 ' + p.white;
      }
    } else {
      var who = selfplay ? '引擎' : (g.turn === S.human ? '你' : '陪练');
      txt.textContent = (g.turn === BLACK ? '黑方' : '白方') + ' · ' + who + '落子';
      var neutral = R.neutralCount(g);
      $('stonesLeft').textContent = '本回合还可下 ' + g.stonesLeft +
        ' 子 · 无主空点 ' + neutral + (selfplay ? ' · 已下 ' + g.moves + ' 手' : '');
    }
    $('thinkingTag').classList.toggle('hidden', !S.thinking && !S.pondering);
    $('thinking').classList.toggle('hidden', !S.thinking);
    if (S.thinking && S.diff === 'nn') {
      $('thinking').textContent = '神经网络思考中…';
      if (S.nnStats && S.nnStats.visits != null) {
        var sp = S.nnStats.speed ? ' · ' + S.nnStats.speed + '/s' : '';
        $('thinkingTag').textContent = '神经网络 · ' + S.nnStats.visits + ' 访问' + sp;
      } else {
        $('thinkingTag').textContent = '神经网络思考中';
      }
    } else {
      $('thinking').textContent = '陪练思考中…';
      $('thinkingTag').textContent = 'AI 思考中';
    }
    if (S.pondering) {
      var psp = S.nnStats && S.nnStats.speed ? ' · ' + S.nnStats.speed + '/s' : '';
      $('thinkingTag').textContent = '后台思考' +
        (S.nnStats ? ' · ' + S.nnStats.visits + ' 访问' + psp : '');
    }
    if (S.paused && (S.thinking || S.pondering)) {
      $('thinking').textContent = $('thinkingTag').textContent = '思考已暂停';
    }
    if ($('btnUndo')) {
      $('btnUndo').classList.toggle('hidden', rankedAI || selfplay);
      $('btnUndo').disabled = rankedAI || selfplay || !S.started || !hasHumanHistory();
    }
    $('btnPass').disabled = !S.started || g.over || S.thinking || g.turn !== S.human ||
      (rankedAI && !rankedClock);
    if ($('btnResign')) $('btnResign').disabled = selfplay || !S.started || g.over || (!rankedAI && !S.history.length);
    if ($('aiResignToggle')) $('aiResignToggle').checked = S.aiAutoResign;
    if ($('btnCandidates')) {
      $('btnCandidates').disabled = rankedAI || S.diff !== 'nn';
      $('btnCandidates').classList.toggle('hidden', rankedAI);
      $('btnCandidates').setAttribute('aria-pressed', String(!rankedAI && S.showCandidates));
      $('btnCandidates').textContent = S.showCandidates ? '隐藏 AI 选点' : '显示 AI 选点';
    }
    if ($('btnOwnership')) {
      $('btnOwnership').disabled = rankedAI || !S.started || S.diff !== 'nn';
      $('btnOwnership').classList.toggle('hidden', rankedAI);
      $('btnOwnership').setAttribute('aria-pressed', String(!rankedAI && S.showOwnership));
      $('btnOwnership').textContent = S.showOwnership ? '隐藏领地归属' : '显示领地归属';
    }
    if ($('humanModel')) $('humanModel').disabled = rankedAI && S.started && !g.over;
    updateOwnershipLegend();
    [['btnWinrate', S.showWinrate, '胜率'], ['btnScoreForecast', S.showScoreForecast, '目差']].forEach(function (item) {
      var button = $(item[0]);
      button.classList.toggle('hidden', rankedAI);
      button.disabled = S.diff !== 'nn';
      button.setAttribute('aria-pressed', String(item[1]));
      button.textContent = (item[1] ? '隐藏 AI ' : '显示 AI ') + item[2];
    });
    $('autoThink').disabled = rankedAI || S.diff !== 'nn';
    $('commitAI').disabled = rankedAI || selfplay || S.autoThink || !S.thinking || S.diff !== 'nn' ||
      !S.nnStats || S.commitAI;
    $('ponderAI').disabled = rankedAI || S.diff !== 'nn';
    $('ponderAI').setAttribute('aria-pressed', String(!rankedAI && S.ponder));
    $('ponderAI').textContent = S.ponder ? '关闭后台' : '后台思考';
    $('pauseAI').disabled = rankedAI || selfplay || S.diff !== 'nn' || (!S.thinking && !S.pondering);
    $('pauseAI').textContent = S.paused ? '继续' : '暂停';
    var top = (S.thinking || S.pondering) && S.nnStats ? S.nnStats.top.filter(function (x) {
      return x.visits > 0;
    }) : [];
    // 稳定胜率更新：等待本局搜索达到足够访问量后再刷新胜率条，避免单叶 raw WDL 瞬时抖动
    if (S.nnStats && S.nnStats.visits >= 12) {
      var moverIsBlack = S.nnStats.turn === BLACK;
      var wSrc = null, lSrc = null;
      if (top.length && top[0].visits >= 6 && top[0].win != null && top[0].loss != null) {
        wSrc = top[0].win; lSrc = top[0].loss;
      } else if (S.nnStats.rootWdlVisits >= 12 && S.nnStats.rootWin != null && S.nnStats.rootLoss != null) {
        wSrc = S.nnStats.rootWin; lSrc = S.nnStats.rootLoss;
      }
      var score = top.length && top[0].visits >= 6 ? top[0].score : S.nnStats.rootScore;
      if (Number.isFinite(score)) S.lastScoreForecast = moverIsBlack ? score : -score;
      if (wSrc != null && lSrc != null) {
        var drawProb = Math.max(0, 1 - wSrc - lSrc);
        S.lastWinrate = {black: moverIsBlack ? wSrc : lSrc, white: moverIsBlack ? lSrc : wSrc, draw: drawProb};
      }
    }
    if ($('winrateWrap')) {
      var showWr = !rankedAI && S.diff === 'nn' && S.lastWinrate != null && S.showWinrate;
      $('winrateWrap').classList.toggle('hidden', !showWr);
      if (showWr) {
        var bp = S.lastWinrate.black * 100;
        $('winrateBlackPct').textContent = bp.toFixed(1) + '%';
        $('winrateWhitePct').textContent = (S.lastWinrate.white * 100).toFixed(1) + '%';
        $('winrateBlackBar').style.width = (bp + S.lastWinrate.draw * 50).toFixed(1) + '%';
        $('winrateScore').textContent = '和棋 ' + (S.lastWinrate.draw * 100).toFixed(1) + '%';
      }
    }
    var showScore = !rankedAI && S.diff === 'nn' && S.showScoreForecast;
    var margin = S.lastScoreForecast;
    $('scoreForecast').classList.toggle('hidden', !showScore || margin == null);
    if (showScore && margin != null) {
      $('scoreForecast').textContent = 'AI 预测目差 · ' + formatMargin(margin);
    }
    $('candidateWinrate').classList.toggle('hidden', !S.showWinrate);
    $('candidateScore').classList.toggle('hidden', !showScore);
    var showCands = !rankedAI && top.length > 0 && S.showCandidates;
    $('liveCandidates').classList.toggle('hidden', !showCands);
    $('candidateHeading').textContent = S.pondering ? '预测你的落点（悬停看推演）' :
      latestSelfplay ? (g.turn === BLACK ? '黑方候选' : '白方候选') : 'AI 候选点（悬停看推演）';
    $('candidateRows').replaceChildren(...(showCands ? top : []).map(function (x, rank) {
      var row = document.createElement('tr');
      row.dataset.move = String(x.move);
      if (x.move === S.hoverRowMove || x.move === S.hover) row.classList.add('pv-active');
      row.addEventListener('mouseenter', function () {
        S.hoverRowMove = x.move;
        requestDraw();
      });
      row.addEventListener('mouseleave', function () {
        if (S.hoverRowMove === x.move) { S.hoverRowMove = -1; requestDraw(); }
      });
      var point = coordName(x.move);
      var win = S.pondering ? x.loss : x.win;
      var chance = win == null ? '—' : win > 0.999 && win < 1 ? '>99.9%' :
        win < 0.001 && win > 0 ? '<0.1%' : (100 * win).toFixed(1) + '%';
      [String(rank + 1) + '. ' + point, x.visits].forEach(function (value) { row.insertCell().textContent = value; });
      if (S.showWinrate) row.insertCell().textContent = chance;
      if (showScore) row.insertCell().textContent = Number.isFinite(x.score)
        ? formatMargin(S.nnStats.turn === BLACK ? x.score : -x.score) : '—';
      return row;
    }));
    if (selfplay) {
      $('watchToggle').textContent = watching ? '暂停' : (S.history.length ? '继续自对弈' : '开始自对弈');
      $('watchToggle').disabled = g.over;
      $('watchStep').disabled = watching || g.over;
      $('watchExport').disabled = !saveRecord?.moves.length;
    }
  }

  function setBanner(html) {
    var b = $('banner');
    if (!html) { b.classList.add('hidden'); b.innerHTML = ''; return; }
    b.innerHTML = html;
    b.classList.remove('hidden');
  }

  function setNNStatus(text, kind) {
    var el = $('nnStatus');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = kind === 'bad' ? '#ff7b8e' : (kind === 'good' ? '#6ee0a0' : '');
  }

  /* ---------------- 历史指纹（和规则实验器同格式） ---------------- */
  function fnv1a(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  function histBase() {
    return 'edge:' + (S.layout === 'side' ? 'side' : 'corner');
  }

  function histString() {
    var base = histBase();
    var hist = S.history.join(';');
    return ['size=' + S.n, 'base=' + base, 'hist=' + hist,
            'fp=' + fnv1a('v1|' + S.n + '|' + base + '|' + hist)].join('\n');
  }

  function updateHistPreview() {
    var el = $('histStatus');
    if (!el) return;
    if (!S.g || !S.history.length) { el.textContent = ''; return; }
    var base = histBase(), hist = S.history.join(';');
    el.textContent = base + ' · ' + S.g.moves + ' 子 · fp=' +
      fnv1a('v1|' + S.n + '|' + base + '|' + hist);
  }

  function showHist() {
    if (!S.g) return;
    $('histText').value = histString();
    $('histTip').textContent = '';
    $('histModal').classList.remove('hidden');
    setTimeout(function () { $('histText').focus(); $('histText').select(); }, 20);
  }

  function copyHist() {
    var ta = $('histText');
    if (!ta) return;
    ta.focus();
    ta.select();
    var tip = $('histTip');
    function done(msg) {
      if (!tip) return;
      tip.textContent = msg;
      setTimeout(function () { tip.textContent = ''; }, 1800);
    }
    var text = ta.value;
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done('已复制'); }, function () {
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        done(ok ? '已复制' : '请手动全选复制');
      });
    } else {
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      done(ok ? '已复制' : '请手动全选复制');
    }
  }

  function updateStartLoadUI(pct, text, state) {
    var box = $('startLoadBox');
    var tx = $('startLoadText');
    var pc = $('startLoadPct');
    var bar = $('startLoadBar');
    if (!box || !tx || !pc || !bar) return;
    tx.textContent = text;
    pc.textContent = state === 'ready' ? '就绪' : (state === 'error' ? '失败' : (pct + '%'));
    bar.style.width = Math.max(0, Math.min(100, pct)) + '%';
    if (state === 'ready') {
      box.style.borderColor = 'rgba(88,206,152,.45)';
      box.style.background = 'rgba(88,206,152,.09)';
      pc.style.color = '#6ee0a0';
      bar.style.background = '#58ce98';
    } else if (state === 'error') {
      box.style.borderColor = 'rgba(238,106,118,.5)';
      box.style.background = 'rgba(238,106,118,.10)';
      pc.style.color = '#ff7b8e';
      bar.style.background = '#ee6a76';
    } else {
      box.style.borderColor = 'rgba(46,220,255,.32)';
      box.style.background = 'rgba(46,220,255,.07)';
      pc.style.color = '#6ce2ff';
      bar.style.background = 'linear-gradient(90deg,#2edcff,#e5b168)';
    }
  }

  function updatePerfWarn(model, stats) {
    var box = $('nnPerfWarn');
    var txt = $('nnPerfWarnText');
    if (!box || !txt || S.perfWarnDismissed) return;
    if (!model) { box.classList.add('hidden'); return; }
    if (stats && stats.visits >= 48 && stats.speed >= 40) {
      box.classList.add('hidden');
      return;
    }
    if (model.backend === 'wasm') {
      txt.textContent = '当前浏览器未启用 WebGPU，正使用 CPU 推理（速度较慢）。建议换用桌面 Chrome/Edge 浏览器，或先选难度 1 游玩。';
      box.classList.remove('hidden');
      return;
    }
    if (model.isFallbackGpu) {
      txt.textContent = '检测到浏览器正使用软件模拟显卡（可能关闭了硬件加速）。前往浏览器「设置 → 系统 → 使用图形加速」开启并重启，AI 速度可提升 10 倍以上！';
      box.classList.remove('hidden');
      return;
    }
    if (model.backend === 'webgpu' && stats && stats.visits >= 96 && stats.speed > 0 && stats.speed <= 25) {
      txt.textContent = '检测到当前搜索较慢（' + stats.speed + '/s），可能未开启浏览器硬件加速。前往浏览器「设置 → 系统 → 使用图形加速」开启并重启，速度可提升 10 倍以上！';
      box.classList.remove('hidden');
    }
  }

  function ensureNN(name) {
    if (!name) name = selfplay ? $(S.g?.turn === WHITE ? 'arenaWhite' : 'arenaBlack').value : $('humanModel').value;
    if (Tiers) name = Tiers.resolveId(name, selfplay);
    var urlKey = resolveTierUrl(name);
    if (!networks.has(urlKey)) networks.set(urlKey, {});
    var NNSTATE = networks.get(urlKey);
    if (NNSTATE.model) {
      var m0 = NNSTATE.model;
      updateStartLoadUI(100, 'AI 神经网络已就绪（' + m0.backend + ' · 可立即开局）', 'ready');
      return Promise.resolve(m0);
    }
    if (NNSTATE.loading) return NNSTATE.loading;
    if (!NN || !MCTS) {
      setNNStatus('神经网络脚本未加载', 'bad');
      updateStartLoadUI(0, '神经网络脚本未加载', 'error');
      return Promise.reject(new Error('nn.js / mcts.js 未加载'));
    }
    setNNStatus('准备加载神经网络…');
    updateStartLoadUI(0, '正在下载 AI 权重和引擎…', 'loading');
    NNSTATE.loading = NN.createNet({
      modelUrl: urlKey,
      // 必须是绝对 URL：ORT 会用 dynamic import 加载 .mjs，
      // 传 'js/vendor/ort/' 这种裸前缀会报 Failed to resolve module specifier
      wasmPaths: new URL('js/vendor/ort/', window.location.href).href,
      threads: Math.max(1, Math.min(4, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4)),
      providers: ['webgpu', 'wasm'],
      logLevel: 'error',
      onProgress: function (p) {
        if (!p) return;
        var msg = p.stage === 'init'
          ? '初始化 AI 引擎（编译 GPU 着色器）…'
          : ('下载权重与引擎 ' + p.pct + '% (' + p.loadedMB + '/' + p.totalMB + ' MiB)…');
        setNNStatus(msg);
        updateStartLoadUI(
          p.stage === 'init' ? 98 : p.pct,
          p.stage === 'init'
            ? '模型下载完成，正在初始化 GPU 加速引擎…'
            : ('正在下载权重与引擎（' + p.loadedMB + '/' + p.totalMB + ' MiB）…'),
          'loading'
        );
        if (S.thinking && $('thinking')) {
          $('thinking').textContent = p.stage === 'init'
            ? '首次初始化 AI 引擎…'
            : ('正在下载权重与引擎 ' + p.pct + '%…');
        }
      }
    }).then(function (m) {
      NNSTATE.model = m;
      NNSTATE.loading = null;
      var gpuTag = m.backend === 'webgpu' && m.gpuName ? ('webgpu·' + m.gpuName.replace(/NVIDIA GeForce /i, '').replace(/ Laptop GPU/i, '').slice(0, 18)) : m.backend;
      setNNStatus('就绪 · ' + gpuTag + ' · ' + Math.round(m.loadMs) + 'ms', 'good');
      updateStartLoadUI(100, 'AI 神经网络已就绪（' + gpuTag + ' · ' + Math.round(m.loadMs) + 'ms），点击下方即可开局！', 'ready');
      updatePerfWarn(m, null);
      if (S.thinking && $('thinking')) $('thinking').textContent = '神经网络思考中…';
      return m;
    }).catch(function (err) {
      NNSTATE.loading = null;
      NNSTATE.error = err;
      setNNStatus('神经网络加载失败：' + (err && err.message || err), 'bad');
      updateStartLoadUI(0, '神经网络加载失败：' + (err && err.message || err), 'error');
      throw err;
    });
    return NNSTATE.loading;
  }

  function nnStep(pondering) {
    S.thinking = !pondering;
    S.pondering = Boolean(pondering);
    S.nnStats = null;
    S.commitAI = false;
    updatePanel(); requestDraw();
    var searchId = ++S.searchId;
    var position = R.cloneGame(S.g);
    var name = selfplay ? $(S.g.turn === BLACK ? 'arenaBlack' : 'arenaWhite').value : $('humanModel').value;
    if (Tiers) name = Tiers.resolveId(name, selfplay);
    var loading = ensureNN(name);
    var NNSTATE = networks.get(resolveTierUrl(name));
    // Wait for the prior search to yield before reusing its tree.
    searchJob = searchJob.then(function () { return loading; }).then(function (model) {
      if (searchId !== S.searchId) return null;
      if (!NNSTATE.search) {
        NNSTATE.search = new MCTS.Search({
          rules: R, encode: model.encode, evaluate: model.evaluate,
          evaluateBatch: model.evaluateBatch,
          valueTarget: model.valueTarget,
          scoreUtility: model.scoreUtility, dynamicScoreUtility: model.dynamicScoreUtility,
          trackWdl: model.hasWdl, cPuct: 1.5
        });
      }
      var effBatch = model.supportsBatch ? (model.backend === 'webgpu' ? S.leafBatch : Math.min(4, S.leafBatch)) : 1;
      // 休闲模式绝不限搜索数（完全按玩家思考限时/不限时自由搜）；天梯模式严格按难度固定搜索数！
      var effMaxSims = rankedAI
        ? S.rankedSims
        : (selfplay ? 20000 : Infinity);
      var effThinkMs = selfplay
        ? (position.turn === BLACK ? S.arenaBlackThinkMs : S.arenaWhiteThinkMs)
        : S.thinkMs;
      return NNSTATE.search.run(position, {
        budgetMs: rankedAI ? Infinity : effThinkMs,
        leafBatch: effBatch,
        maxSims: effMaxSims,
        getBudget: function () { return rankedAI ? Infinity : (!pondering && (selfplay || S.autoThink) ? effThinkMs : Infinity); },
        commit: function () { return !rankedAI && !pondering && S.commitAI; },
        paused: function () { return !rankedAI && !selfplay && S.paused; },
        reuse: !rankedAI,
        cancel: function () { return searchId !== S.searchId; },
        onProgress: function (st) {
          if (searchId === S.searchId) { S.nnStats = st; applySearchOwnership(st); updatePerfWarn(model, st); updatePanel(); requestDraw(); }
        }
      });
    }).then(function (st) {
      if (searchId !== S.searchId || !st || pondering) return;
      S.nnStats = st;
      updatePanel();
      S.thinking = false;
      if (!selfplay && S.aiAutoResign && S.history.length >= 60 && st.visits >= 80) {
        var topBest = st.top && st.top.length ? st.top[0] : null;
        var wProb = null, lProb = null;
        if (topBest && topBest.visits >= 12 && topBest.win != null && topBest.loss != null) {
          wProb = topBest.win; lProb = topBest.loss;
        } else if (st.rootWdlVisits >= 12 && st.rootWin != null && st.rootLoss != null) {
          wProb = st.rootWin; lProb = st.rootLoss;
        }
        if (wProb != null && lProb != null) {
          var aiWin = wProb + 0.5 * Math.max(0, 1 - wProb - lProb);
          if (aiWin < 0.03) {
            S.aiLowWrStreak++;
            if (S.aiLowWrStreak >= 3) {
              S.g.over = true;
              S.g.resigned = S.g.turn;
              S.g.endReason = 'ai-resign';
              persistMatch();
              finish();
              return;
            }
          } else {
            S.aiLowWrStreak = 0;
          }
        }
      } else if (!selfplay && st.visits >= 40) {
        S.aiLowWrStreak = 0;
      }
      // 安全受限的开局与均势微随机：彻底杜绝相同局面机械重复与天梯背谱刷分，同时不损失棋力
      var curPly = S.history ? S.history.length : 0;
      var moveOpts = curPly < 10
        ? { temperature: 0.55, maxWinDrop: 0.015, minVisitRatio: 0.18 }
        : { temperature: 0.25, maxWinDrop: 0.006, minVisitRatio: 0.50 };
      var mv = NNSTATE.search.bestMove(moveOpts);
      completeAI(mv);
    }).catch(function (err) {
      if (searchId !== S.searchId) return;
      if (pondering) {
        cancelPonder();
        updatePanel(); requestDraw();
        setNNStatus('后台思考失败：' + (err && err.message || err), 'bad');
        return;
      }
      if (rankedAI) {
        S.thinking = false;
        updatePanel(); requestDraw();
        setNNStatus('神经网络出错：' + (err && err.message || err), 'bad');
        return;
      }
      if (selfplay) {
        pauseSelfplay();
        setNNStatus('神经网络出错，已暂停：' + (err && err.message || err), 'bad');
        return;
      }
      if (name === 'latest' || !S.autoThink) {
        S.thinking = false;
        updatePanel(); requestDraw();
        setNNStatus('神经网络出错：' + (err && err.message || err), 'bad');
        return;
      }
      setNNStatus('神经网络出错，已退回普通 AI：' + (err && err.message || err), 'bad');
      basicStep('normal');
    });
  }

  /* ---------------- 控件同步 ---------------- */
  function syncControls() {
    setSeg('segDiff', S.diff); setSeg('startDiff', S.diff);
    setSeg('segSide', String(S.human)); setSeg('startSide', String(S.human));
    setSeg('startSize', String(S.n));
    setSeg('startLayout', S.layout);
    $('selSize').value = String(S.n);
    $('selLayout').value = S.layout;
    if ($('selThink')) $('selThink').value = String(S.thinkMs);
  }
  function setSeg(id, v) {
    var el = $(id);
    if (!el) return;
    Array.prototype.forEach.call(el.querySelectorAll('button'), function (x) {
      x.classList.toggle('on', x.getAttribute('data-v') === v);
    });
  }
  function bindSeg(id, cb) {
    var el = $(id);
    if (!el) return;
    el.addEventListener('click', function (ev) {
      var b = ev.target.closest('button');
      if (!b) return;
      setSeg(id, b.getAttribute('data-v'));
      cb(b.getAttribute('data-v'));
    });
  }

  /* ---------------- 流程 ---------------- */
  function applyMove(i) {
    var color = S.g.turn;
    var opp = 3 - color;
    var res = R.play(S.g, i);
    if (!res.ok) return false;
    S.nnStats = null;
    S.history.push((color === BLACK ? 'B' : 'W') + ':' +
      (i % S.n + 1) + ',' + (Math.floor(i / S.n) + 1));
    var now = performance.now();
    for (var k = 0; k < res.captured.length; k++) {
      S.anim.push({ cell: res.captured[k], color: opp, t0: now + k * 16 });
    }
    S.hover = -1;
    S.hoverRowMove = -1;
    if (Sound) {
      if (res.captured.length > 0) Sound.playCapture(res.captured.length);
      else Sound.playStone(color);
    }
    updateHistPreview();
    persistMatch();
    if (S.showOwnership) refreshOwnership();
    return true;
  }

  function applyPass() {
    S.history.push((S.g.turn === BLACK ? 'B' : 'W') + ':pass');
    R.pass(S.g);
    S.nnStats = null;
    S.hover = -1;
    S.hoverRowMove = -1;
    if (Sound) Sound.playPass();
    updateHistPreview();
    persistMatch();
    if (S.showOwnership) refreshOwnership();
  }

  function hasHumanHistory() {
    if (selfplay || !S.history.length) return false;
    var prefix = S.human === BLACK ? 'B:' : 'W:';
    for (var i = S.history.length - 1; i >= 0; i--) {
      if (S.history[i].indexOf(prefix) === 0) return true;
    }
    return false;
  }

  function undoMove() {
    if (rankedAI || selfplay || !S.started || !S.g || !hasHumanHistory()) return;
    var prefix = S.human === BLACK ? 'B:' : 'W:';
    var cut = -1;
    for (var i = S.history.length - 1; i >= 0; i--) {
      if (S.history[i].indexOf(prefix) === 0) { cut = i; break; }
    }
    if (cut < 0) return;
    stopPendingAI();
    S.thinking = false;
    S.nnStats = null;
    S.aiLowWrStreak = 0;
    S.hover = -1;
    S.hoverRowMove = -1;
    S.anim = [];
    var kept = S.history.slice(0, cut);
    var g = R.createGame(S.n, { layout: S.layout });
    for (var k = 0; k < kept.length; k++) {
      var action = kept[k].slice(2);
      if (action === 'pass') R.pass(g);
      else {
        var coords = action.split(',').map(Number);
        R.play(g, (coords[1] - 1) * S.n + coords[0] - 1);
      }
    }
    S.g = g;
    S.history = kept;
    matchFinished = false;
    setBanner('');
    $('moveStatus').textContent = '已悔棋（休闲模式不限次数）';
    updateHistPreview();
    persistMatch();
    updatePanel();
    requestDraw();
    if (S.showOwnership) refreshOwnership();
    step();
  }

  function persistMatch() {
    if (!saveMode) return;
    var moves = S.history.map(function (entry) {
      var action = entry.slice(2);
      if (action === 'pass') return null;
      var coords = action.split(',').map(Number);
      return (coords[1] - 1) * S.n + coords[0] - 1;
    });
    saveRecord = { rules: R.RULES_VERSION, size: S.n, layout: S.layout, moves: moves,
      human: S.human, difficulty: S.diff, thinkMs: S.thinkMs,
      model: $('humanModel').value, rankedSims: rankedAI ? S.rankedSims : null };
    record.save(saveMode, saveRecord).catch(function (error) {
      $('moveStatus').textContent = error.message;
    });
  }

  function resumeMatch() {
    if (!saveRecord) return;
    try {
      var states = record.readLocal(saveRecord);
      var result = states.at(-1);
      stopPendingAI();
      S.n = result.n;
      S.layout = result.layout;
      S.human = selfplay ? EMPTY : (saveRecord.human === WHITE ? WHITE : BLACK);
      S.diff = 'nn';
      if ([...$('humanModel').options].some(option => option.value === saveRecord.model)) {
        $('humanModel').value = $('startModel').value = saveRecord.model;
      }
      if (rankedAI) {
        S.rankedSims = Tiers.rankedBudgets.includes(saveRecord.rankedSims) ? saveRecord.rankedSims : 800;
        $('rankedSearch').value = String(S.rankedSims);
      }
      S.thinkMs = [300, 750, 1500, 3000, 8000, 15000].includes(saveRecord.thinkMs) ? saveRecord.thinkMs : S.thinkMs;
      S.g = result;
      matchFinished = Boolean(result.over);
      S.history = saveRecord.moves.map(function (point, index) {
        var color = states[index].turn === BLACK ? 'B:' : 'W:';
        return color + (point === null ? 'pass' : (point % S.n + 1) + ',' + (Math.floor(point / S.n) + 1));
      });
      S.started = true;
      watching = singleMove = S.thinking = false;
      S.hover = -1;
      S.anim = [];
      S.nnStats = null;
      hideStart();
      setBanner('');
      syncControls();
      if (rankedAI && !S.g.over) startRankedClock();
      updateHistPreview();
      updatePanel(); requestDraw();
      if (S.showOwnership) refreshOwnership();
      step();
    } catch (error) { $('moveStatus').textContent = error.message; hideStart(); }
  }

  function stopPendingAI() {
    S.gen++;
    S.searchId++;
    S.pondering = S.paused = false;
    clearTimeout(aiTimer);
    if (aiWorker) { aiWorker.terminate(); aiWorker = null; }
    networks.forEach(function (network) { network.search = null; });
  }

  function cancelPonder() {
    if (!S.pondering) return;
    S.searchId++;
    S.pondering = false;
    S.nnStats = null;
  }

  function completeAI(move) {
    S.thinking = false;
    if (move < 0 || !applyMove(move)) applyPass();
    if (selfplay && singleMove) watching = singleMove = false;
    updatePanel(); requestDraw();
    if (!S.g.over && S.g.turn !== S.human && (!selfplay || watching)) aiTimer = setTimeout(step, 200);
    else step();
  }

  function basicStep(difficulty) {
    S.thinking = true;
    updatePanel(); requestDraw();
    var gen = S.gen;

    function fallback() {
      if (aiWorker) { aiWorker.terminate(); aiWorker = null; }
      aiTimer = setTimeout(function () {
        if (gen !== S.gen) return;
        var move = -1;
        try { move = AI.choose(S.g, difficulty); } catch (e) {}
        completeAI(move);
      }, 30);
    }

    try {
      if (!aiWorker) aiWorker = new Worker('js/ai-worker.js');
      aiWorker.onmessage = function (event) {
        if (gen === S.gen) completeAI(event.data);
      };
      aiWorker.onerror = function (event) {
        event.preventDefault();
        if (gen === S.gen) fallback();
      };
      aiWorker.postMessage({ game: S.g, difficulty: difficulty });
    } catch (e) {
      fallback();
    }
  }

  function step() {
    cancelPonder();
    if (!S.started) return;
    if (S.g.over) { finish(); return; }
    if (rankedAI && !rankedClock) return;
    if (selfplay && !watching) return;
    if (R.legalMoves(S.g).length === 0) {
      if (!selfplay && S.diff === 'nn' && !S.autoThink && S.g.turn !== S.human) {
        nnStep(); return;
      }
      if (selfplay) { completeAI(-1); return; }
      applyPass();
      updatePanel(); requestDraw();
      return step();
    }
    if (S.g.turn === S.human) {
      if (!selfplay && S.diff === 'nn' && S.ponder) nnStep(true);
      else { updatePanel(); requestDraw(); }
      return;
    }
    if (S.diff === 'nn') { nnStep(); return; }
    basicStep(S.diff);
  }

  function endReasonText() {
    if (!S.g || !S.g.endReason) return '';
    if (S.g.endReason === 'settled') return '无主空点已归零，剩余填子无法形成提吃';
    if (S.g.endReason === 'twopass') return '双方连续停一手';
    if (S.g.endReason === 'timeout') return (S.g.timeoutSide === BLACK ? '黑方' : '白方') + '读秒超时 3 次判负';
    if (S.g.endReason === 'resign') return (S.g.resigned === BLACK ? '黑方' : '白方') + '主动认输';
    if (S.g.endReason === 'ai-resign') return 'AI 胜率连续 3 手低于 3%，已主动认输';
    return '';
  }

  function buildMatchPayload(finished) {
    var moves = S.history.map(function (entry) {
      var action = entry.slice(2);
      if (action === 'pass') return null;
      var coords = action.split(',').map(Number);
      return (coords[1] - 1) * S.n + coords[0] - 1;
    });
    var s = R.scores(S.g);
    var win = S.g.resigned ? (S.g.resigned === BLACK ? 'white' : 'black')
      : (S.g.over ? R.resolveWinner(S.g) : null);
    var modelLabel = selfplay
      ? ($('arenaBlack').selectedOptions[0]?.textContent || 'AI') + ' vs ' + ($('arenaWhite').selectedOptions[0]?.textContent || 'AI')
      : 'AI · ' + ($('humanModel').selectedOptions[0]?.textContent || '神经网络') +
        (rankedAI ? ' · 每手 ' + S.rankedSims + ' 搜索' : '');
    var curAcc = Accounts ? Accounts.getCurrent() : null;
    var playerDisplay = curAcc ? curAcc.name : '玩家';
    var playerId = curAcc ? curAcc.id : null;
    var playerElo = curAcc ? curAcc.elo : null;
    return {
      rules: R.RULES_VERSION,
      size: S.n,
      layout: S.layout,
      moves: moves,
      resigned: S.g.resigned || null,
      endReason: S.g.endReason || (S.g.over ? 'normal' : null),
      mode: selfplay ? 'selfplay' : (rankedAI ? 'ranked-ai' : 'human'),
      human: S.human,
      difficulty: S.diff,
      blackName: selfplay ? ($('arenaBlack').selectedOptions[0]?.textContent || '黑方 AI') : (S.human === BLACK ? playerDisplay : modelLabel),
      whiteName: selfplay ? ($('arenaWhite').selectedOptions[0]?.textContent || '白方 AI') : (S.human === WHITE ? playerDisplay : modelLabel),
      blackAccountId: (!selfplay && S.human === BLACK) ? playerId : null,
      whiteAccountId: (!selfplay && S.human === WHITE) ? playerId : null,
      blackElo: (!selfplay && S.human === BLACK) ? playerElo : null,
      whiteElo: (!selfplay && S.human === WHITE) ? playerElo : null,
      scoreBlack: s.black,
      scoreWhite: s.white,
      winner: win,
      finished: Boolean(finished || S.g.over)
    };
  }

  function saveCurrentMatch(silent) {
    if (!record || !record.saveMatch || !S.g || !S.history.length) {
      if (!silent) $('moveStatus').textContent = '还没有落子，暂无棋谱可保存。';
      return Promise.resolve(null);
    }
    return record.saveMatch(buildMatchPayload(S.g.over)).then(function (saved) {
      if (saved && saved.id) lastSavedMatchId = saved.id;
      if (window.parent && window.parent !== window) {
        try { window.parent.postMessage({ type: 'rings-matches-updated' }, '*'); } catch (e) {}
      }
      if (!silent) {
        var el = $('moveStatus');
        el.style.color = '#52c48c';
        el.textContent = '棋谱已保存到主界面棋谱库。';
        setTimeout(function () { if (el.textContent.indexOf('棋谱已保存') >= 0) { el.textContent = ''; el.style.color = ''; } }, 2600);
      }
      return saved;
    }).catch(function () { return null; });
  }

  function goHome() {
    stopPendingAI();
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'rings-open-view', view: 'home' }, '*');
    } else {
      location.href = 'desktop.html';
    }
  }

  function openReplay(matchId) {
    stopPendingAI();
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'rings-open-replay', matchId: matchId || lastSavedMatchId }, '*');
    } else {
      location.href = 'replay.html' + (matchId ? '?match=' + encodeURIComponent(matchId) : '');
    }
  }

  function quitApp() {
    stopPendingAI();
    try {
      if (window.pywebview && window.pywebview.api && window.pywebview.api.quit) {
        window.pywebview.api.quit();
        return;
      }
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'rings-quit' }, '*');
        return;
      }
    } catch (e) {}
    window.close();
  }

  function stopRankedClock() {
    if (rankedClockTimer) { clearInterval(rankedClockTimer); rankedClockTimer = null; }
  }
  function updateRankedClockUI() {
    var bar = $('rankedClockBar');
    if (!bar) return;
    if (!rankedAI || !rankedClock || !Clock) { bar.classList.add('hidden'); return; }
    bar.classList.remove('hidden');
    var f = Clock.formatSide(rankedClock, S.human);
    var curTier = Tiers.get($('humanModel').value);
    bar.textContent = '天梯限时（20分+30秒×3） · 我方：' + f.main + (f.sub ? ' ' + f.sub : '')
      + '   |   AI：' + curTier.modelLabel + '（每手 ' + S.rankedSims + ' 次搜索 · Elo 未标定）';
    bar.style.color = f.danger ? '#ff8e99' : '#f6ddb0';
  }
  async function startRankedClock() {
    stopRankedClock();
    if (!rankedAI || !Clock) return;
    var game = S.g;
    var generation = S.gen;
    try { await ensureNN(); } catch (_) { return; }
    if (S.gen !== generation || S.g !== game || !S.started || game.over) return;
    rankedClock = Clock.createState('20m30s');
    rankedLastTick = Date.now();
    updateRankedClockUI();
    updatePanel();
    step();
    rankedClockTimer = setInterval(function () {
      if (!S.started || !S.g || S.g.over) { stopRankedClock(); return; }
      var now = Date.now();
      var dt = now - rankedLastTick;
      rankedLastTick = now;
      if (S.g.turn !== S.human) return;
      var res = Clock.tick(rankedClock, S.human, dt);
      if (res.periodLost && !res.timeout) {
        $('moveStatus').textContent = '读秒超时 1 次，还剩 ' + res.periodsLeft + ' 次机会（超时 3 次判负）！';
      }
      if (res.timeout) {
        stopRankedClock();
        S.g.over = true;
        S.g.timeoutSide = S.human;
        S.g.endReason = 'timeout';
        finish();
      }
      updateRankedClockUI();
    }, 200);
  }

  function finish() {
    if (matchFinished) return;
    matchFinished = true;
    stopRankedClock();
    if (selfplay) watching = singleMove = false;
    var s = R.scores(S.g);
    var win = S.g.resigned ? (S.g.resigned === BLACK ? 'white' : 'black')
      : S.g.timeoutSide ? (S.g.timeoutSide === BLACK ? 'white' : 'black')
      : R.resolveWinner(S.g);
    var p = placedCounts(S.g);
    var humanWon = !selfplay && ((S.human === BLACK && win === 'black') || (S.human === WHITE && win === 'white'));
    if (Sound) {
      Sound.playGameOver(humanWon);
    }
    var eloHtml = '';
    if (rankedAI) {
      eloHtml = '<p>本局 AI 配置尚未标定 Elo，棋谱已记录。</p>';
    } else if (!selfplay && Accounts && Accounts.getCurrent()) {
      Accounts.recordCasualResult(win === 'draw' ? 'draw' : (humanWon ? 'win' : 'loss'));
    }
    var savePromise = saveCurrentMatch(true);
    var head, extra = '';
    if (S.g.timeoutSide) {
      head = (win === 'black' ? '黑方超时胜' : '白方超时胜') + '（超时 3 次判负）';
    } else if (S.g.resigned) {
      head = (win === 'black' ? '黑方中盘胜' : '白方中盘胜') +
        (S.g.endReason === 'ai-resign' ? '（AI 认输）' : '（对手认输）');
    } else if (s.black !== s.white) {
      head = (win === 'black' ? '黑方胜 ' : '白方胜 ') + Math.abs(s.black - s.white) + ' 分';
    } else {
      head = win === 'draw' ? '平局' : (win === 'black' ? '黑方胜' : '白方胜');
      extra = '<p class="reason">比分相同 · 按累计落子判：黑 ' + p.black + ' / 白 ' + p.white + '</p>';
    }
    var scoreLine = (S.g.resigned || S.g.timeoutSide) ? '' : ('<p>黑 ' + s.black + ' 分 · 白 ' + s.white + ' 分</p>');
    setBanner('<h3>' + head + '</h3>' + scoreLine + eloHtml +
      extra +
      '<p class="reason">' + endReasonText() + '（棋谱已自动保存）</p>' +
      '<div class="banner-btns">' +
      '<button class="primary" id="btnAgain">再来一局</button>' +
      '<button class="ghost" id="btnReplayEnd">复盘本局</button>' +
      '<button class="ghost" id="btnHomeEnd">主界面</button>' +
      '<button class="ghost" id="btnCloseEnd">关闭弹窗</button></div>');
    var a = $('btnAgain'), rBtn = $('btnReplayEnd'), hBtn = $('btnHomeEnd'), cBtn = $('btnCloseEnd');
    if (a) a.onclick = newGame;
    if (rBtn) rBtn.onclick = function () { savePromise.then(function (sv) { openReplay(sv && sv.id); }); };
    if (hBtn) hBtn.onclick = goHome;
    if (cBtn) cBtn.onclick = function () {
      stopPendingAI();
      stopRankedClock();
      S.thinking = false;
      S.pondering = false;
      S.started = false;
      S.nnStats = null;
      S.lastWinrate = null;
      S.lastScoreForecast = null;
      S.aiLowWrStreak = 0;
      S.ownershipMap = null;
      S.ownershipNote = '';
      S.history = [];
      S.anim = [];
      S.hover = -1;
      matchFinished = false;
      S.g = R.createGame(S.n, { layout: S.layout });
      setBanner('');
      $('moveStatus').textContent = '已重置为空棋盘，点击「新开一局」即可开始。';
      updateHistPreview();
      updatePanel();
      requestDraw();
    };
    updatePanel(); requestDraw();
  }

  function newGame() {
    if (Accounts && Accounts.getMatchLock()) {
      alert('你正在进行真人对局，为保证公平，AI 对弈功能已暂时锁定。请结束当前真人对局后再使用。');
      return;
    }
    if (rankedAI && Accounts && !Accounts.getCurrent()) {
      alert('请先在上方注册或登录账号，再开始天梯人机对局！');
      showStart();
      return;
    }
    stopPendingAI();
    stopRankedClock();
    matchFinished = false;
    watching = singleMove = false;
    S.nnStats = null;
    S.lastWinrate = null;
    S.lastScoreForecast = null;
    S.aiLowWrStreak = 0;
    S.ownershipMap = null;
    S.ownershipNote = '';
    if (rankedAI) { S.showCandidates = false; S.showOwnership = false; S.ponder = false; }
    S.history = [];
    S.anim = [];
    S.hover = -1;
    S.thinking = false;
    S.started = true;
    $('moveStatus').textContent = '';
    setBanner('');
    S.g = R.createGame(S.n, { layout: S.layout });
    syncControls();
    resize();
    if (rankedAI) startRankedClock();
    updatePanel();
    requestDraw();
    updateHistPreview();
    if (S.diff === 'nn') ensureNN().catch(function () {});
    if (S.showOwnership) refreshOwnership();
    step();
  }

  function showStart() {
    stopPendingAI();
    S.started = false;
    S.thinking = false;
    setBanner('');
    syncControls();
    $('startScreen').classList.remove('hidden');
  }
  function hideStart() {
    $('startScreen').classList.add('hidden');
  }

  function pauseSelfplay() {
    watching = singleMove = false;
    stopPendingAI();
    S.thinking = false;
    updatePanel();
    requestDraw();
  }

  function startSelfplay(oneMove) {
    if (watching || S.g.over) return;
    watching = true;
    singleMove = oneMove;
    step();
  }

  /* ---------------- 交互 ---------------- */
  function hitTest(ev) {
    var rect = cvs.getBoundingClientRect();
    var x = ev.clientX - rect.left - geom.pad;
    var y = ev.clientY - rect.top - geom.pad;
    var c = Math.floor(x / geom.cell), r = Math.floor(y / geom.cell);
    if (c < 0 || c >= S.n || r < 0 || r >= S.n) return -1;
    return r * S.n + c;
  }

  cvs.addEventListener('mousemove', function (ev) {
    var i = hitTest(ev);
    if (i !== S.hover) {
      S.hover = i;
      if (S.showOwnership) updateOwnershipLegend();
      requestDraw();
    }
  });
  cvs.addEventListener('mouseleave', function () {
    S.hover = -1;
    if (S.showOwnership) updateOwnershipLegend();
    requestDraw();
  });
  cvs.addEventListener('click', function (ev) {
    if (!S.started || !S.g || S.g.over || S.thinking) return;
    if (rankedAI && !rankedClock) return;
    if (S.g.turn !== S.human) return;
    var i = hitTest(ev);
    if (i < 0 || S.g.cells[i] !== EMPTY) return;
    if (applyMove(i)) {
      if (rankedAI && rankedClock && Clock) {
        Clock.onMoveDone(rankedClock, S.human);
        rankedLastTick = Date.now();
        updateRankedClockUI();
      }
      $('moveStatus').textContent = '';
      updatePanel(); requestDraw();
      step();
    } else {
      $('moveStatus').textContent = S.g.inside8[R.OTHER[S.human]][i] ?
        '这里是对方的密封领地，不能落子。' : '这一手会重复局面，不能落子（超级劫）。';
    }
  });

  /* 开始界面 */
  bindSeg('startDiff', function (v) {
    S.diff = v; syncControls();
    if (v === 'nn') ensureNN().catch(function () {});
  });
  bindSeg('startSide', function (v) { S.human = parseInt(v, 10); syncControls(); });
  bindSeg('startSize', function (v) { S.n = parseInt(v, 10); syncControls(); });
  bindSeg('startLayout', function (v) { S.layout = v; syncControls(); });
  function syncRankedStartUI() {
    if (!rankedAI) return;
    var box = $('startRankedAccount');
    var info = $('startRankedInfo');
    var qAuth = $('startQuickAuth');
    if ($('gameModeLabel')) $('gameModeLabel').textContent = '天梯 · 人机对弈';
    if ($('btnStart')) $('btnStart').textContent = '开始天梯对局';
    // 天梯人机隐藏自由思考设置与后台/暂停按钮
    var tr = document.querySelector('.think-row');
    if (tr) tr.classList.add('hidden');
    var aiCtrl = document.querySelector('.ai-tools');
    if (aiCtrl) aiCtrl.classList.add('hidden');
    var btnU = $('btnUndo');
    if (btnU) btnU.classList.add('hidden');
    if (box) {
      box.classList.remove('hidden');
      var acc = Accounts ? Accounts.getCurrent() : null;
      if (acc) {
        info.textContent = '天梯账号：' + acc.name + ' · 我方 20 分钟 + 30 秒 × 3';
        if (qAuth) qAuth.classList.add('hidden');
      } else {
        info.textContent = '请先注册或登录后开始对局。';
        if (qAuth) qAuth.classList.remove('hidden');
      }
    }
  }
  if ($('btnGoAuthRanked')) {
    $('btnGoAuthRanked').addEventListener('click', function () {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'rings-open-view', view: 'leaderboard' }, '*');
      } else {
        location.href = 'leaderboard.html';
      }
    });
  }
  if (rankedAI) {
    syncRankedStartUI();
    ensureNN().catch(function () {});
    window.addEventListener('storage', syncRankedStartUI);
    window.addEventListener('rings-account-changed', syncRankedStartUI);
  }
  $('btnStart').addEventListener('click', async function () {
    if (rankedAI && Accounts && !Accounts.getCurrent()) {
      alert('请先点击「前往注册 / 登录」用昵称和密码登录后，再开启天梯对局！');
      return;
    }
    if (rankedAI) {
      var button = this;
      var selected = $('startModel').value;
      var generation = S.gen;
      button.disabled = true;
      try { await ensureNN(selected); } catch (_) { return; }
      finally { button.disabled = false; }
      if (S.gen !== generation || $('startModel').value !== selected) return;
      S.rankedSims = Number($('rankedSearch').value);
    }
    hideStart(); newGame();
  });

  /* 侧栏 */
  bindSeg('segDiff', function (v) {
    var restart = S.thinking || S.pondering;
    if (restart) { stopPendingAI(); S.thinking = false; }
    S.diff = v; syncControls();
    if (v === 'nn') ensureNN().catch(function () {});
    if (restart || (S.started && !S.g.over && S.g.turn !== S.human)) step();
    else if (S.started) updatePanel();
  });
  $('autoThink').addEventListener('change', function () {
    S.autoThink = this.checked;
    if (S.started) updatePanel();
  });
  $('commitAI').addEventListener('click', function () {
    if (this.disabled) return;
    S.commitAI = true;
    updatePanel();
  });
  bindSeg('segSide', function (v) { S.human = parseInt(v, 10); syncControls(); newGame(); });
  $('selSize').addEventListener('change', function () { S.n = parseInt(this.value, 10); syncControls(); newGame(); });
  $('selLayout').addEventListener('change', function () { S.layout = this.value; syncControls(); newGame(); });
  if ($('selThink')) {
    $('selThink').addEventListener('change', function () {
      S.thinkMs = parseInt(this.value, 10) || 3000;
    });
  }
  if ($('btnDismissPerfWarn')) {
    $('btnDismissPerfWarn').addEventListener('click', function () {
      S.perfWarnDismissed = true;
      if ($('nnPerfWarn')) $('nnPerfWarn').classList.add('hidden');
    });
  }
  if ($('selBatch')) {
    $('selBatch').addEventListener('change', function () {
      S.leafBatch = Math.max(1, parseInt(this.value, 10) || 24);
    });
  }
  if ($('btnSound') && Sound) {
    var syncSoundBtn = function () {
      var on = Sound.isEnabled();
      $('btnSound').setAttribute('aria-pressed', String(on));
      $('btnSound').textContent = on ? '音效 开' : '音效 关';
    };
    syncSoundBtn();
    $('btnSound').addEventListener('click', function () {
      Sound.setEnabled(!Sound.isEnabled());
      syncSoundBtn();
      if (Sound.isEnabled()) Sound.playStone(BLACK);
    });
  }
  if ($('btnSaveMatch')) {
    $('btnSaveMatch').addEventListener('click', function () { saveCurrentMatch(false); });
  }
  if ($('btnHome')) $('btnHome').addEventListener('click', goHome);
  if ($('btnStartHome')) $('btnStartHome').addEventListener('click', goHome);
  if ($('btnQuit')) $('btnQuit').addEventListener('click', quitApp);
  if (!window.pywebview && $('btnQuit')) {
    $('btnQuit').classList.add('hidden');
  }
  if (window.parent && window.parent !== window) {
    if ($('btnHome')) $('btnHome').classList.add('hidden');
    if ($('btnQuit')) $('btnQuit').classList.add('hidden');
  }
  if ($('btnUndo')) {
    $('btnUndo').addEventListener('click', undoMove);
  }
  if ($('btnCandidates')) {
    $('btnCandidates').addEventListener('click', function () {
      if (S.diff !== 'nn') return;
      S.showCandidates = !S.showCandidates;
      try { localStorage.setItem('rings_show_candidates', S.showCandidates ? '1' : '0'); } catch (_) {}
      if (!S.showCandidates) S.hoverRowMove = -1;
      updatePanel();
      requestDraw();
    });
  }
  [['btnWinrate', 'showWinrate', 'rings_show_ai_winrate'],
    ['btnScoreForecast', 'showScoreForecast', 'rings_show_ai_score']].forEach(function (item) {
    $(item[0]).addEventListener('click', function () {
      S[item[1]] = !S[item[1]];
      try { localStorage.setItem(item[2], S[item[1]] ? '1' : '0'); } catch (_) {}
      updatePanel();
    });
  });
  if ($('btnOwnership')) {
    $('btnOwnership').addEventListener('click', function () {
      if (!S.started || S.diff !== 'nn') return;
      S.showOwnership = !S.showOwnership;
      if (!S.showOwnership) {
        S.ownershipGen++;
        S.ownershipNote = '';
      } else {
        refreshOwnership();
      }
      updatePanel();
      requestDraw();
    });
  }
  if ($('btnResign')) {
    $('btnResign').addEventListener('click', function () {
      if (selfplay || !S.started || !S.g || S.g.over || !S.history.length) return;
      if (!confirm('确定认输并结束本局？')) return;
      stopPendingAI();
      S.thinking = false;
      S.g.over = true;
      S.g.resigned = S.human;
      S.g.endReason = 'resign';
      persistMatch();
      finish();
    });
  }
  if ($('aiResignToggle')) {
    $('aiResignToggle').addEventListener('change', function () {
      S.aiAutoResign = this.checked;
      try { localStorage.setItem('rings_ai_resign', S.aiAutoResign ? '1' : '0'); } catch (_) {}
      if (!S.aiAutoResign) S.aiLowWrStreak = 0;
    });
  }
  $('btnPass').addEventListener('click', function () {
    if (!S.started || !S.g || S.g.over || S.thinking || S.g.turn !== S.human) return;
    $('moveStatus').textContent = '';
    applyPass();
    updatePanel(); requestDraw();
    step();
  });
  $('ponderAI').addEventListener('click', function () {
    S.ponder = !S.ponder;
    if (!S.ponder) cancelPonder();
    else if (S.started && !S.g.over && S.g.turn === S.human) step();
    updatePanel(); requestDraw();
  });
  $('pauseAI').addEventListener('click', function () {
    S.paused = !S.paused;
    updatePanel(); requestDraw();
  });
  $('btnNew').addEventListener('click', newGame);
  $('btnResume').addEventListener('click', resumeMatch);
  $('btnResumeStart').addEventListener('click', resumeMatch);
  $('humanModel').addEventListener('change', function () {
    if ($('startModel')) $('startModel').value = this.value;
    if (selfplay) return;
    if (rankedAI && S.started && S.g && !S.g.over && S.history.length > 0) {
      updateRankedClockUI();
      return;
    }
    stopPendingAI();
    S.thinking = false;
    if (!S.started || !S.g || S.g.over) {
      if (rankedAI) { syncRankedStartUI(); updateRankedClockUI(); }
      updatePanel();
      return;
    }
    S.nnStats = S.lastWinrate = S.lastScoreForecast = null;
    if (S.showOwnership) refreshOwnership();
    step();
  });
  if ($('startModel')) {
    $('startModel').addEventListener('change', function () {
      $('humanModel').value = this.value;
      if (rankedAI) {
        syncRankedStartUI();
        ensureNN(this.value).catch(function () {});
      }
    });
  }
  if ($('btnRulesTop')) {
    $('btnRulesTop').addEventListener('click', function () {
      var rc = $('rulesCard');
      if (!rc) return;
      rc.open = true;
      rc.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }
  if ($('btnCloseHistX')) {
    $('btnCloseHistX').addEventListener('click', function () { $('histModal').classList.add('hidden'); });
  }
  initTierSelects();
  if (selfplay) {
    $('gameModeLabel').textContent = latestSelfplay ? 'AI 擂台 · 自由权重与思考时间' : 'AI 擂台';
    var trSp = document.querySelector('.think-row');
    if (trSp) trSp.classList.add('hidden');
    if ($('arenaBlackThink')) {
      $('arenaBlackThink').value = String(S.arenaBlackThinkMs);
      $('arenaBlackThink').addEventListener('change', function () {
        S.arenaBlackThinkMs = parseInt(this.value, 10) || 750;
      });
    }
    if ($('arenaWhiteThink')) {
      $('arenaWhiteThink').value = String(S.arenaWhiteThinkMs);
      $('arenaWhiteThink').addEventListener('change', function () {
        S.arenaWhiteThinkMs = parseInt(this.value, 10) || 750;
      });
    }
    ['arenaBlack', 'arenaWhite'].forEach(function (id) {
      $(id).addEventListener('change', function () { pauseSelfplay(); newGame(); });
    });
    $('watchControls').classList.remove('hidden');
    document.querySelectorAll('.human-option').forEach(function (el) { el.classList.add('hidden'); });
    if (latestSelfplay) $('selLayout').closest('.field').classList.remove('hidden');
    $('selThink').querySelectorAll('option[disabled]').forEach(function (option) {
      option.disabled = option.hidden = false;
    });
    $('watchToggle').addEventListener('click', function () {
      if (watching) pauseSelfplay();
      else startSelfplay(false);
    });
    $('watchStep').addEventListener('click', function () { startSelfplay(true); });
    $('watchExport').addEventListener('click', function () { if (saveRecord) record.download(saveRecord); });
    document.addEventListener('rings-pause-selfplay', function () {
      if (watching) pauseSelfplay();
    });
  }
  $('btnHist').addEventListener('click', showHist);
  $('btnCopyHist').addEventListener('click', copyHist);
  $('btnCloseHist').addEventListener('click', function () { $('histModal').classList.add('hidden'); });
  $('histModal').addEventListener('click', function (ev) {
    if (ev.target === this) this.classList.add('hidden');
  });
  window.addEventListener('resize', function () { resize(); requestDraw(); });

  function loop() {
    if (dirty) { dirty = false; draw(); }
    requestAnimationFrame(loop);
  }

  /* 调试：#sim=N 自动对下 N 手（截图验收用） */
  function debugSim(n) {
    S.started = true;
    hideStart();
    for (var k = 0; k < n; k++) {
      if (!S.g || S.g.over) break;
      if (R.legalMoves(S.g).length === 0) { applyPass(); continue; }
      var idx = -1;
      try { idx = AI.choose(S.g, 'easy'); } catch (e) { idx = -1; }
      if (idx < 0 || !applyMove(idx)) applyPass();
    }
    S.thinking = false;
    updatePanel(); requestDraw();
  }

  /* 启动 */
  S.g = R.createGame(S.n, { layout: S.layout });
  syncControls();
  resize();
  updatePanel();
  loop();
  var m = /sim=(\d+)/.exec(location.hash || '');
  if (selfplay) {
    hideStart(); newGame();
  }
  else if (m) { debugSim(parseInt(m[1], 10)); }
  else {
    showStart();
    // 无论是休闲人机还是天梯人机，打开开始界面立即后台加载并驱动可视进度条
    ensureNN().catch(function () {});
  }
  if (saveMode) record.load(saveMode).then(function (saved) {
    if (!saved || saveRecord) return;
    saveRecord = saved;
    $(selfplay ? 'btnResume' : 'btnResumeStart').classList.remove('hidden');
  }).catch(function () {});
})();
