(function () {
  'use strict';
  const R = window.RingsRules;
  const Record = window.RingsRecord;
  const el = id => document.getElementById(id);
  const endpoint = window.RINGS_SERVICE_URL || location.origin;
  const localOnly = !window.RINGS_SERVICE_URL && window.RINGS_PORTABLE;
  const candidate = new URLSearchParams(location.search).get('room');
  let room = /^[a-f0-9]{32}$/.test(candidate || '') ? candidate : null;
  let snapshot, busy = false, disconnected = false, timer, generation = 0;
  let game = R.createGame(18, { layout: 'corner' });
  const board = el('board');
  board.style.setProperty('--size', 18);
  const cells = Array.from({ length: 324 }, (_, index) => {
    const button = document.createElement('button');
    button.setAttribute('aria-label', '第 ' + (Math.floor(index / 18) + 1) + ' 行第 ' + (index % 18 + 1) + ' 列');
    button.onclick = () => act('move', { point: index });
    board.append(button);
    return button;
  });
  const color = side => side === R.BLACK ? '黑方' : '白方';
  const player = () => snapshot && snapshot.role !== 'spectator';
  const side = () => (snapshot.role === 'host') === (snapshot.game.number % 2 === 1) ? R.BLACK : R.WHITE;
  const over = () => game.over || snapshot?.game.resigned;
  const canMove = () => player() && !busy && !disconnected && snapshot.status === 'active' && !over() && game.turn === side();
  const record = () => ({ rules: R.RULES_VERSION, size: 18, layout: 'corner',
    moves: snapshot.game.moves, resigned: snapshot.game.resigned });
  const storageKey = () => 'rings.guest.' + endpoint + '.' + room;

  async function request(body, create = false) {
    const token = create ? null : localStorage.getItem(storageKey());
    const response = await fetch(new URL('/api/guest' + (create ? '' : '/' + room), endpoint), {
      method: body ? 'POST' : 'GET',
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(result.error || '好友房服务暂时无法连接。');
    return result;
  }

  function display() {
    const score = R.scores(game);
    el('score').textContent = '黑 ' + score.black + ' 分 · 白 ' + score.white + ' 分';
    const ready = snapshot?.status === 'active';
    const resignation = snapshot?.game.resigned;
    el('turn').textContent = resignation ? color(resignation) + '认输'
      : game.over ? ({ black: '黑方胜', white: '白方胜', draw: '和棋' })[R.resolveWinner(game)]
      : ready ? color(game.turn) + '落子' : '';
    el('create').disabled = busy || localOnly;
    el('create').hidden = !!room;
    el('join').hidden = snapshot?.status !== 'waiting' || snapshot.role !== 'spectator';
    el('join').disabled = busy || disconnected;
    el('share').hidden = !snapshot;
    el('game-controls').hidden = !ready;
    el('pass').hidden = el('resign').hidden = !player() || !!over();
    el('pass').disabled = !canMove();
    el('resign').disabled = busy || disconnected;
    el('rematch').hidden = snapshot?.role !== 'host' || !over();
    el('rematch').disabled = busy || disconnected;
    const last = snapshot?.game.moves.at(-1);
    const enabled = canMove();
    cells.forEach((cell, index) => {
      const stone = game.cells[index];
      cell.className = (stone ? 'stone-' + stone : '') + (last === index ? ' last' : '');
      cell.disabled = !enabled || !!stone;
    });
  }

  function update(data) {
    if (data.rules !== R.RULES_VERSION) throw Error('房间使用不同的规则版本。');
    if (snapshot?.revision !== data.revision) {
      const states = Record.replay(R.createGame(18, { layout: 'corner' }), data.game.moves);
      game = states.at(-1);
    }
    snapshot = data;
    disconnected = false;
    el('status').textContent = (player() ? '你执' + color(side()).slice(0, 1) : '你正在旁观')
      + ' · 第 ' + data.game.number + ' 局'
      + (data.status === 'waiting' ? ' · 等待好友加入' : '');
  }

  function link() {
    const target = new URL(window.RINGS_SERVICE_URL ? '/desktop.html' : 'desktop.html', endpoint === location.origin ? location.href : endpoint);
    target.searchParams.set('room', room);
    return target.href;
  }

  function pollLater() {
    clearTimeout(timer);
    if (room) timer = setTimeout(sync, 1800);
  }

  async function sync() {
    if (busy) return;
    const started = generation;
    try {
      const data = await request();
      if (started === generation && data.revision >= (snapshot?.revision ?? -1)) update(data);
    } catch (error) {
      if (started !== generation) return;
      disconnected = true;
      el('status').textContent = error.message + ' 正在重新连接。';
    } finally {
      if (started === generation) {
        display();
        pollLater();
      }
    }
  }

  async function act(action, extra = {}) {
    if (busy) return;
    busy = true;
    generation++;
    clearTimeout(timer);
    display();
    try {
      const result = await request({ action, revision: snapshot?.revision, ...extra }, action === 'create');
      if (result.token) {
        room = result.id;
        localStorage.setItem(storageKey(), result.token);
        const current = new URL(location.href);
        current.searchParams.set('room', room);
        history.replaceState(null, '', current);
        if (parent !== window) {
          const home = new URL(parent.location.href);
          home.searchParams.delete('position');
          home.searchParams.set('room', room);
          parent.history.replaceState(null, '', home);
        }
        update(await request());
      } else update(result);
    } catch (error) {
      el('status').textContent = error.message;
    } finally {
      busy = false;
      display();
      pollLater();
    }
  }
  el('create').onclick = () => act('create');
  el('join').onclick = () => act('join');
  el('pass').onclick = () => act('move', { point: null });
  el('resign').onclick = () => { if (confirm('认输并结束本局？')) act('resign'); };
  el('rematch').onclick = () => act('rematch');
  el('export').onclick = () => Record.download(record());
  el('share').onclick = async () => {
    el('invite').hidden = false;
    el('url').value = link();
    el('url').select();
    try { await navigator.clipboard.writeText(el('url').value); } catch {}
  };
  display();
  if (localOnly) el('status').textContent = '此桌面包尚未配置好友房服务。';
  else if (room) sync();
}());
