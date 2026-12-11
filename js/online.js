(function () {
  'use strict';

  const MB = window.RingsMultiBoard;
  const R = window.RingsRules;
  const Clock = window.RingsClock;
  const Accounts = window.RingsAccounts;
  const Tiers = window.RingsAITiers;
  const NN = window.RingsNN || null;
  const MCTS = window.RingsMCTS || null;
  const relay = window.RingsRelay;

  const byId = id => document.getElementById(id);
  const code = byId('room-code');
  const canvas = byId('board-canvas');
  const ctx = canvas.getContext('2d');
  const openingSelect = byId('opening-select');
  const localClockSelect = byId('local-clock-select');
  const shapeButtons = Array.from(document.querySelectorAll('#local-setup-panel .shape-pill'));

  const protocol = 'rings-room-v4-rules-' + MB.RULES_VERSION;
  const params = new URLSearchParams(location.search);
  const local = params.get('local') === '1';

  // ==================== 身份与房间多人状态 ====================
  let myPeerId = 'local_' + Math.random().toString(36).slice(2, 8);
  let myName = '棋手';
  let myElo = 1200;
  let myAccountId = '';

  function refreshIdentity() {
    const acc = Accounts ? Accounts.getCurrent() : null;
    if (acc) {
      myName = acc.name;
      myElo = acc.elo;
      myAccountId = acc.id;
      byId('myAccountTag').textContent = `当前账号：${acc.name} (${acc.elo} Elo)`;
    } else {
      let guestName = '';
      try { guestName = localStorage.getItem('rings.guest_name') || ''; } catch (_) {}
      if (!guestName) {
        guestName = '访客' + Math.floor(1000 + Math.random() * 9000);
        try { localStorage.setItem('rings.guest_name', guestName); } catch (_) {}
      }
      myName = guestName;
      myElo = 1200;
      myAccountId = '';
      byId('myAccountTag').textContent = `访客：${myName}（可在排行榜页注册正式账号）`;
    }
  }
  refreshIdentity();

  // 房间共享配置与状态
  let roomConfig = {
    shape: 'square',
    opening: 'corner',
    clockId: '10m30s',
    seats: { 1: null, 2: null }, // { peerId, name, elo, accountId }
    configStamp: 0,              // 最近一次修改规则/座位的时间戳（用于 3 秒稳定开局）
    hostId: null,
  };

  const members = new Map(); // peerId -> { peerId, name, elo, accountId, lastSeen }
  let connection = null, roomCodeStr = '', active = false, isHost = false, attempt = 0;
  let presenceTimer = null, clockTimer = null, countdownTimer = null, lockTimer = null;
  let lastTickAt = 0;

  // 对局状态
  let phase = local ? 'playing' : 'idle'; // 'idle' | 'lobby' | 'playing' | 'finished'
  let game = MB.createGame(roomConfig.shape, roomConfig.opening);
  let clockState = Clock.createState(roomConfig.clockId);
  let round = 0, sequence = 0;
  let record = [{ state: game, point: null }];
  let review = 0;
  let undoRequest = null; // { direction: 'incoming'|'outgoing', sequence, fromSide }
  let drawRequest = null; // { direction: 'incoming'|'outgoing', fromSide }
  let undoOffersLeft = { 1: 3, 2: 3 };
  let drawOffersLeft = { 1: 3, 2: 3 };
  let endMeta = null; // { reason: 'normal'|'resign'|'timeout'|'draw-agreed', winner: 'black'|'white'|'draw', loserSide? }
  let hoverIdx = -1;
  let boardMetric = null;

  // 观战者专属推演与 AI 分析状态
  let specSandbox = false;
  let specStates = [];
  let specModel = null;
  let specAiBusy = false;

  const colorName = side => side === MB.BLACK ? '黑方' : '白方';
  function mySeat() {
    if (local) return game.turn;
    if (roomConfig.seats[1] && roomConfig.seats[1].peerId === myPeerId) return MB.BLACK;
    if (roomConfig.seats[2] && roomConfig.seats[2].peerId === myPeerId) return MB.WHITE;
    return 0; // 0 = 观战者
  }
  const isSeated = () => local || mySeat() === MB.BLACK || mySeat() === MB.WHITE;
  const isSpectator = () => !local && active && mySeat() === 0;
  const live = () => review === record.length - 1;
  const isPlayingLive = () => phase === 'playing' && !game.over;
  const hasSideMove = side => side > 0 && record.some((item, idx) => idx > 0 && item.side === side);
  const canPlay = () => isPlayingLive() && !undoRequest && !drawRequest && live() && !specSandbox && (local || mySeat() === game.turn);
  const undoRequesterSide = () => {
    if (local) return record.length > 1 ? record.at(-1).side : 0;
    return mySeat();
  };
  const canUndo = () => {
    if (!isPlayingLive() || undoRequest || drawRequest || !live() || record.length <= 1) return false;
    const side = undoRequesterSide();
    if (!side || (undoOffersLeft[side] || 0) <= 0) return false;
    return local ? true : hasSideMove(side);
  };
  const status = msg => { byId('message').textContent = msg; };

  function shapeDef(s) { return MB.SHAPES[s] || MB.SHAPES.square; }
  function openingDef(s, op) {
    const d = shapeDef(s);
    return d.openings.find(o => o.id === op) || d.openings[0];
  }

  // ==================== 实战防作弊锁（仅对局双方生效，观战者不锁） ====================
  function syncAntiCheatLock() {
    if (!Accounts) return;
    if (!local && active && isPlayingLive() && mySeat() > 0) {
      Accounts.setMatchLock({ roomId: roomCodeStr, side: mySeat(), mode: 'friend', name: myName });
    } else {
      Accounts.setMatchLock(null);
    }
  }
  window.addEventListener('beforeunload', () => { if (Accounts) Accounts.setMatchLock(null); });

  // ==================== Canvas 高清多形状棋盘渲染 ====================
  function computeMetrics(topo, w, h) {
    const pad = Math.min(w, h) * 0.07;
    const scale = Math.min((w - pad * 2) / (topo.maxX - topo.minX), (h - pad * 2) / (topo.maxY - topo.minY));
    const cx = w / 2 - ((topo.minX + topo.maxX) / 2) * scale;
    const cy = h / 2 - ((topo.minY + topo.maxY) / 2) * scale;
    return { w, h, scale, cx, cy, stoneR: topo.cellRadius * scale * 0.90 };
  }
  function toPx(m, pt) { return [m.cx + pt.x * m.scale, m.cy + pt.y * m.scale]; }

  function drawHexPath(c, x, y, r) {
    c.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (Math.PI / 3) * k;
      const px = x + r * Math.cos(a), py = y + r * Math.sin(a);
      if (k === 0) c.moveTo(px, py); else c.lineTo(px, py);
    }
    c.closePath();
  }
  function drawWoodFill(c, w, h) {
    const grad = c.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#dfb87a');
    grad.addColorStop(0.5, '#cfa05e');
    grad.addColorStop(1, '#bd8946');
    c.fillStyle = grad;
    c.fill();
  }
  function drawStone(c, x, y, r, side, alpha) {
    c.save();
    if (alpha !== undefined && alpha < 1) c.globalAlpha = alpha;
    c.beginPath();
    c.arc(x + r * 0.12, y + r * 0.14, r * 0.98, 0, Math.PI * 2);
    c.fillStyle = 'rgba(20, 12, 4, 0.34)';
    c.fill();
    const g = c.createRadialGradient(x - r * 0.32, y - r * 0.32, r * 0.08, x, y, r);
    if (side === MB.BLACK) {
      g.addColorStop(0, '#5a6170'); g.addColorStop(0.35, '#222731'); g.addColorStop(1, '#0c0f14');
    } else {
      g.addColorStop(0, '#ffffff'); g.addColorStop(0.55, '#ede7dc'); g.addColorStop(1, '#bfb5a4');
    }
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = g;
    c.fill();
    c.strokeStyle = side === MB.BLACK ? 'rgba(255,255,255,0.08)' : 'rgba(60,42,20,0.22)';
    c.lineWidth = Math.max(1, r * 0.06);
    c.stroke();
    c.restore();
  }

  function currentDisplayView() {
    if (specSandbox && specStates.length) return specStates[specStates.length - 1];
    return record[review] || { state: game, point: null };
  }

  function drawBoardCanvas() {
    const view = currentDisplayView();
    const display = view.state;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(260, Math.round(rect.width || 680));
    const cssH = Math.max(260, Math.round(rect.height || 680));
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const topo = display.topo;
    const m = computeMetrics(topo, cssW, cssH);
    boardMetric = m;

    // 1. 木质棋盘轮廓
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 8;
    if (topo.shape === 'square') {
      const p0 = toPx(m, { x: -9.35, y: -9.35 });
      const p1 = toPx(m, { x: 9.35, y: 9.35 });
      ctx.beginPath();
      ctx.roundRect(p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1], 14);
      drawWoodFill(ctx, cssW, cssH);
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = 3; ctx.strokeStyle = '#7b5328'; ctx.stroke();
    } else if (topo.shape === 'circle') {
      const [ox, oy] = toPx(m, { x: 0, y: 0 });
      const boardR = 9.75 * m.scale;
      ctx.beginPath();
      ctx.arc(ox, oy, boardR, 0, Math.PI * 2);
      drawWoodFill(ctx, cssW, cssH);
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = 3.5; ctx.strokeStyle = '#7b5328'; ctx.stroke();
    } else {
      const [ox, oy] = toPx(m, { x: 0, y: 0 });
      const outerR = (topo.hexR * Math.sqrt(3) + 1.55) * m.scale;
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const ang = Math.PI / 6 + (Math.PI / 3) * k;
        const vx = ox + outerR * Math.cos(ang), vy = oy + outerR * Math.sin(ang);
        if (k === 0) ctx.moveTo(vx, vy); else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      drawWoodFill(ctx, cssW, cssH);
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = 3.5; ctx.strokeStyle = '#7b5328'; ctx.stroke();
    }
    ctx.restore();

    // 2. 格线与禁着提示
    const activeTurn = specSandbox ? display.turn : mySeat();
    const opp = activeTurn ? MB.OTHER[activeTurn] : 0;
    const interactive = canPlay() || (specSandbox && isSpectator());

    for (let i = 0; i < topo.N; i++) {
      const [x, y] = toPx(m, topo.coords[i]);
      const isPerim = topo.isBoundary[i] === 1;
      const isForbid = interactive && opp && display.cells[i] === MB.EMPTY && display.insideSeal[opp][i] === 1;
      if (topo.cellKind === 'hex') {
        drawHexPath(ctx, x, y, m.scale * 0.99);
        if (isPerim) { ctx.fillStyle = 'rgba(84,52,20,0.14)'; ctx.fill(); }
        else if (isForbid) { ctx.fillStyle = 'rgba(180,62,72,0.14)'; ctx.fill(); }
        ctx.strokeStyle = 'rgba(78,48,20,0.42)'; ctx.lineWidth = 1; ctx.stroke();
      } else {
        const s = m.scale;
        if (isPerim) { ctx.fillStyle = 'rgba(84,52,20,0.15)'; ctx.fillRect(x - s / 2, y - s / 2, s, s); }
        else if (isForbid) { ctx.fillStyle = 'rgba(180,62,72,0.14)'; ctx.fillRect(x - s / 2, y - s / 2, s, s); }
        ctx.strokeStyle = 'rgba(76,46,20,0.42)'; ctx.lineWidth = 1; ctx.strokeRect(x - s / 2, y - s / 2, s, s);
      }
    }

    // 3. 棋子
    for (let i = 0; i < topo.N; i++) {
      const st = display.cells[i];
      if (!st) continue;
      const [x, y] = toPx(m, topo.coords[i]);
      drawStone(ctx, x, y, m.stoneR, st, 1);
    }

    // 4. 悬停预览
    if (interactive && hoverIdx >= 0 && hoverIdx < topo.N && display.cells[hoverIdx] === MB.EMPTY) {
      const [hx, hy] = toPx(m, topo.coords[hoverIdx]);
      if (opp && display.insideSeal[opp][hoverIdx]) {
        ctx.save();
        ctx.strokeStyle = 'rgba(235,90,102,0.9)'; ctx.lineWidth = 2.4;
        const r = m.stoneR * 0.45;
        ctx.beginPath();
        ctx.moveTo(hx - r, hy - r); ctx.lineTo(hx + r, hy + r);
        ctx.moveTo(hx + r, hy - r); ctx.lineTo(hx - r, hy + r);
        ctx.stroke(); ctx.restore();
      } else {
        drawStone(ctx, hx, hy, m.stoneR * 0.94, activeTurn || display.turn, 0.45);
      }
    }

    // 5. 最近一手标记
    if (view.point !== null && view.point >= 0 && view.point < topo.N) {
      const [lx, ly] = toPx(m, topo.coords[view.point]);
      const col = display.cells[view.point];
      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, m.stoneR * 0.38, 0, Math.PI * 2);
      ctx.lineWidth = Math.max(2, m.stoneR * 0.14);
      ctx.strokeStyle = col === MB.BLACK ? '#f7d58b' : '#c97a1d';
      ctx.stroke();
      ctx.restore();
    }
  }

  function hitTest(clientX, clientY) {
    if (!boardMetric) return -1;
    const rect = canvas.getBoundingClientRect();
    const px = clientX - rect.left, py = clientY - rect.top;
    const topo = currentDisplayView().state.topo;
    const maxD2 = (boardMetric.stoneR * 1.12) ** 2;
    let best = -1, bestD2 = maxD2;
    for (let i = 0; i < topo.N; i++) {
      const [cx, cy] = toPx(boardMetric, topo.coords[i]);
      const d2 = (px - cx) ** 2 + (py - cy) ** 2;
      if (d2 < bestD2) { bestD2 = d2; best = i; }
    }
    return best;
  }

  canvas.addEventListener('pointermove', ev => {
    const interactive = canPlay() || (specSandbox && isSpectator());
    if (!interactive) {
      if (hoverIdx !== -1) { hoverIdx = -1; drawBoardCanvas(); }
      return;
    }
    const idx = hitTest(ev.clientX, ev.clientY);
    if (idx !== hoverIdx) { hoverIdx = idx; drawBoardCanvas(); }
  });
  canvas.addEventListener('pointerleave', () => {
    if (hoverIdx !== -1) { hoverIdx = -1; drawBoardCanvas(); }
  });
  canvas.addEventListener('click', ev => {
    const idx = hitTest(ev.clientX, ev.clientY);
    if (idx < 0) return;
    if (specSandbox && isSpectator()) {
      playSpecSandboxMove(idx);
      return;
    }
    if (canPlay()) move(idx);
  });
  window.addEventListener('resize', drawBoardCanvas);

  // ==================== 房间成员栏 & 棋盘准备遮罩 UI ====================
  function renderMembers() {
    const listEl = byId('member-list');
    const arr = Array.from(members.values()).sort((a, b) => (a.peerId === roomConfig.hostId ? -1 : b.peerId === roomConfig.hostId ? 1 : a.name.localeCompare(b.name)));
    byId('member-count').textContent = `(${arr.length} 人)`;
    if (!arr.length) {
      listEl.innerHTML = '<div style="font-size:12.5px;color:var(--muted)">尚未进入房间</div>';
      return;
    }
    listEl.replaceChildren(...arr.map(m => {
      const div = document.createElement('div');
      div.className = 'member-item';
      const isB = roomConfig.seats[1] && roomConfig.seats[1].peerId === m.peerId;
      const isW = roomConfig.seats[2] && roomConfig.seats[2].peerId === m.peerId;
      const roleHtml = isB ? '<span class="role-tag b">执黑</span>'
        : isW ? '<span class="role-tag w">执白</span>'
        : '<span class="role-tag spec">观战</span>';
      const hostMark = m.peerId === roomConfig.hostId ? ' · 房主' : '';
      const selfMark = m.peerId === myPeerId ? ' (我)' : '';
      div.innerHTML = `<span><strong>${m.name}</strong>${selfMark}<span style="color:var(--muted);font-size:11.5px"> ${m.elo} Elo${hostMark}</span></span>${roleHtml}`;
      return div;
    }));
  }

  function renderLobbyOverlay() {
    const ov = byId('lobby-overlay');
    const showLobby = !local && active && (phase === 'lobby' || phase === 'finished');
    ov.hidden = !showLobby;
    if (!showLobby) return;

    const sB = roomConfig.seats[1];
    const sW = roomConfig.seats[2];
    const seat = mySeat();
    const canEditRules = seat === MB.BLACK || seat === MB.WHITE;

    const btnB = byId('btnSeatBlack');
    const btnW = byId('btnSeatWhite');
    btnB.classList.toggle('mine', seat === MB.BLACK);
    btnW.classList.toggle('mine', seat === MB.WHITE);
    btnB.disabled = Boolean(sB && sB.peerId !== myPeerId);
    btnW.disabled = Boolean(sW && sW.peerId !== myPeerId);
    btnB.innerHTML = `<span class="stone-dot b"></span> ${seat === MB.BLACK ? '取消执黑' : '执黑'}`;
    btnW.innerHTML = `<span class="stone-dot w"></span> ${seat === MB.WHITE ? '取消执白' : '执白'}`;

    const lineB = byId('seatLineBlack');
    const lineW = byId('seatLineWhite');
    lineB.textContent = sB ? `${sB.name} (${sB.elo})` : '';
    lineB.classList.toggle('empty', !sB);
    lineW.textContent = sW ? `${sW.name} (${sW.elo})` : '';
    lineW.classList.toggle('empty', !sW);

    byId('ruleEditHint').textContent = canEditRules
      ? '你已入座，可随时调整计时与开局'
      : '仅当前就座的执黑 / 执白两人可修改';

    // 5 档计时按钮
    const cc = byId('clockChips');
    cc.replaceChildren(...Clock.FRIEND_ROOM_PRESETS.map(pid => {
      const p = Clock.getPreset(pid);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rule-chip' + (roomConfig.clockId === pid ? ' active' : '');
      b.textContent = p.label;
      b.disabled = !canEditRules;
      b.onclick = () => updateRule({ clockId: pid });
      return b;
    }));

    // 3 种棋盘形状按钮
    const sc = byId('shapeChips');
    sc.replaceChildren(...Object.values(MB.SHAPES).map(def => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rule-chip' + (roomConfig.shape === def.id ? ' active' : '');
      b.textContent = def.short;
      b.disabled = !canEditRules;
      b.onclick = () => updateRule({ shape: def.id, opening: def.defaultOpening });
      return b;
    }));

    // 对应开局按钮
    const oc = byId('openingChips');
    const curDef = shapeDef(roomConfig.shape);
    oc.replaceChildren(...curDef.openings.map(op => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rule-chip' + (roomConfig.opening === op.id ? ' active' : '');
      b.textContent = op.name;
      b.disabled = !canEditRules;
      b.onclick = () => updateRule({ opening: op.id });
      return b;
    }));

    byId('boardRuleSummary').textContent = `${curDef.short} · ${openingDef(roomConfig.shape, roomConfig.opening).name}`;
    updateCountdownBanner();
  }

  function updateCountdownBanner() {
    const el = byId('countdownBanner');
    if (!el) return;
    const bothSeated = Boolean(roomConfig.seats[1] && roomConfig.seats[2]);
    if (!bothSeated) {
      el.className = 'countdown-banner wait';
      el.textContent = '等待双方点击「执黑」「执白」入座（可随时点击取消）…';
      return;
    }
    const elapsed = Date.now() - roomConfig.configStamp;
    const remSec = Math.max(0, Math.ceil((3000 - elapsed) / 1000));
    el.className = 'countdown-banner';
    el.textContent = remSec > 0
      ? `规则已就绪！${remSec} 秒内无人更改将自动开始对局…`
      : '正在启动对局…';
  }

  function scheduleStabilityCountdown() {
    clearInterval(countdownTimer);
    if (local || !active || phase === 'playing') return;
    if (!roomConfig.seats[1] || !roomConfig.seats[2]) {
      updateCountdownBanner();
      return;
    }
    countdownTimer = setInterval(() => {
      if (phase === 'playing' || !roomConfig.seats[1] || !roomConfig.seats[2]) {
        clearInterval(countdownTimer);
        return;
      }
      updateCountdownBanner();
      const elapsed = Date.now() - roomConfig.configStamp;
      if (elapsed >= 3000) {
        clearInterval(countdownTimer);
        // 由执黑玩家作为开局触发权威节点，避免双发重复开局
        if (mySeat() === MB.BLACK) {
          const nextRound = round + 1;
          const payload = {
            type: 'match-start',
            round: nextRound,
            shape: roomConfig.shape,
            opening: roomConfig.opening,
            clockId: roomConfig.clockId,
            seats: roomConfig.seats,
          };
          broadcast(payload);
          beginMatch(payload);
        }
      }
    }, 200);
  }

  function toggleSeat(side) {
    if (local || !active || phase === 'playing') return;
    const cur = roomConfig.seats[side];
    if (cur && cur.peerId !== myPeerId) return; // 已被他人占座
    const seats = { 1: roomConfig.seats[1], 2: roomConfig.seats[2] };
    if (cur && cur.peerId === myPeerId) {
      seats[side] = null; // 再点一次取消！
    } else {
      // 如果自己占了另一边，先自动释放另一边
      const other = MB.OTHER[side];
      if (seats[other] && seats[other].peerId === myPeerId) seats[other] = null;
      seats[side] = { peerId: myPeerId, name: myName, elo: myElo, accountId: myAccountId };
    }
    applyConfigUpdate({ seats }, true);
  }

  function updateRule(patch) {
    if (local || !active || phase === 'playing') return;
    if (mySeat() === 0) return; // 只有就座的黑白双方可以改！
    applyConfigUpdate(patch, true);
  }

  function applyConfigUpdate(patch, shouldBroadcast) {
    if (patch.seats) roomConfig.seats = patch.seats;
    if (patch.shape && MB.SHAPES[patch.shape]) roomConfig.shape = patch.shape;
    if (patch.opening) roomConfig.opening = MB.normalizeOpening(roomConfig.shape, patch.opening);
    else roomConfig.opening = MB.normalizeOpening(roomConfig.shape, roomConfig.opening);
    if (patch.clockId && Clock.PRESETS[patch.clockId]) roomConfig.clockId = patch.clockId;
    roomConfig.configStamp = Date.now();

    if (phase !== 'playing') {
      game = MB.createGame(roomConfig.shape, roomConfig.opening);
      clockState = Clock.createState(roomConfig.clockId);
      record = [{ state: game, point: null }];
      review = 0;
    }
    if (shouldBroadcast) {
      broadcast({
        type: 'config-update',
        shape: roomConfig.shape,
        opening: roomConfig.opening,
        clockId: roomConfig.clockId,
        seats: roomConfig.seats,
      });
    }
    scheduleStabilityCountdown();
    render();
  }

  // ==================== 计时器循环（保留时间 + 3 次读秒，超时 3 次判负） ====================
  function renderClocks() {
    const bName = local ? '黑方' : (roomConfig.seats[1] ? roomConfig.seats[1].name : '执黑（空位）');
    const wName = local ? '白方' : (roomConfig.seats[2] ? roomConfig.seats[2].name : '执白（空位）');
    byId('name-black').textContent = bName;
    byId('name-white').textContent = wName;

    const fb = Clock.formatSide(clockState, MB.BLACK);
    const fw = Clock.formatSide(clockState, MB.WHITE);
    byId('time-black').textContent = fb.main;
    byId('sub-black').textContent = fb.sub;
    byId('time-white').textContent = fw.main;
    byId('sub-white').textContent = fw.sub;

    byId('clock-black').classList.toggle('active-turn', isPlayingLive() && game.turn === MB.BLACK);
    byId('clock-white').classList.toggle('active-turn', isPlayingLive() && game.turn === MB.WHITE);
    byId('clock-black').classList.toggle('danger', isPlayingLive() && game.turn === MB.BLACK && fb.danger);
    byId('clock-white').classList.toggle('danger', isPlayingLive() && game.turn === MB.WHITE && fw.danger);
  }

  function startClockLoop() {
    clearInterval(clockTimer);
    lastTickAt = Date.now();
    clockTimer = setInterval(() => {
      if (!isPlayingLive() || !clockState.enabled) { lastTickAt = Date.now(); return; }
      const now = Date.now();
      const dt = now - lastTickAt;
      lastTickAt = now;
      const side = game.turn;
      const res = Clock.tick(clockState, side, dt);
      if (res.periodLost && !res.timeout) {
        status(`${colorName(side)}读秒超时 1 次，还剩 ${res.periodsLeft} 次机会（超时 3 次判负）！`);
      }
      if (res.timeout) {
        clearInterval(clockTimer);
        if (local || mySeat() === side) {
          if (!local) broadcast({ type: 'timeout', round, side });
          finishMatch({ reason: 'timeout', winner: side === MB.BLACK ? 'white' : 'black', loserSide: side });
        }
      }
      renderClocks();
    }, 200);
  }

  // ==================== 对局开始、落子、和棋(3次)、认输与终局 ====================
  function beginMatch(cfg) {
    clearInterval(countdownTimer);
    roomConfig.shape = MB.SHAPES[cfg.shape] ? cfg.shape : 'square';
    roomConfig.opening = MB.normalizeOpening(roomConfig.shape, cfg.opening);
    roomConfig.clockId = Clock.PRESETS[cfg.clockId] ? cfg.clockId : '10m30s';
    if (cfg.seats) roomConfig.seats = cfg.seats;

    round = cfg.round || (round + 1);
    sequence = 0;
    game = MB.createGame(roomConfig.shape, roomConfig.opening);
    clockState = Clock.createState(roomConfig.clockId);
    record = [{ state: game, point: null }];
    review = 0;
    undoRequest = null;
    drawRequest = null;
    undoOffersLeft = { 1: 3, 2: 3 };
    drawOffersLeft = { 1: 3, 2: 3 };
    endMeta = null;
    specSandbox = false;
    specStates = [];
    phase = 'playing';

    startClockLoop();
    syncAntiCheatLock();
    clearInterval(lockTimer);
    if (!local && mySeat() > 0) {
      lockTimer = setInterval(syncAntiCheatLock, 3000);
    }
    const def = shapeDef(roomConfig.shape);
    const op = openingDef(roomConfig.shape, roomConfig.opening);
    status(`第 ${round} 局开始！${def.short} · ${op.name} · ${Clock.getPreset(roomConfig.clockId).label}`);
    render();
  }

  function finishMatch(meta) {
    endMeta = meta;
    game = MB.cloneGame(game);
    game.over = true;
    phase = 'finished';
    undoRequest = null;
    drawRequest = null;
    clearInterval(clockTimer);
    clearInterval(lockTimer);
    syncAntiCheatLock();
    review = record.length - 1;
    if (window.RingsSound && window.RingsSound.playGameOver) {
      const mine = mySeat();
      const won = mine > 0 && ((mine === MB.BLACK && meta.winner === 'black') || (mine === MB.WHITE && meta.winner === 'white'));
      window.RingsSound.playGameOver(won);
    }
    if (Accounts && mySeat() > 0 && !local) {
      const r = meta.winner === 'draw' ? 'draw'
        : ((mySeat() === MB.BLACK && meta.winner === 'black') || (mySeat() === MB.WHITE && meta.winner === 'white') ? 'win' : 'loss');
      Accounts.recordCasualResult(r);
    }
    // 自动保存完整对局棋谱（含双方公开名称、账号 ID 与 Elo，方便历史棋谱中点击查看对手公开信息）
    if (window.RingsRecord && record.length > 1) {
      const scEnd = MB.scores(game);
      const sB = roomConfig.seats[1];
      const sW = roomConfig.seats[2];
      window.RingsRecord.saveMatch({
        rules: MB.RULES_VERSION,
        size: game.shape === 'square' ? 18 : game.N,
        shape: game.shape,
        layout: game.opening,
        mode: local ? 'local' : 'friend',
        moves: record.slice(1).map(item => item.point),
        resigned: meta.reason === 'resign' ? meta.loserSide : null,
        endReason: meta.reason,
        blackName: local ? '黑方(本地)' : (sB ? sB.name : '黑方'),
        whiteName: local ? '白方(本地)' : (sW ? sW.name : '白方'),
        blackAccountId: local ? null : (sB ? (sB.accountId || sB.peerId) : null),
        whiteAccountId: local ? null : (sW ? (sW.accountId || sW.peerId) : null),
        blackElo: local ? null : (sB ? sB.elo : null),
        whiteElo: local ? null : (sW ? sW.elo : null),
        scoreBlack: scEnd.black,
        scoreWhite: scEnd.white,
        winner: meta.winner,
        finished: true,
      }).then(() => {
        if (window.parent && window.parent !== window) {
          try { window.parent.postMessage({ type: 'rings-matches-updated' }, '*'); } catch (_) {}
        }
      }).catch(() => {});
    }
    render();
  }

  function preview(point) {
    if (!isPlayingLive()) return null;
    const next = MB.cloneGame(game);
    if (point === null) { MB.pass(next); return { next, captured: 0 }; }
    if (!Number.isInteger(point) || point < 0 || point >= game.N) return null;
    const res = MB.play(next, point);
    return res.ok ? { next, captured: res.captured.length } : null;
  }

  function fingerprint(st) {
    return [MB.posKey(st), st.passStreak, Number(st.over), ...st.capCount].join('/');
  }

  function applyMove(next, point, capturedCount, syncedClock) {
    const mover = game.turn;
    Clock.onMoveDone(clockState, mover);
    if (syncedClock) clockState = Clock.cloneState(syncedClock);
    lastTickAt = Date.now();

    const wasLive = live();
    record.push({ state: next, point, side: mover });
    game = next;
    sequence++;
    undoRequest = null;
    drawRequest = null;
    hoverIdx = -1;
    if (wasLive && !specSandbox) review = record.length - 1;

    if (window.RingsSound && point !== null) {
      if (capturedCount > 0 && window.RingsSound.playCapture) window.RingsSound.playCapture();
      else if (window.RingsSound.playStone) window.RingsSound.playStone();
    }
    if (game.over) {
      finishMatch({ reason: 'normal', winner: MB.resolveWinner(game) });
      return;
    }
    render();
  }

  function move(point) {
    if (!canPlay()) return;
    const res = preview(point);
    if (!res) {
      status(point !== null && game.insideSeal[MB.OTHER[game.turn]][point]
        ? '该点属于对方密封领地（禁着）。' : '这一步不合法（可能触发超级劫）。');
      return;
    }
    const nextClock = Clock.cloneState(clockState);
    Clock.onMoveDone(nextClock, game.turn);
    if (!local) {
      broadcast({
        type: 'move', round, sequence, point,
        fingerprint: fingerprint(res.next),
        clockState: nextClock,
      });
    }
    applyMove(res.next, point, res.captured, nextClock);
  }

  function restorePrevious(targetSide) {
    if (record.length <= 1) return;
    if (targetSide) {
      let cut = -1;
      for (let i = record.length - 1; i >= 1; i--) {
        if (record[i].side === targetSide) { cut = i; break; }
      }
      if (cut < 1) return;
      record.length = cut;
    } else {
      record.pop();
    }
    review = record.length - 1;
    game = MB.cloneGame(record[review].state);
    sequence++;
    undoRequest = null;
    status(targetSide ? `已同意${colorName(targetSide)}悔棋，撤回至其上一手落子前。` : '已同意悔棋，撤回上一手。');
    render();
  }

  // ==================== 观战者专属推演与 AI 评估 ====================
  function toggleSpecSandbox() {
    if (!isSpectator()) return;
    specSandbox = !specSandbox;
    if (specSandbox) {
      const base = record[review] || { state: game, point: null };
      specStates = [{ state: MB.cloneGame(base.state), point: base.point }];
      byId('specAiOut').textContent = '推演模式已开启：直接在棋盘上点击空位试下变化，点击「退出观战推演」即可回到实战。';
    } else {
      specStates = [];
      byId('specAiOut').textContent = '已回到实战同步视图。';
    }
    render();
  }

  function playSpecSandboxMove(idx) {
    const top = specStates[specStates.length - 1];
    if (!top) return;
    const next = MB.cloneGame(top.state);
    const res = MB.play(next, idx);
    if (!res.ok) {
      byId('specAiOut').textContent = '推演落子不合法（对方禁着区或超级劫）。';
      return;
    }
    specStates.push({ state: next, point: idx });
    if (window.RingsSound && window.RingsSound.playStone) window.RingsSound.playStone();
    drawBoardCanvas();
  }

  async function runSpectatorAI() {
    if (!isSpectator() || specAiBusy) return;
    const view = currentDisplayView();
    if (view.state.shape !== 'square') {
      byId('specAiOut').textContent = '提示：当前神经网络仅支持 18×18 方形棋盘，圆形/正六边形观战可使用「观战推演」自由摆变化。';
      return;
    }
    if (!NN || !MCTS) {
      byId('specAiOut').textContent = '神经网络模块未加载。';
      return;
    }
    specAiBusy = true;
    byId('btnSpecAI').disabled = true;
    byId('specAiOut').textContent = '正在加载神经网络并分析当前局面…';
    try {
      if (!specModel) {
        specModel = await NN.createNet({
          modelUrl: Tiers ? Tiers.highest().modelUrl : 'js/rings-4249.onnx',
          wasmPaths: new URL('js/vendor/ort/', window.location.href).href,
          threads: Math.max(1, Math.min(4, navigator.hardwareConcurrency || 4)),
          providers: ['webgpu', 'wasm'],
          logLevel: 'error',
        });
      }
      // 转换为 RingsRules 状态对象跑 120 次快速分析
      const rg = R.createGame(18, { layout: view.state.opening === 'side' ? 'side' : 'corner' });
      rg.cells.set(view.state.cells);
      rg.turn = view.state.turn;
      rg.stonesLeft = view.state.stonesLeft;
      rg.passStreak = view.state.passStreak;
      R.refreshInside(rg);
      rg.posSeen = [R.posKey(rg)];

      const search = new MCTS.Search({
        rules: R, encode: specModel.encode, evaluate: specModel.evaluate,
        cpuct: 1.5, batchSize: 16, scoreUtility: 0.25, dynamicScoreUtility: 0.30,
      });
      const res = await search.run(rg, { maxSims: 120, timeMs: 2500 });
      const top3 = (res.top || []).slice(0, 3).map((x, idx) => {
        const lbl = view.state.topo.labels[x.move] || ('#' + x.move);
        const wPct = x.win != null ? ((x.win + 0.5 * Math.max(0, 1 - x.win - (x.loss || 0))) * 100).toFixed(1) + '%' : '-';
        return `#${idx + 1} ${lbl}（访问 ${x.visits} · 胜率 ${wPct}）`;
      });
      const mover = view.state.turn === MB.BLACK ? '黑方' : '白方';
      byId('specAiOut').innerHTML = `<strong>观战 AI 评估（轮${mover}，${res.visits} 次搜索）：</strong><br>` + (top3.join('<br>') || '暂无推荐');
    } catch (err) {
      byId('specAiOut').textContent = 'AI 分析失败：' + (err.message || err);
    } finally {
      specAiBusy = false;
      byId('btnSpecAI').disabled = false;
    }
  }

  // ==================== 整体界面渲染 ====================
  function render() {
    const view = currentDisplayView();
    const display = view.state;
    const sc = MB.scores(display);

    // 认输 / 超时 / 协议和棋不显示分差比较（只显示提子或简洁说明）；正常对局与终局结算正常显示分数
    const hideScoreDiff = endMeta && endMeta.reason !== 'normal';
    byId('score').textContent = hideScoreDiff
      ? (endMeta.reason === 'resign' ? '中盘认输结束' : endMeta.reason === 'timeout' ? '读秒超时结束' : '双方协议和棋')
      : `黑 ${sc.black} 分 · 提 ${display.capCount[MB.BLACK]}　白 ${sc.white} 分 · 提 ${display.capCount[MB.WHITE]}`;

    let turnText = '待开局';
    if (specSandbox) {
      turnText = `观战推演中（轮${colorName(display.turn)}）`;
    } else if (!live()) {
      turnText = `复盘 · 第 ${review} 手`;
    } else if (endMeta) {
      if (endMeta.reason === 'resign') {
        turnText = `${colorName(MB.OTHER[endMeta.loserSide])}中盘胜（${colorName(endMeta.loserSide)}认输）`;
      } else if (endMeta.reason === 'timeout') {
        turnText = `${colorName(MB.OTHER[endMeta.loserSide])}超时胜（${colorName(endMeta.loserSide)}超时 3 次）`;
      } else if (endMeta.reason === 'draw-agreed') {
        turnText = '和棋（双方协议和棋）';
      } else {
        turnText = ({ black: '黑方胜', white: '白方胜', draw: '和棋' })[endMeta.winner];
      }
    } else if (isPlayingLive()) {
      turnText = `${colorName(game.turn)}行棋 · 本回合剩 ${game.stonesLeft} 子`;
    } else if (active) {
      turnText = '房间准备中 · 等待入座';
    }
    byId('turn-summary').textContent = turnText;
    byId('turn-summary').classList.toggle('turn-live', Boolean(canPlay()));

    const def = shapeDef(roomConfig.shape);
    const op = openingDef(roomConfig.shape, roomConfig.opening);
    byId('mode-detail').textContent = `${def.short} · ${op.name} · ${Clock.getPreset(roomConfig.clockId).short}` + (local ? ' · 同屏双人' : ' · 多人好友房');

    // 房间与操作按钮状态
    byId('host').disabled = active;
    byId('join').disabled = active;
    byId('leave').disabled = !active;
    byId('copy').disabled = !active || !roomCodeStr;
    code.readOnly = active;
    byId('pass').disabled = !canPlay();
    // 申请悔棋（每人每局最多 3 次，需对手同意）
    const curSideForUndo = undoRequesterSide();
    const leftUndo = curSideForUndo ? (undoOffersLeft[curSideForUndo] || 0) : 0;
    const undoBtn = byId('undo');
    undoBtn.textContent = `申请悔棋 (${leftUndo})`;
    undoBtn.disabled = !canUndo();

    byId('resign').disabled = !(isPlayingLive() && (local || mySeat() > 0));
    byId('rematch').disabled = local ? !game.over : !(active && phase === 'finished');

    // 申请和棋（每人每局 3 次！）
    const curSideForDraw = local ? game.turn : mySeat();
    const leftDraw = curSideForDraw ? (drawOffersLeft[curSideForDraw] || 0) : 0;
    const drawBtn = byId('draw-offer');
    drawBtn.textContent = `申请和棋 (${leftDraw})`;
    drawBtn.disabled = !isPlayingLive() || !curSideForDraw || leftDraw <= 0 || Boolean(drawRequest) || Boolean(undoRequest);

    byId('undo-response').hidden = undoRequest?.direction !== 'incoming';
    byId('draw-response').hidden = drawRequest?.direction !== 'incoming';
    byId('export').disabled = record.length < 2;
    for (const id of ['chat-input', 'chat-send']) byId(id).disabled = !active;

    // 实战中：对局双方锁定推演（隐藏复盘拖拽条防止试摆？允许回看主谱但彻底锁定推演/AI）
    const playerLocked = !local && isPlayingLive() && mySeat() > 0;
    byId('player-lock-banner').hidden = !playerLocked;
    byId('spectator-panel').hidden = !(isSpectator() && (isPlayingLive() || phase === 'finished'));
    byId('btnSpecSandbox').textContent = specSandbox ? '退出观战推演（回实战）' : '开启观战推演';

    byId('back').disabled = specSandbox || review === 0;
    byId('forward').disabled = byId('live').disabled = specSandbox || live();
    byId('review').disabled = specSandbox;
    byId('review').max = record.length - 1;
    byId('review').value = review;
    const lbl = view.point === null ? '停手' : (display.topo.labels[view.point] || ('#' + view.point));
    const desc = specSandbox ? `观战推演第 ${specStates.length - 1} 步` : (!review ? '开局' : `${colorName(view.side)} · ${lbl}`);
    byId('review-label').textContent = `${review} / ${record.length - 1} 手 · ${desc}`;

    byId('match-note').textContent = local
      ? '同屏双人 · 黑方首回合下一子，之后双方每回合下两子；每人每局各有 3 次申请悔棋与 3 次申请和棋机会（均需对手同意）。'
      : active
      ? (mySeat() > 0
        ? `你执${colorName(mySeat())} · 实战期间已锁死 AI 与推演；每人每局可申请 3 次悔棋与 3 次和棋（需对手同意）。`
        : '你当前为观战者 · 可在下方随时开启「观战推演」或调用内置 AI 分析局面。')
      : '建房或粘贴房间码加入多人好友房。';

    canvas.classList.toggle('readonly', !(canPlay() || (specSandbox && isSpectator())));
    renderClocks();
    renderMembers();
    renderLobbyOverlay();
    drawBoardCanvas();
  }

  // ==================== 跨网 MQTT 多人通信 ====================
  function broadcast(payload) {
    if (!connection) return;
    connection.send({ ...payload, protocol }).catch(() => {});
  }

  function appendChat(author, message) {
    const log = byId('chat-log');
    const p = document.createElement('p');
    const st = document.createElement('strong');
    st.textContent = author + ' ';
    p.append(st, document.createTextNode(message));
    log.append(p);
    if (log.children.length > 120) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
  }

  function sendRoomSnapshot(targetPeerId) {
    broadcast({
      type: 'room-snapshot',
      to: targetPeerId,
      hostId: roomConfig.hostId,
      phase,
      round,
      sequence,
      shape: roomConfig.shape,
      opening: roomConfig.opening,
      clockId: roomConfig.clockId,
      seats: roomConfig.seats,
      moves: record.slice(1).map(x => x.point),
      clockState,
      undoOffersLeft,
      drawOffersLeft,
      endMeta,
    });
  }

  function receive(data) {
    if (!data || data.protocol !== protocol || typeof data.from !== 'string' || !connection) return;
    const from = data.from;

    if (data.type === 'presence' || data.type === 'hello') {
      const info = {
        peerId: from,
        name: String(data.name || '棋手').slice(0, 16),
        elo: Number(data.elo) || 1200,
        accountId: data.accountId || '',
        lastSeen: Date.now(),
      };
      const isNew = !members.has(from);
      members.set(from, info);
      if (Accounts && info.name) Accounts.upsertPeerProfile({ id: info.accountId || from, name: info.name, elo: info.elo });
      if (data.type === 'hello') {
        broadcast({ type: 'presence', name: myName, elo: myElo, accountId: myAccountId });
        if (isHost) sendRoomSnapshot(from);
      }
      if (isNew) renderMembers();
      return;
    }

    if (data.type === 'leave') {
      members.delete(from);
      // 如果未开局时离开的人占着座，自动清空其座位
      if (phase !== 'playing') {
        let changed = false;
        if (roomConfig.seats[1] && roomConfig.seats[1].peerId === from) { roomConfig.seats[1] = null; changed = true; }
        if (roomConfig.seats[2] && roomConfig.seats[2].peerId === from) { roomConfig.seats[2] = null; changed = true; }
        if (changed) { roomConfig.configStamp = Date.now(); scheduleStabilityCountdown(); }
      }
      render();
      return;
    }

    if (data.type === 'room-snapshot' && (!data.to || data.to === myPeerId)) {
      roomConfig.hostId = data.hostId || roomConfig.hostId;
      roomConfig.shape = MB.SHAPES[data.shape] ? data.shape : 'square';
      roomConfig.opening = MB.normalizeOpening(roomConfig.shape, data.opening);
      roomConfig.clockId = Clock.PRESETS[data.clockId] ? data.clockId : '10m30s';
      roomConfig.seats = data.seats || { 1: null, 2: null };
      roomConfig.configStamp = Date.now();
      round = data.round || 0;
      sequence = data.sequence || 0;
      undoOffersLeft = data.undoOffersLeft || { 1: 3, 2: 3 };
      drawOffersLeft = data.drawOffersLeft || { 1: 3, 2: 3 };
      endMeta = data.endMeta || null;
      phase = data.phase || 'lobby';

      // 重建盘面历史
      let g = MB.createGame(roomConfig.shape, roomConfig.opening);
      const rec = [{ state: g, point: null }];
      if (Array.isArray(data.moves)) {
        for (const pt of data.moves) {
          const nxt = MB.cloneGame(g);
          const sd = g.turn;
          if (pt === null) MB.pass(nxt);
          else if (!MB.play(nxt, pt).ok) break;
          rec.push({ state: nxt, point: pt, side: sd });
          g = nxt;
        }
      }
      game = g;
      record = rec;
      review = rec.length - 1;
      clockState = data.clockState ? Clock.cloneState(data.clockState) : Clock.createState(roomConfig.clockId);
      if (phase === 'playing') startClockLoop();
      else scheduleStabilityCountdown();
      render();
      return;
    }

    if (data.type === 'config-update' && phase !== 'playing') {
      applyConfigUpdate(data, false);
      return;
    }

    if (data.type === 'match-start' && data.round > round) {
      beginMatch(data);
      return;
    }

    if (data.type === 'back-to-lobby' && phase === 'finished') {
      phase = 'lobby';
      endMeta = null;
      roomConfig.configStamp = Date.now();
      scheduleStabilityCountdown();
      render();
      return;
    }

    if (data.type === 'chat' && typeof data.text === 'string') {
      const m = members.get(from);
      appendChat(m ? m.name : '好友', data.text.slice(0, 160));
      return;
    }

    if (phase !== 'playing' || data.round !== round) return;

    if (data.type === 'move' && data.sequence === sequence) {
      const expectedSeat = roomConfig.seats[game.turn];
      if (!expectedSeat || expectedSeat.peerId !== from) return;
      const res = preview(data.point);
      if (res && fingerprint(res.next) === data.fingerprint) {
        applyMove(res.next, data.point, res.captured, data.clockState);
      }
      return;
    }

    if (data.type === 'undo-request' && data.sequence === sequence) {
      const reqSide = data.side || (record.length > 1 ? record.at(-1).side : 0);
      const reqSeat = roomConfig.seats[reqSide];
      if (!reqSeat || reqSeat.peerId !== from || (undoOffersLeft[reqSide] || 0) <= 0 || !hasSideMove(reqSide)) return;
      undoOffersLeft[reqSide] = Math.max(0, (undoOffersLeft[reqSide] || 0) - 1);
      if (mySeat() === MB.OTHER[reqSide]) {
        undoRequest = { direction: 'incoming', sequence, fromSide: reqSide };
        status(`${colorName(reqSide)}申请悔棋（本局剩余 ${undoOffersLeft[reqSide]} 次机会），请决定是否同意。`);
      } else {
        status(`${colorName(reqSide)}提出了悔棋申请…`);
      }
      render();
      return;
    }
    if (data.type === 'undo-answer' && data.sequence === sequence) {
      if (data.accepted === true) restorePrevious(data.fromSide || (undoRequest && undoRequest.fromSide));
      else { undoRequest = null; status('悔棋未获同意，对局继续。'); render(); }
      return;
    }

    if (data.type === 'draw-offer') {
      const oppSeat = roomConfig.seats[data.side];
      if (!oppSeat || oppSeat.peerId !== from) return;
      drawOffersLeft[data.side] = Math.max(0, (drawOffersLeft[data.side] || 0) - 1);
      if (mySeat() === MB.OTHER[data.side]) {
        drawRequest = { direction: 'incoming', fromSide: data.side };
        status(`${colorName(data.side)}向你提出协议和棋。`);
      } else {
        status(`${colorName(data.side)}提出了协议和棋…`);
      }
      render();
      return;
    }
    if (data.type === 'draw-answer') {
      if (data.accepted === true) {
        finishMatch({ reason: 'draw-agreed', winner: 'draw' });
      } else {
        drawRequest = null;
        status('对方拒绝了和棋申请，对局继续。');
        render();
      }
      return;
    }

    if (data.type === 'resign') {
      const loser = data.side;
      if (roomConfig.seats[loser] && roomConfig.seats[loser].peerId === from) {
        finishMatch({ reason: 'resign', winner: loser === MB.BLACK ? 'white' : 'black', loserSide: loser });
      }
      return;
    }
    if (data.type === 'timeout') {
      const loser = data.side;
      if (roomConfig.seats[loser] && roomConfig.seats[loser].peerId === from) {
        finishMatch({ reason: 'timeout', winner: loser === MB.BLACK ? 'white' : 'black', loserSide: loser });
      }
    }
  }

  async function connect(asHost) {
    if (active) return;
    refreshIdentity();
    if (!window.mqtt || !crypto.subtle) {
      status('联机组件无法启动，请用 Chrome 或 Edge 打开。');
      return;
    }
    const room = asHost ? relay.randomRoom() : code.value.trim().toLowerCase();
    if (!relay.roomPattern.test(room)) {
      status('请粘贴 rings3- 开头的完整房间码。');
      return;
    }
    isHost = asHost;
    active = true;
    roomCodeStr = room;
    const curAttempt = ++attempt;
    byId('chat-log').replaceChildren();
    members.clear();
    status('正在连接加密多人中继…');
    render();
    try {
      const conn = await relay.openRoom(
        room,
        msg => { if (curAttempt === attempt) receive(msg); },
        err => { if (curAttempt === attempt) stopRoom(err); }
      );
      if (curAttempt !== attempt) { conn.close(); return; }
      connection = conn;
      myPeerId = conn.id;
      if (isHost) {
        roomConfig.hostId = myPeerId;
        roomConfig.seats = { 1: null, 2: null };
        roomConfig.configStamp = Date.now();
        code.value = room;
      }
      phase = 'lobby';
      members.set(myPeerId, { peerId: myPeerId, name: myName, elo: myElo, accountId: myAccountId, lastSeen: Date.now() });
      broadcast({ type: 'hello', name: myName, elo: myElo, accountId: myAccountId });

      clearInterval(presenceTimer);
      presenceTimer = setInterval(() => {
        if (!active || !connection) return;
        broadcast({ type: 'presence', name: myName, elo: myElo, accountId: myAccountId });
        const now = Date.now();
        let pruned = false;
        for (const [pid, m] of members.entries()) {
          if (pid !== myPeerId && now - m.lastSeen > 16000) {
            members.delete(pid);
            pruned = true;
          }
        }
        if (pruned) renderMembers();
      }, 4500);

      status(isHost ? '多人房间已创建！发房间码给好友，点击棋盘上「执黑 / 执白」即可入座。' : '已进入多人房间，正在同步房间成员与座位…');
      render();
    } catch (_) {
      if (curAttempt === attempt) stopRoom('无法连接中继服务器，请检查网络。');
    }
  }

  function stopRoom(msg) {
    clearInterval(presenceTimer);
    clearInterval(clockTimer);
    clearInterval(countdownTimer);
    clearInterval(lockTimer);
    attempt++;
    if (connection) {
      try { connection.send({ type: 'leave', protocol }).catch(() => {}); } catch (_) {}
      connection.close();
    }
    connection = null;
    active = false;
    isHost = false;
    phase = 'idle';
    members.clear();
    roomConfig.seats = { 1: null, 2: null };
    undoRequest = drawRequest = null;
    specSandbox = false;
    syncAntiCheatLock();
    status(msg);
    render();
  }

  // ==================== 事件绑定 ====================
  byId('host').onclick = () => connect(true);
  byId('join').onclick = () => connect(false);
  byId('leave').onclick = () => stopRoom('已离开房间。');
  byId('copy').onclick = async () => {
    code.select();
    try { await navigator.clipboard.writeText(code.value); status('房间码已复制，可发给多位好友！'); }
    catch { status('已选中房间码，请按 Ctrl+C 复制。'); }
  };

  byId('btnSeatBlack').onclick = () => toggleSeat(MB.BLACK);
  byId('btnSeatWhite').onclick = () => toggleSeat(MB.WHITE);

  byId('pass').onclick = () => move(null);
  byId('undo').onclick = () => {
    if (!canUndo()) return;
    const side = undoRequesterSide();
    if (!side || (undoOffersLeft[side] || 0) <= 0) return;
    undoOffersLeft[side]--;
    if (local) {
      const opp = MB.OTHER[side];
      if (window.confirm(`${colorName(side)}申请悔棋（本局剩余 ${undoOffersLeft[side]} 次机会）。${colorName(opp)}是否同意悔棋？`)) {
        restorePrevious(side);
      } else {
        status(`${colorName(opp)}拒绝了悔棋申请，对局继续。`);
        render();
      }
      return;
    }
    broadcast({ type: 'undo-request', round, sequence, side });
    undoRequest = { direction: 'outgoing', sequence, fromSide: side };
    status(`已向对手申请悔棋（本局剩余 ${undoOffersLeft[side]} 次机会）。`);
    render();
  };
  byId('accept-undo').onclick = () => {
    if (undoRequest?.direction !== 'incoming') return;
    const targetSide = undoRequest.fromSide;
    broadcast({ type: 'undo-answer', round, sequence: undoRequest.sequence, fromSide: targetSide, accepted: true });
    restorePrevious(targetSide);
  };
  byId('deny-undo').onclick = () => {
    if (undoRequest?.direction !== 'incoming') return;
    broadcast({ type: 'undo-answer', round, sequence: undoRequest.sequence, fromSide: undoRequest.fromSide, accepted: false });
    undoRequest = null; status('已拒绝对方悔棋，对局继续。'); render();
  };

  // 申请和棋（每人 3 次，双方同意才和棋）
  byId('draw-offer').onclick = () => {
    const side = local ? game.turn : mySeat();
    if (!isPlayingLive() || !side || (drawOffersLeft[side] || 0) <= 0 || drawRequest) return;
    drawOffersLeft[side]--;
    if (local) {
      if (window.confirm(`${colorName(side)}申请和棋（剩余 ${drawOffersLeft[side]} 次机会）。${colorName(MB.OTHER[side])}是否同意和棋？`)) {
        finishMatch({ reason: 'draw-agreed', winner: 'draw' });
      } else {
        status(`${colorName(MB.OTHER[side])}拒绝了和棋申请，对局继续。`);
        render();
      }
      return;
    }
    drawRequest = { direction: 'outgoing', fromSide: side };
    broadcast({ type: 'draw-offer', round, side });
    status(`已向对手申请和棋（本局剩余 ${drawOffersLeft[side]} 次机会）。`);
    render();
  };
  byId('accept-draw').onclick = () => {
    if (drawRequest?.direction !== 'incoming') return;
    broadcast({ type: 'draw-answer', round, accepted: true });
    finishMatch({ reason: 'draw-agreed', winner: 'draw' });
  };
  byId('deny-draw').onclick = () => {
    if (drawRequest?.direction !== 'incoming') return;
    broadcast({ type: 'draw-answer', round, accepted: false });
    drawRequest = null;
    status('已拒绝和棋申请，对局继续。');
    render();
  };

  byId('resign').onclick = () => {
    const side = local ? game.turn : mySeat();
    if (!isPlayingLive() || !side) return;
    if (!window.confirm('确认中盘认输并结束本局？')) return;
    if (!local) broadcast({ type: 'resign', round, side });
    finishMatch({ reason: 'resign', winner: side === MB.BLACK ? 'white' : 'black', loserSide: side });
  };

  byId('rematch').onclick = () => {
    if (local) {
      beginMatch({ shape: roomConfig.shape, opening: roomConfig.opening, clockId: roomConfig.clockId });
      return;
    }
    if (active && phase === 'finished') {
      phase = 'lobby';
      endMeta = null;
      roomConfig.configStamp = Date.now();
      broadcast({ type: 'back-to-lobby' });
      scheduleStabilityCountdown();
      render();
    }
  };

  byId('btnSpecSandbox').onclick = toggleSpecSandbox;
  byId('btnSpecAI').onclick = runSpectatorAI;

  function showStep(step) { review = step; render(); }
  byId('review').oninput = ev => showStep(Number(ev.target.value));
  byId('back').onclick = () => showStep(Math.max(0, review - 1));
  byId('forward').onclick = () => showStep(Math.min(record.length - 1, review + 1));
  byId('live').onclick = () => showStep(record.length - 1);

  byId('chat-form').onsubmit = ev => {
    ev.preventDefault();
    const inp = byId('chat-input');
    const txt = inp.value.trim().slice(0, 160);
    if (active && txt) {
      broadcast({ type: 'chat', text: txt });
      appendChat(myName + ' (我)', txt);
      inp.value = '';
    }
  };

  function exportRecord() {
    const base = 'shape:' + game.shape + '|edge:' + game.opening + '|clock:' + roomConfig.clockId;
    const history = record.slice(1).map(({ side, point }) => (side === MB.BLACK ? 'B:' : 'W:')
      + (point === null ? 'pass' : (game.topo.labels[point] || String(point)))).join(';');
    return ['shape=' + game.shape, 'opening=' + game.opening, 'clock=' + roomConfig.clockId, 'base=' + base, 'hist=' + history].join('\n');
  }
  byId('export').onclick = () => {
    byId('export-text').value = exportRecord();
    byId('export-dialog').showModal();
    byId('export-text').select();
  };
  byId('save-record').onclick = () => {
    const url = URL.createObjectURL(new Blob([exportRecord()], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = '围环棋谱-' + game.shape + '.txt'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ==================== 本地双人初始化 ====================
  function syncLocalSetup() {
    const def = shapeDef(roomConfig.shape);
    shapeButtons.forEach(b => b.classList.toggle('active', b.dataset.shape === roomConfig.shape));
    openingSelect.replaceChildren(...def.openings.map(o => {
      const opt = document.createElement('option');
      opt.value = o.id; opt.textContent = o.name;
      if (o.id === roomConfig.opening) opt.selected = true;
      return opt;
    }));
    localClockSelect.replaceChildren(...Clock.FRIEND_ROOM_PRESETS.map(pid => {
      const p = Clock.getPreset(pid);
      const opt = document.createElement('option');
      opt.value = pid; opt.textContent = p.label;
      if (pid === roomConfig.clockId) opt.selected = true;
      return opt;
    }));
  }

  if (local) {
    document.title = '围环 · 本地双人';
    byId('mode-name').textContent = '本地双人';
    byId('room-panel').hidden = true;
    byId('members-panel').hidden = true;
    byId('chat-panel').hidden = true;
    byId('local-setup-panel').hidden = false;
    roomConfig.clockId = 'none';
    syncLocalSetup();

    shapeButtons.forEach(btn => {
      btn.onclick = () => {
        const s = btn.dataset.shape;
        if (s === roomConfig.shape) return;
        if (record.length > 1 && !game.over && !window.confirm('切换棋盘形状将开始新对局？')) return;
        roomConfig.shape = s;
        roomConfig.opening = shapeDef(s).defaultOpening;
        syncLocalSetup();
        beginMatch(roomConfig);
      };
    });
    openingSelect.onchange = () => {
      roomConfig.opening = openingSelect.value;
      beginMatch(roomConfig);
    };
    localClockSelect.onchange = () => {
      roomConfig.clockId = localClockSelect.value;
      beginMatch(roomConfig);
    };
    beginMatch(roomConfig);
  } else {
    if (params.get('room')) {
      code.value = params.get('room');
      if (params.get('autojoin') === '1') {
        connect(params.get('ashost') === '1');
      }
    }
    render();
  }

  window.addEventListener('storage', refreshIdentity);
  window.addEventListener('rings-account-changed', refreshIdentity);
}());
