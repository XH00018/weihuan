(function () {
  'use strict';
  const R = window.RingsRules;
  const Record = window.RingsRecord;
  const NN = window.RingsNN || null;
  const MCTS = window.RingsMCTS || null;
  const Sound = window.RingsSound || null;
  const el = id => document.getElementById(id);

  const Tiers = window.RingsAITiers || null;
  if (Tiers) (Tiers.populateModelSelect || Tiers.populateSelect)(el('aiModel'), Tiers.highest().id);

  const board = el('board');
  board.style.setProperty('--size', 18);
  const cells = Array.from({ length: 324 }, (_, index) => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.setAttribute('aria-label', coordName(index));
    cell.onclick = () => playVariation(index);
    cell.onmouseenter = () => onBoardHover(index);
    cell.onmouseleave = () => onBoardHover(-1);
    board.append(cell);
    return cell;
  });

  function coordName(i) {
    if (i == null || i < 0) return '停手';
    const r = Math.floor(i / 18), c = i % 18;
    return String.fromCharCode(65 + c) + (r + 1);
  }
  function fmtVisits(v) {
    return v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(v);
  }

  // 主谱与变化分支（互不破坏）
  let mainData = { rules: R.RULES_VERSION, size: 18, layout: 'corner', moves: [] };
  let mainStates = [R.createGame(18, { layout: 'corner' })];
  let cursor = 0;

  let varBase = -1;
  let varMoves = [];
  let varStates = [];
  let varCursor = 0;

  let timer = null, loading = 0, challenge = false;

  // AI 复盘状态
  const modelCache = new Map();
  let analyzing = false;
  let analysisGen = 0;
  let aiStats = null;
  let showBoardCands = true;
  let showOwnership = false;
  let ownershipMap = null;
  let ownershipGen = 0;
  let hoverCandMove = -1;
  let hoverRowMove = -1;
  let scanning = false;
  let scanGen = 0;
  let scanData = []; // [{ blackWin, blackScore }] indexed by mainStates index
  let aiStepping = false;

  const inVar = () => varBase >= 0;
  const currentGame = () => (inVar() ? varStates[varCursor] : mainStates[cursor]);

  function setAiStatus(text, cls) {
    const node = el('aiStatus');
    node.textContent = text;
    node.className = 'nn-pill' + (cls ? ' ' + cls : '');
  }

  function stopPlay() {
    clearInterval(timer);
    timer = null;
    el('play').textContent = '自动播放';
  }

  function stopAnalysis() {
    analyzing = false;
    analysisGen++;
    el('btnAnalyze').setAttribute('aria-pressed', 'false');
    el('btnAnalyze').textContent = '开启 AI 分析';
    if (!scanning && !aiStepping) setAiStatus('待机');
  }

  function stopScan() {
    if (!scanning) return;
    scanning = false;
    scanGen++;
    el('btnFullScan').textContent = '整盘 AI 扫描';
    if (!analyzing && !aiStepping) setAiStatus('待机');
  }

  async function ensureModel() {
    if (window.RingsAccounts && window.RingsAccounts.getMatchLock()) {
      setAiStatus('实战锁定', 'bad');
      throw Error('你正在进行真人对局，AI 分析已暂时锁定。');
    }
    if (!NN || !MCTS) throw Error('神经网络引擎未加载');
    const key = Tiers ? Tiers.resolveId(el('aiModel').value) : el('aiModel').value;
    if (modelCache.has(key)) return modelCache.get(key);
    setAiStatus('加载模型…', 'busy');
    const url = Tiers ? Tiers.url(key) : 'js/rings-50k.onnx';
    const p = NN.createNet({
      modelUrl: url,
      wasmPaths: new URL('js/vendor/ort/', window.location.href).href,
      threads: Math.max(1, Math.min(4, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4)),
      providers: ['webgpu', 'wasm'],
      logLevel: 'error',
    });
    modelCache.set(key, p);
    try {
      const m = await p;
      const gpuTag = m.backend === 'webgpu' && m.gpuName
        ? ('webgpu·' + m.gpuName.replace(/NVIDIA GeForce /i, '').replace(/ Laptop GPU/i, '').slice(0, 16))
        : (m.backend || 'wasm');
      setAiStatus('就绪 · ' + gpuTag, 'ok');
      return m;
    } catch (err) {
      modelCache.delete(key);
      setAiStatus('加载失败', 'bad');
      throw err;
    }
  }

  function makeSearch(model) {
    return new MCTS.Search({
      rules: R,
      encode: model.encode,
      evaluate: model.evaluate,
      evaluateBatch: model.evaluateBatch,
      valueTarget: model.valueTarget,
      scoreUtility: model.scoreUtility,
      dynamicScoreUtility: model.dynamicScoreUtility,
      trackWdl: model.hasWdl,
      cPuct: 1.5,
    });
  }

  function currentCandidates() {
    if (!aiStats || !aiStats.top) return [];
    return aiStats.top.filter(c => c.visits > 0 && c.move >= 0);
  }

  function activeHoverCandidate() {
    const list = currentCandidates();
    if (!list.length) return null;
    const target = hoverRowMove >= 0 ? hoverRowMove : hoverCandMove;
    if (target < 0) return null;
    return list.find(c => c.move === target) || null;
  }

  function onBoardHover(idx) {
    if (hoverCandMove === idx) return;
    hoverCandMove = idx;
    renderBoardOverlays();
    updatePvHint();
  }

  function updatePvHint() {
    const cand = activeHoverCandidate();
    const box = el('pvHint');
    if (!cand) {
      box.textContent = analyzing ? '悬停候选点或下方列表可预览 AI 后续推演变化，点击行可直接落子' : '';
      return;
    }
    const win = cand.win != null ? (cand.win * 100).toFixed(1) + '%' : '—';
    const sc = cand.score != null ? ((cand.score >= 0 ? '+' : '') + cand.score.toFixed(1) + '分') : '';
    const seq = (cand.pv || []).map(p => coordName(p.move)).join(' → ');
    box.textContent = `变化 ${coordName(cand.move)}（胜率 ${win}${sc ? ' · ' + sc : ''}）：${seq || coordName(cand.move)}`;
  }

  function renderWinrateBar() {
    const wrap = el('wrWrap');
    let blackWin = null, blackScore = null;
    if (aiStats && aiStats.visits >= 8) {
      const isB = aiStats.turn === R.BLACK;
      const top0 = aiStats.top && aiStats.top[0];
      let w = null, l = null;
      if (top0 && top0.visits >= 6 && top0.win != null && top0.loss != null) {
        w = top0.win; l = top0.loss;
      } else if (aiStats.rootWdlVisits >= 8 && aiStats.rootWin != null && aiStats.rootLoss != null) {
        w = aiStats.rootWin; l = aiStats.rootLoss;
      }
      if (w != null && l != null) {
        const d = Math.max(0, 1 - w - l);
        blackWin = Math.max(0, Math.min(1, (isB ? w : l) + 0.5 * d));
      }
      const sc = (top0 && top0.visits >= 6 && top0.score != null) ? top0.score : aiStats.rootScore;
      if (sc != null) blackScore = isB ? sc : -sc;
    } else if (!inVar() && scanData[cursor]) {
      blackWin = scanData[cursor].blackWin;
      blackScore = scanData[cursor].blackScore;
    }

    if (blackWin == null) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    const bp = blackWin * 100;
    el('wrBlack').textContent = bp.toFixed(1) + '%';
    el('wrWhite').textContent = (100 - bp).toFixed(1) + '%';
    el('wrFill').style.width = Math.max(2, Math.min(98, bp)).toFixed(1) + '%';
    if (blackScore != null) {
      el('wrScore').textContent = Math.abs(blackScore) < 0.8 ? '均势'
        : (blackScore > 0 ? '黑 +' + blackScore.toFixed(1) + ' 分' : '白 +' + (-blackScore).toFixed(1) + ' 分');
    } else {
      const diff = bp - 50;
      el('wrScore').textContent = Math.abs(diff) < 3 ? '势均力敌' : (diff > 0 ? '黑方占优' : '白方占优');
    }
  }

  function renderCandidateTable() {
    const tbody = el('candRows');
    const empty = el('candEmpty');
    const list = currentCandidates();
    if (!list.length) {
      tbody.replaceChildren();
      empty.hidden = false;
      empty.textContent = analyzing ? '正在搜索当前局面…' : '点击「开启 AI 分析」实时推演当前局面（点击候选行可直接走上棋盘）';
      updatePvHint();
      return;
    }
    empty.hidden = true;
    const bestWin = list[0].win;
    tbody.replaceChildren(...list.map((c, rank) => {
      const tr = document.createElement('tr');
      if (c.move === hoverRowMove || c.move === hoverCandMove) tr.classList.add('pv-active');
      tr.onmouseenter = () => { hoverRowMove = c.move; renderBoardOverlays(); updatePvHint(); };
      tr.onmouseleave = () => { if (hoverRowMove === c.move) { hoverRowMove = -1; renderBoardOverlays(); updatePvHint(); } };
      tr.onclick = () => playVariation(c.move);
      const winPct = c.win != null ? (c.win * 100).toFixed(1) + '%' : '—';
      const lossDelta = (rank > 0 && bestWin != null && c.win != null) ? ((c.win - bestWin) * 100) : null;
      const scStr = c.score != null ? ((c.score >= 0 ? '+' : '') + c.score.toFixed(1)) : c.q.toFixed(2);
      const cellsText = [
        `${rank + 1}. ${coordName(c.move)}`,
        fmtVisits(c.visits),
        lossDelta != null && lossDelta < -0.5 ? `${winPct} (${lossDelta.toFixed(1)})` : winPct,
        scStr,
      ];
      cellsText.forEach(txt => {
        const td = tr.insertCell();
        td.textContent = txt;
      });
      return tr;
    }));
    updatePvHint();
  }

  function renderBoardOverlays() {
    const game = currentGame();
    const pvCand = activeHoverCandidate();
    const list = (showBoardCands && !pvCand) ? currentCandidates() : [];
    const candMap = new Map();
    list.forEach((c, rank) => candMap.set(c.move, { c, rank }));
    const pvMap = new Map();
    if (pvCand && pvCand.pv && pvCand.pv.length) {
      pvCand.pv.forEach((step, idx) => {
        if (!pvMap.has(step.move)) pvMap.set(step.move, { idx: idx + 1, turn: step.turn });
      });
    }
    // 分支手数编号映射
    const varNumMap = new Map();
    if (inVar()) {
      for (let i = 0; i < varCursor; i++) {
        const pt = varMoves[i];
        if (pt != null && pt >= 0 && game.cells[pt]) varNumMap.set(pt, i + 1);
      }
    }

    cells.forEach((cell, index) => {
      // 清掉旧覆盖层
      while (cell.firstChild) cell.removeChild(cell.firstChild);

      const stone = game.cells[index];

      // 1. 领地归属热力图
      if (showOwnership && ownershipMap) {
        const v = ownershipMap[index]; // [-1, 1], +1=黑, -1=白
        const mag = Math.abs(v);
        if (mag > 0.08) {
          if (!stone) {
            const ov = document.createElement('span');
            ov.className = 'own-ov';
            const alpha = Math.min(0.76, mag * 0.78).toFixed(2);
            ov.style.background = v > 0 ? `rgba(18, 22, 30, ${alpha})` : `rgba(248, 246, 240, ${alpha})`;
            cell.append(ov);
          } else if ((stone === R.BLACK && v < -0.35) || (stone === R.WHITE && v > 0.35)) {
            const dead = document.createElement('span');
            dead.className = 'own-dead';
            cell.append(dead);
          }
        }
      }

      // 2. 分支手数标记
      if (stone && varNumMap.has(index) && !pvMap.has(index)) {
        const vn = document.createElement('span');
        vn.className = 'var-num';
        vn.textContent = String(varNumMap.get(index));
        cell.append(vn);
      }

      // 3. 悬停 PV 推演序列
      if (pvMap.has(index)) {
        const p = pvMap.get(index);
        const ps = document.createElement('span');
        ps.className = 'pv-stone ' + (p.turn === R.BLACK ? 'pv-b' : 'pv-w');
        ps.textContent = String(p.idx);
        cell.append(ps);
        return;
      }

      // 4. AI 候选点圆圈
      if (!stone && candMap.has(index)) {
        const { c, rank } = candMap.get(index);
        const badge = document.createElement('span');
        badge.className = 'ai-cand ' + (rank === 0 ? 'rank-0' : (rank <= 2 ? 'rank-1' : 'rank-n'));
        if (c.move === hoverRowMove || c.move === hoverCandMove) badge.classList.add('pv-hi');
        const cw = document.createElement('span');
        cw.className = 'cw';
        cw.textContent = c.win != null ? Math.round(c.win * 100) + '%' : (rank + 1);
        const cv = document.createElement('span');
        cv.className = 'cv';
        cv.textContent = fmtVisits(c.visits);
        badge.append(cw, cv);
        cell.append(badge);
      }
    });
  }

  function renderChart() {
    const cv = el('winrateChart');
    const ctx = cv.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth || 640;
    const H = 112;
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const total = Math.max(1, mainStates.length - 1);
    const padL = 30, padR = 10, padT = 10, padB = 18;
    const pw = W - padL - padR, ph = H - padT - padB;
    const xOf = k => padL + (k / total) * pw;
    const yOf = w => padT + (1 - w) * ph;

    // 50% 中线与边框
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(padL, yOf(0.5)); ctx.lineTo(W - padR, yOf(0.5)); ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.fillStyle = '#98938a';
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText('100%', padL - 4, yOf(1));
    ctx.fillText('50%', padL - 4, yOf(0.5));
    ctx.fillText('0%', padL - 4, yOf(0));

    // 画曲线
    const valid = [];
    for (let k = 0; k < mainStates.length; k++) {
      if (scanData[k]) valid.push({ k, w: scanData[k].blackWin });
    }
    if (valid.length >= 2) {
      ctx.beginPath();
      valid.forEach((p, i) => {
        const px = xOf(p.k), py = yOf(p.w);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = '#dfa963';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.lineTo(xOf(valid[valid.length - 1].k), yOf(0));
      ctx.lineTo(xOf(valid[0].k), yOf(0));
      ctx.closePath();
      ctx.fillStyle = 'rgba(223, 169, 99, 0.14)';
      ctx.fill();

      // 标出恶手（行棋方单手胜率骤降 >= 12%）
      for (let k = 1; k < mainStates.length; k++) {
        if (!scanData[k] || !scanData[k - 1]) continue;
        const moverB = mainStates[k - 1].turn === R.BLACK;
        const delta = (scanData[k].blackWin - scanData[k - 1].blackWin) * (moverB ? 1 : -1);
        if (delta <= -0.12) {
          ctx.fillStyle = '#f26d7a';
          ctx.beginPath();
          ctx.arc(xOf(k), yOf(scanData[k].blackWin), 3.3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else {
      ctx.fillStyle = 'rgba(152,147,138,0.65)';
      ctx.textAlign = 'center';
      ctx.fillText(mainStates.length > 1 ? '点击右上「整盘 AI 扫描」即可画出全盘胜率走势与恶手标记' : '载入棋谱后可进行整盘 AI 扫描', W / 2, H / 2);
    }

    // 当前手数竖线
    const curX = xOf(inVar() ? varBase : cursor);
    ctx.strokeStyle = inVar() ? '#52c48c' : '#f6e7cc';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(curX, padT); ctx.lineTo(curX, H - padB); ctx.stroke();
    if (!inVar() && scanData[cursor]) {
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(curX, yOf(scanData[cursor].blackWin), 4, 0, Math.PI * 2); ctx.fill();
    }
  }

  function updateMoveEvalPill() {
    const pill = el('moveEvalPill');
    pill.className = 'move-eval-pill';
    if (inVar()) {
      pill.textContent = `变化分支第 +${varCursor} 手 · 点「回到主谱」恢复原谱`;
      return;
    }
    if (cursor > 0 && scanData[cursor] && scanData[cursor - 1]) {
      const moverB = mainStates[cursor - 1].turn === R.BLACK;
      const delta = (scanData[cursor].blackWin - scanData[cursor - 1].blackWin) * (moverB ? 100 : -100);
      const sideStr = moverB ? '黑' : '白';
      const mvStr = coordName(mainData.moves[cursor - 1]);
      if (delta <= -12) {
        pill.className = 'move-eval-pill blunder';
        pill.textContent = `第 ${cursor} 手 ${sideStr}${mvStr}：胜率 ${delta.toFixed(1)}%（恶手）`;
      } else if (delta <= -5) {
        pill.className = 'move-eval-pill blunder';
        pill.textContent = `第 ${cursor} 手 ${sideStr}${mvStr}：胜率 ${delta.toFixed(1)}%（缓手）`;
      } else {
        pill.className = 'move-eval-pill good';
        pill.textContent = `第 ${cursor} 手 ${sideStr}${mvStr}：胜率 ${(delta >= 0 ? '+' : '') + delta.toFixed(1)}%`;
      }
      return;
    }
    pill.textContent = '快捷键：← → 步进 · 空格 开关AI分析';
  }

  function display() {
    const game = currentGame();
    const score = R.scores(game);
    el('score').textContent = `黑 ${score.black} 分 · 白 ${score.white} 分`;

    const sideName = game.turn === R.BLACK ? '黑方' : '白方';
    el('turnInfo').textContent = game.over
      ? '本局面已终局'
      : `当前轮到 ${sideName} 落子（本回合剩 ${game.stonesLeft} 子）`;

    const badge = el('branchBadge');
    if (inVar()) {
      badge.className = 'branch-badge';
      badge.textContent = `变化分支 · 从第 ${varBase} 手分叉 (+${varCursor} 手)`;
    } else {
      badge.className = 'branch-badge main-mode';
      badge.textContent = '主谱复盘 · 点空位可随时摆变化';
    }

    const maxStep = inVar() ? varMoves.length : mainStates.length - 1;
    const curStep = inVar() ? varCursor : cursor;
    const completed = curStep === maxStep;
    const reason = !inVar() && completed && mainData?.resigned
      ? ' · ' + (mainData.resigned === R.BLACK ? '黑方' : '白方') + '认输'
      : game.over ? ' · ' + ({ black: '黑方胜', white: '白方胜', draw: '和棋' })[R.resolveWinner(game)] : '';

    el('review-step').textContent = inVar()
      ? `主谱第 ${varBase} 手 → 变化 +${varCursor} / +${varMoves.length} 手${reason}`
      : `第 ${cursor} / ${mainStates.length - 1} 手${reason}`;

    el('progress').max = mainStates.length - 1;
    el('progress').value = inVar() ? varBase : cursor;

    el('btnFirst').disabled = !inVar() && cursor === 0;
    el('btnBack10').disabled = !inVar() && cursor === 0;
    el('previous').disabled = !inVar() && cursor === 0;
    el('next').disabled = completed;
    el('btnFwd10').disabled = completed;
    el('btnLast').disabled = completed;
    el('play').disabled = inVar() || cursor === mainStates.length - 1;
    el('pass').disabled = game.over || !!timer;
    el('btnUndoVar').disabled = !inVar();
    el('btnBackMain').hidden = !inVar();
    el('btnAiPlay').disabled = game.over || aiStepping || scanning;
    el('btnFullScan').disabled = mainStates.length <= 1 || aiStepping;
    el('export').disabled = false;
    el('share').disabled = false;

    if (!inVar() && cursor === mainStates.length - 1) stopPlay();

    const lastPt = inVar()
      ? (varCursor > 0 ? varMoves[varCursor - 1] : (varBase > 0 ? mainData.moves[varBase - 1] : null))
      : (cursor > 0 ? mainData.moves[cursor - 1] : null);

    cells.forEach((cell, index) => {
      const stone = game.cells[index];
      const playable = !timer && !game.over && !stone;
      cell.className = (stone ? 'stone-' + stone : '')
        + (lastPt === index ? ' last' : '')
        + (playable ? ' playable' : '');
      cell.disabled = !playable;
    });

    renderBoardOverlays();
    renderWinrateBar();
    renderCandidateTable();
    renderChart();
    updateMoveEvalPill();
  }

  function onPositionChanged() {
    aiStats = null;
    hoverCandMove = -1;
    hoverRowMove = -1;
    ownershipMap = null;
    display();
    if (showOwnership) refreshOwnership();
    if (analyzing) startLiveAnalysis();
  }

  async function refreshOwnership() {
    const gen = ++ownershipGen;
    if (!showOwnership) return;
    const pos = R.cloneGame(currentGame());
    el('ownNote').textContent = '计算领地中…';
    try {
      const model = await ensureModel();
      if (gen !== ownershipGen || !showOwnership) return;
      if (!model.hasOwnership) {
        ownershipMap = null;
        el('ownNote').textContent = '当前权重不含领地头，请切换至含领地预测的神经网络权重';
        renderBoardOverlays();
        return;
      }
      const res = await model.evaluate(model.encode(pos));
      if (gen !== ownershipGen || !showOwnership) return;
      if (res && res.ownership) {
        const isB = pos.turn === R.BLACK;
        const map = new Float32Array(pos.N);
        for (let i = 0; i < pos.N; i++) map[i] = isB ? res.ownership[i] : -res.ownership[i];
        ownershipMap = map;
        el('ownNote').textContent = '颜色越深把握越大';
        renderBoardOverlays();
      }
    } catch (err) {
      if (gen === ownershipGen) el('ownNote').textContent = '领地计算失败：' + (err?.message || err);
    }
  }

  async function startLiveAnalysis() {
    const gen = ++analysisGen;
    const pos = R.cloneGame(currentGame());
    if (pos.over) {
      setAiStatus('已终局', 'ok');
      return;
    }
    try {
      const model = await ensureModel();
      if (gen !== analysisGen || !analyzing) return;
      const search = makeSearch(model);
      const effBatch = model.supportsBatch ? (model.backend === 'webgpu' ? 24 : 4) : 1;
      setAiStatus('分析中…', 'busy');
      await search.run(pos, {
        budgetMs: Infinity,
        maxSims: 60000,
        leafBatch: effBatch,
        reuse: false,
        cancel: () => gen !== analysisGen || !analyzing,
        onProgress: st => {
          if (gen !== analysisGen || !analyzing) return;
          aiStats = st;
          const sp = st.speed ? ` · ${st.speed}/s` : '';
          setAiStatus(`分析中 · ${fmtVisits(st.visits)} 访${sp}`, 'busy');
          renderWinrateBar();
          renderCandidateTable();
          renderBoardOverlays();
        },
      });
      if (gen === analysisGen && analyzing) {
        setAiStatus(`分析完成 · ${aiStats ? fmtVisits(aiStats.visits) : 0} 访`, 'ok');
      }
    } catch (err) {
      if (gen === analysisGen) {
        setAiStatus('分析出错', 'bad');
        el('status').textContent = 'AI 分析出错：' + (err?.message || err);
        stopAnalysis();
      }
    }
  }

  async function runFullScan() {
    if (scanning) { stopScan(); return; }
    if (mainStates.length <= 1) return;
    const wasAnalyzing = analyzing;
    if (wasAnalyzing) stopAnalysis();
    stopPlay();

    scanning = true;
    const gen = ++scanGen;
    el('btnFullScan').textContent = '停止扫描';
    scanData = new Array(mainStates.length).fill(null);
    renderChart();

    try {
      const model = await ensureModel();
      if (gen !== scanGen || !scanning) return;
      const batchSize = model.supportsBatch ? (model.backend === 'webgpu' ? 16 : 4) : 1;
      const total = mainStates.length;
      for (let s = 0; s < total; s += batchSize) {
        if (gen !== scanGen || !scanning) return;
        const end = Math.min(total, s + batchSize);
        const batchPlanes = [];
        for (let k = s; k < end; k++) batchPlanes.push(model.encode(mainStates[k]));
        const outs = model.evaluateBatch
          ? await model.evaluateBatch(batchPlanes)
          : await Promise.all(batchPlanes.map(p => model.evaluate(p)));
        if (gen !== scanGen || !scanning) return;
        for (let j = 0; j < outs.length; j++) {
          const k = s + j;
          const out = outs[j];
          const isB = mainStates[k].turn === R.BLACK;
          let bw = 0.5;
          if (out.wdl) {
            const pWin = out.wdl[2], pDraw = out.wdl[1], pLoss = out.wdl[0];
            bw = (isB ? pWin : pLoss) + 0.5 * pDraw;
          } else if (out.value != null) {
            bw = Math.max(0, Math.min(1, 0.5 + 0.5 * (isB ? out.value : -out.value)));
          }
          const bs = out.score != null ? (isB ? out.score : -out.score) : null;
          scanData[k] = { blackWin: Math.max(0, Math.min(1, bw)), blackScore: bs };
        }
        el('chartMeta').textContent = `扫描 ${end}/${total}`;
        setAiStatus(`整盘扫描 ${Math.round(100 * end / total)}%`, 'busy');
        renderChart();
        renderWinrateBar();
        updateMoveEvalPill();
      }
      if (gen === scanGen) {
        scanning = false;
        el('btnFullScan').textContent = '重新整盘扫描';
        el('chartMeta').textContent = `已完成 ${total} 手分析（红点=恶手）`;
        setAiStatus('扫描完成', 'ok');
        if (wasAnalyzing) toggleAnalyze(true);
      }
    } catch (err) {
      if (gen === scanGen) {
        scanning = false;
        el('btnFullScan').textContent = '整盘 AI 扫描';
        setAiStatus('扫描失败', 'bad');
        el('status').textContent = '整盘扫描失败：' + (err?.message || err);
      }
    }
  }

  async function aiPlayOneMove() {
    const pos = currentGame();
    if (pos.over || aiStepping) return;
    // 若当前分析已有足够访问量，直接采用最优手
    if (aiStats && aiStats.top && aiStats.top.length && aiStats.top[0].visits >= 16) {
      playVariation(aiStats.top[0].move);
      return;
    }
    aiStepping = true;
    const prevAnalyzing = analyzing;
    if (prevAnalyzing) stopAnalysis();
    el('btnAiPlay').disabled = true;
    setAiStatus('AI 思考中…', 'busy');
    try {
      const model = await ensureModel();
      const search = makeSearch(model);
      const effBatch = model.supportsBatch ? (model.backend === 'webgpu' ? 24 : 4) : 1;
      await search.run(R.cloneGame(pos), {
        budgetMs: 1200,
        maxSims: 800,
        leafBatch: effBatch,
        reuse: false,
      });
      const mv = search.bestMove({ temperature: 0.0 });
      aiStepping = false;
      if (mv >= 0) playVariation(mv);
      else playVariation(null);
      if (prevAnalyzing) toggleAnalyze(true);
    } catch (err) {
      aiStepping = false;
      setAiStatus('出错', 'bad');
      el('status').textContent = 'AI 走子失败：' + (err?.message || err);
      display();
    }
  }

  function playVariation(point) {
    if (timer) return;
    const cur = currentGame();
    if (cur.over) return;
    const next = R.cloneGame(cur);
    const opp = next.turn === R.BLACK ? R.WHITE : R.BLACK;
    const countOpp = g => g.cells.reduce((t, s) => t + (s === opp ? 1 : 0), 0);
    const beforeOpp = countOpp(next);

    if (point === null) {
      R.pass(next);
    } else {
      const res = R.play(next, point);
      if (!res.ok) {
        el('status').textContent = res.superko ? '触发超级劫，此手禁着。' : '此位置不可落子（对方密封区或已有子）。';
        return;
      }
    }

    const captured = beforeOpp - countOpp(next);
    if (challenge) {
      if (captured <= 0) {
        el('challenge-status').textContent = '这一步没有提子，再试试。';
        return;
      }
      el('challenge-status').textContent = `解出残局，提走 ${captured} 子！`;
      challenge = false;
    }

    if (Sound) {
      if (point === null) Sound.playPass();
      else Sound.playStone(captured);
    }

    if (!inVar()) {
      varBase = cursor;
      varMoves = [point];
      varStates = [mainStates[cursor], next];
      varCursor = 1;
    } else {
      varMoves = varMoves.slice(0, varCursor);
      varStates = varStates.slice(0, varCursor + 1);
      varMoves.push(point);
      varStates.push(next);
      varCursor++;
    }
    el('share-field').hidden = true;
    el('status').textContent = `已摆入变化第 +${varCursor} 手（${coordName(point)}${captured ? '，提 ' + captured + ' 子' : ''}），主谱已安全保留。`;
    onPositionChanged();
  }

  function exitVariation(jumpToBase = true) {
    if (!inVar()) return;
    const base = varBase;
    varBase = -1;
    varMoves = [];
    varStates = [];
    varCursor = 0;
    if (jumpToBase) cursor = base;
    el('status').textContent = `已回到主谱第 ${cursor} 手。`;
    onPositionChanged();
  }

  function stepMove(delta) {
    stopPlay();
    if (inVar()) {
      const nextIdx = varCursor + delta;
      if (nextIdx <= 0) {
        exitVariation(true);
        return;
      }
      varCursor = Math.min(varMoves.length, nextIdx);
      onPositionChanged();
      return;
    }
    const nextCursor = Math.max(0, Math.min(mainStates.length - 1, cursor + delta));
    if (nextCursor === cursor) return;
    cursor = nextCursor;
    onPositionChanged();
  }

  function currentExportRecord() {
    const baseMoves = inVar() ? mainData.moves.slice(0, varBase).concat(varMoves.slice(0, varCursor))
      : mainData.moves.slice(0, cursor || mainData.moves.length);
    return {
      rules: mainData.rules || R.RULES_VERSION,
      size: mainData.size || 18,
      layout: mainData.layout || 'corner',
      moves: inVar() ? baseMoves : mainData.moves,
      resigned: inVar() ? null : (mainData.resigned || null),
    };
  }

  function currentPositionRecord() {
    const moves = inVar()
      ? mainData.moves.slice(0, varBase).concat(varMoves.slice(0, varCursor))
      : mainData.moves.slice(0, cursor);
    return { rules: mainData.rules || R.RULES_VERSION, size: mainData.size || 18, layout: mainData.layout || 'corner', moves };
  }

  async function loadRecord(source, startAtEnd = false, puzzle = false) {
    const current = ++loading;
    stopPlay();
    stopScan();
    try {
      const next = await source();
      if (current !== loading) return;
      if (!next) throw Error('这个模式还没有保存的对局。');
      const states = Record.readLocal(next);
      mainData = next;
      mainStates = states;
      cursor = startAtEnd ? states.length - 1 : 0;
      varBase = -1; varMoves = []; varStates = []; varCursor = 0;
      scanData = [];
      el('chartMeta').textContent = '';
      el('btnFullScan').textContent = '整盘 AI 扫描';
      challenge = puzzle;
      el('challenge-status').textContent = puzzle ? '残局挑战：找一步可以提走对方棋子的着法（直接点棋盘）。' : '';
      el('share-field').hidden = true;
      el('status').textContent = `已载入 ${next.moves.length} 手。点击棋盘任意空位即可摆变化，点击「开启 AI 分析」实时看胜率。`;
      onPositionChanged();
    } catch (error) {
      if (current === loading) el('status').textContent = error.message;
    }
  }

  function toggleAnalyze(forceOn) {
    const next = typeof forceOn === 'boolean' ? forceOn : !analyzing;
    if (next) {
      stopPlay();
      if (scanning) stopScan();
      analyzing = true;
      el('btnAnalyze').setAttribute('aria-pressed', 'true');
      el('btnAnalyze').textContent = '停止 AI 分析';
      startLiveAnalysis();
    } else {
      stopAnalysis();
      renderCandidateTable();
      renderBoardOverlays();
    }
  }

  // 事件绑定
  el('btnAnalyze').onclick = () => toggleAnalyze();
  el('btnFullScan').onclick = () => runFullScan();
  el('btnAiPlay').onclick = () => aiPlayOneMove();
  el('btnUndoVar').onclick = () => stepMove(-1);
  el('btnBackMain').onclick = () => exitVariation(true);
  el('btnToggleCands').onclick = () => {
    showBoardCands = !showBoardCands;
    el('btnToggleCands').setAttribute('aria-pressed', String(showBoardCands));
    el('btnToggleCands').textContent = showBoardCands ? '隐藏棋盘选点' : '显示棋盘选点';
    renderBoardOverlays();
  };
  el('btnToggleOwn').onclick = () => {
    showOwnership = !showOwnership;
    el('btnToggleOwn').setAttribute('aria-pressed', String(showOwnership));
    el('btnToggleOwn').textContent = showOwnership ? '隐藏领地归属' : '显示领地归属';
    el('ownLegend').hidden = !showOwnership;
    if (showOwnership) refreshOwnership();
    else { ownershipMap = null; renderBoardOverlays(); }
  };
  el('aiModel').onchange = () => {
    aiStats = null;
    ownershipMap = null;
    if (showOwnership) refreshOwnership();
    if (analyzing) startLiveAnalysis();
  };

  el('btnFirst').onclick = () => { if (inVar()) exitVariation(false); stopPlay(); cursor = 0; onPositionChanged(); };
  el('btnBack10').onclick = () => stepMove(-10);
  el('previous').onclick = () => stepMove(-1);
  el('next').onclick = () => stepMove(1);
  el('btnFwd10').onclick = () => stepMove(10);
  el('btnLast').onclick = () => {
    stopPlay();
    if (inVar()) { varCursor = varMoves.length; onPositionChanged(); }
    else { cursor = mainStates.length - 1; onPositionChanged(); }
  };
  el('pass').onclick = () => playVariation(null);
  el('progress').oninput = e => {
    stopPlay();
    if (inVar()) { varBase = -1; varMoves = []; varStates = []; varCursor = 0; }
    cursor = Number(e.target.value);
    onPositionChanged();
  };
  el('play').onclick = () => {
    if (timer) { stopPlay(); return; }
    if (inVar()) exitVariation(true);
    if (analyzing) stopAnalysis();
    el('play').textContent = '暂停';
    timer = setInterval(() => {
      if (cursor >= mainStates.length - 1) { stopPlay(); return; }
      cursor++;
      onPositionChanged();
    }, 450);
  };

  // 点击胜率曲线直接跳转对应手数
  el('winrateChart').onclick = e => {
    if (mainStates.length <= 1) return;
    const rect = e.target.getBoundingClientRect();
    const padL = 30, padR = 10;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - padL) / Math.max(1, rect.width - padL - padR)));
    const target = Math.round(ratio * (mainStates.length - 1));
    stopPlay();
    if (inVar()) { varBase = -1; varMoves = []; varStates = []; varCursor = 0; }
    cursor = target;
    onPositionChanged();
  };

  // 键盘快捷键
  document.addEventListener('keydown', e => {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); stepMove(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); stepMove(1); }
    else if (e.key === ' ') { e.preventDefault(); toggleAnalyze(); }
    else if (e.key === 'Escape' && inVar()) { e.preventDefault(); exitVariation(true); }
  });

  // 棋谱库与残局
  document.querySelectorAll('[data-mode]').forEach(btn => {
    btn.onclick = () => loadRecord(() => Record.load(btn.dataset.mode));
  });
  el('btnNewBlank').onclick = () => loadRecord(async () => ({
    rules: R.RULES_VERSION, size: 18, layout: 'corner', moves: []
  }), false, false);
  el('source').onchange = e => {
    const file = e.target.files[0];
    if (file) loadRecord(async () => {
      if (file.size > 256 * 1024) throw Error('棋谱文件过大。');
      return JSON.parse(await file.text());
    });
  };
  el('export').onclick = () => Record.download(currentExportRecord());
  el('share').onclick = async () => {
    const { layout, moves } = currentPositionRecord();
    const prefix = moves.map(pt => pt === null ? '-' : pt.toString(36)).join('.');
    const shared = new URL(window.RINGS_SERVICE_URL ? '/desktop.html' : 'desktop.html',
      window.RINGS_SERVICE_URL || location.href);
    shared.searchParams.set('position', layout + ':' + prefix);
    const field = el('share-url');
    field.value = shared.href;
    el('share-field').hidden = false;
    field.select();
    try {
      await navigator.clipboard.writeText(field.value);
      el('status').textContent = '已复制局面链接。';
    } catch {
      el('status').textContent = '可以手动复制局面链接。';
    }
  };

  const params = new URLSearchParams(location.search);
  const sharedPosition = params.get('position');
  const matchId = params.get('match');
  if (matchId && Record.loadMatch) {
    loadRecord(() => Record.loadMatch(matchId), false);
  } else if (sharedPosition !== null) {
    loadRecord(async () => {
      if (!/^(corner|side):(?:[a-z0-9-]{1,2}(?:\.[a-z0-9-]{1,2})*)?$/.test(sharedPosition)
          || sharedPosition.length > 18020) throw Error('局面链接无效。');
      const [layout, prefix] = sharedPosition.split(':');
      const moves = prefix ? prefix.split('.').map(pt => pt === '-' ? null : parseInt(pt, 36)) : [];
      if (prefix.split('.').some(pt => pt.includes('-') && pt !== '-')) throw Error('局面链接无效。');
      return { rules: R.RULES_VERSION, size: 18, layout, moves };
    }, true);
  }

  if (el('saved-library') && Record.listMatches) {
    Record.listMatches().then(list => {
      const box = el('saved-library');
      if (!list.length) {
        box.innerHTML = '<small style="color:var(--muted)">暂无已保存棋谱</small>';
        return;
      }
      box.replaceChildren(...list.slice(0, 20).map(item => {
        const btn = document.createElement('button');
        btn.className = 'saved-item';
        const b = document.createElement('b');
        b.textContent = (item.blackName || '黑方') + ' vs ' + (item.whiteName || '白方');
        const sm = document.createElement('small');
        const lay = item.layout === 'side' ? '边式' : '角式';
        const sc = item.scoreBlack != null ? ` · 黑${item.scoreBlack}:白${item.scoreWhite}` : '';
        sm.textContent = `${lay} · ${(item.moves || []).length} 手${sc}`;
        btn.append(b, sm);
        btn.onclick = () => loadRecord(() => Record.loadMatch(item.id), false);
        return btn;
      }));
    }).catch(() => {});
  }

  fetch('challenges.json').then(r => r.json()).then(challenges => {
    for (const item of challenges) {
      const button = document.createElement('button');
      button.textContent = item.title;
      button.onclick = () => loadRecord(() => item.record, true, true);
      el('challenges').append(button);
    }
  }).catch(() => {});

  document.addEventListener('rings-panel-hidden', () => { stopPlay(); stopAnalysis(); stopScan(); });
  window.addEventListener('resize', renderChart);
  display();
}());
