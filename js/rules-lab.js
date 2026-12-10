'use strict';

const Lab = (() => {
  const R = typeof module === 'object' && module.exports ? require('./rules.js') : RingsRules;
  const defaults = { turnSize: 2, end: 'standard', capture: true, enemyTerritory: true, superko: true, banFill: false };

  function fresh(n, layout) {
    const game = R.createGame(n, { layout: layout === 'corner' ? 'corner' : 'side' });
    if (layout !== 'corner' && layout !== 'side') {
      game.cells.fill(0);
      if (layout === 'fill-only') game.cells.fill(R.BLACK);
      const center = Math.floor(n / 2);
      for (let y = -1; y <= 1; y++) {
        for (let x = -1; x <= 1; x++) {
          const point = (center + y) * n + center + x;
          if (layout === 'sealed' && (x || y)) game.cells[point] = R.BLACK;
          if (layout === 'diagonal' && Math.abs(x) + Math.abs(y) === 1) game.cells[point] = R.BLACK;
          if (layout === 'fill-only' && !x && !y) game.cells[point] = R.EMPTY;
        }
      }
      R.refreshInside(game);
      game.posSeen = [R.posKey(game)];
    }
    return game;
  }

  function inspect(game, point, rules, before) {
    if (game.cells[point] !== R.EMPTY) return { kind: 'occupied' };
    if (rules.enemyTerritory && R.isForbidden(game, point)) return { kind: 'enemy' };
    const next = R.cloneGame(game);
    const result = R.play(next, point, { ...rules, autoSettle: false });
    if (!result.ok) return { kind: result.superko ? 'repeat' : 'closed' };
    const after = R.scores(next);
    const fill = game.inside8[game.turn][point] && !result.captured.length
      && before.black === after.black && before.white === after.white;
    return { kind: fill ? 'fill' : 'legal', next, captured: result.captured, after };
  }

  function analyze(game, rules) {
    const score = R.scores(game);
    const moves = Array.from(game.cells, (_, point) => inspect(game, point, rules, score));
    const legal = moves.filter(move => move.kind === 'legal').length;
    const fill = moves.filter(move => move.kind === 'fill').length;
    return { moves, legal, fill, neutral: R.neutralCount(game),
      autoSettled: rules.end === 'standard' && R.canAutoSettle(game, rules) };
  }

  function endReason(rules, analysis) {
    if (analysis.autoSettled) return '无主空点归零，剩余填子无法形成提吃';
    if (rules.end === 'no-progress' && analysis.legal === 0) return '当前方没有非填地着法';
    return null;
  }

  function settle(game, reason) {
    game.over = true;
    game.endReason = reason;
  }

  function encode(game, rules) {
    return JSON.stringify({ version: 1, n: game.n, cells: Array.from(game.cells), turn: game.turn,
      stonesLeft: game.stonesLeft, capCount: game.capCount.slice(1), last: game.last,
      over: game.over, endReason: game.endReason, moves: game.moves, posSeen: game.posSeen, rules });
  }

  function decode(source) {
    const data = JSON.parse(source);
    const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
    if (!data || data.version !== 1 || !integer(data.n, 5, 25)) throw Error('棋盘尺寸或格式不支持。');
    const length = data.n ** 2;
    const key = new RegExp('^[012]{' + length + '}\\|[12]\\|[1-9]$');
    const rules = data.rules;
    if (!Array.isArray(data.cells) || data.cells.length !== length || !data.cells.every(cell => integer(cell, 0, 2))
      || !integer(data.turn, 1, 2) || !integer(data.stonesLeft, 1, 9)
      || !Array.isArray(data.capCount) || data.capCount.length !== 2 || !data.capCount.every(count => integer(count, 0, Number.MAX_SAFE_INTEGER))
      || !integer(data.last, -1, length - 1) || !integer(data.moves, 0, Number.MAX_SAFE_INTEGER)
      || typeof data.over !== 'boolean' || (data.endReason !== null && typeof data.endReason !== 'string')
      || !Array.isArray(data.posSeen) || !data.posSeen.length || !data.posSeen.every(item => typeof item === 'string' && key.test(item))
      || !rules || !integer(rules.turnSize, 1, 9) || !['standard', 'no-progress', 'manual'].includes(rules.end)
      || !['capture', 'enemyTerritory', 'superko', 'banFill'].every(name => typeof rules[name] === 'boolean')) {
      throw Error('局面代码缺少有效的棋子、回合或规则数据。');
    }
    const game = fresh(data.n, 'empty');
    game.cells.set(data.cells);
    Object.assign(game, { turn: data.turn, stonesLeft: data.stonesLeft, capCount: [0, ...data.capCount],
      last: data.last, over: data.over, endReason: data.endReason, moves: data.moves, posSeen: data.posSeen });
    R.refreshInside(game);
    return { game, rules };
  }

  return { R, defaults, fresh, analyze, endReason, settle, encode, decode };
})();

if (typeof module === 'object' && module.exports) module.exports = Lab;
else {
  const { R } = Lab;
  const byId = id => document.getElementById(id);
  const board = byId('board');
  const labels = { occupied: '已有棋子', enemy: '对方正交密封区', repeat: '触发超级劫',
    closed: '对局已结束', fill: '无增益填地', legal: '普通合法着法' };
  const switches = { capture: 'capture', enemyTerritory: 'enemy-territory', superko: 'superko', banFill: 'ban-fill' };
  let game = Lab.fresh(9, 'empty');
  let rules = { ...Lab.defaults };
  let analysis;
  let mode = 'play';
  let message = '可先载入正交环示例，或用黑白棋子自由摆盘。';
  const undo = [], redo = [];
  let gridSize = 0;

  const colorName = color => color === R.BLACK ? '黑方' : '白方';
  const coordinate = point => String.fromCharCode(65 + point % game.n) + (Math.floor(point / game.n) + 1);
  const snapshot = () => ({ game: R.cloneGame(game), rules: { ...rules } });
  function record() {
    undo.push(snapshot());
    redo.length = 0;
  }

  function restore(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    ({ game, rules } = from.pop());
    byId('size').value = game.n;
    message = '已恢复棋盘和规则。';
    render();
  }

  function resetHistory() {
    game.over = false;
    game.endReason = null;
    game.posSeen = [R.posKey(game)];
    game.history = [];
  }

  function render() {
    analysis = Lab.analyze(game, rules);
    const overlay = byId('overlay').value;
    const score = R.scores(game);
    byId('turn-summary').textContent = game.over
      ? '已结算 · ' + ({ black: '黑胜', white: '白胜', draw: '和棋' })[R.resolveWinner(game)]
      : colorName(game.turn) + '执棋 · 剩 ' + game.stonesLeft + ' 子';
    byId('score').textContent = '黑 ' + score.black + ' 分　白 ' + score.white + ' 分';
    const reason = Lab.endReason(rules, analysis);
    byId('counts').textContent = game.over ? game.endReason
      : '无主空点 ' + analysis.neutral + ' · 普通合法 ' + analysis.legal + ' · 无增益填地 ' + analysis.fill
        + (reason ? ' · 满足终局条件' : '');
    byId('message').textContent = message;
    byId('undo').disabled = !undo.length;
    byId('redo').disabled = !redo.length;
    byId('adjudicate').disabled = game.over;
    byId('check-end').disabled = game.over;
    byId('reopen').disabled = !game.over;
    byId('turn').value = game.turn;
    byId('left').value = game.stonesLeft;
    byId('turn-size').value = rules.turnSize;
    byId('end').value = rules.end;
    for (const [name, id] of Object.entries(switches)) byId(id).checked = rules[name];
    document.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-pressed', button.dataset.mode === mode));

    if (gridSize !== game.n) {
      gridSize = game.n;
      board.style.setProperty('--size', gridSize);
      board.replaceChildren(...Array.from(game.cells, (_, point) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.point = point;
        return button;
      }));
    }
    board.querySelectorAll('button').forEach((button, point) => {
      const cell = game.cells[point];
      const map = overlay === '8' ? game.inside8 : game.inside;
      const kind = analysis.moves[point].kind;
      const side = Number(map[1][point]) + 2 * Number(map[2][point]);
      button.className = [
        cell ? 'stone-' + cell : '',
        point === game.last ? 'last' : '',
        !cell && ['4', '8'].includes(overlay) ? 'area-' + side : '',
        !cell && overlay === 'moves' ? 'move-' + kind : '',
      ].join(' ');
      const title = coordinate(point) + ' · ' + (cell ? colorName(cell) + '棋子' : labels[kind]);
      button.title = title;
      button.setAttribute('aria-label', title);
    });
    byId('legend').textContent = overlay === 'moves' ? '青点 普通合法　琥珀点 无增益填地　红点 禁着'
      : overlay === 'none' ? '' : '青色 黑方围区　琥珀色 白方围区　紫色 重叠';
  }

  function choose(point) {
    const at = coordinate(point);
    if (mode !== 'play') {
      const value = { black: R.BLACK, white: R.WHITE, erase: R.EMPTY }[mode];
      if (game.cells[point] === value) return;
      record();
      game.cells[point] = value;
      let captured = 0;
      if (value && rules.capture) {
        const opp = R.OTHER[value];
        const insideAfter = R.computeInside(game.cells, game.n, value, false);
        if (insideAfter.count > 0) {
          let hasDead = false;
          for (let j = 0; j < game.N; j++) {
            if (insideAfter.mask[j] && game.cells[j] === opp) { hasDead = true; break; }
          }
          if (hasDead) {
            const ring = R.cycleEnclosure(game.cells, game.n, point);
            for (let j = 0; j < game.N; j++) {
              if (ring[j] && game.cells[j] === opp) {
                game.cells[j] = R.EMPTY;
                captured++;
              }
            }
          }
        }
        game.capCount[value] = (game.capCount[value] || 0) + captured;
      }
      game.last = value ? point : -1;
      R.refreshInside(game);
      resetHistory();
      const scoreAfter = R.scores(game);
      if (value) {
        message = at + ' 已摆入' + colorName(value) + '棋子'
          + (captured ? ' · 合环提走 ' + captured + ' 子' : '')
          + ' · 黑 ' + scoreAfter.black + ' / 白 ' + scoreAfter.white;
      } else {
        message = at + ' 已擦除';
      }
    } else {
      const trial = analysis.moves[point];
      const reason = !game.over && Lab.endReason(rules, analysis);
      if (reason) {
        record();
        Lab.settle(game, reason);
        message = reason + '，已按当前局面结算。';
      } else {
        message = at + ' · ' + labels[trial.kind];
        if (trial.next) {
          message += ' · 提 ' + trial.captured.length + ' 子 · 黑 ' + trial.after.black + ' / 白 ' + trial.after.white;
          if (trial.kind === 'fill' && rules.banFill) message += ' · 当前规则禁止落子';
          else {
            record();
            game = trial.next;
            const nextReason = Lab.endReason(rules, Lab.analyze(game, rules));
            if (nextReason) {
              Lab.settle(game, nextReason);
              message += ' · ' + nextReason + '，已结算';
            }
          }
        }
      }
    }
    render();
  }

  board.addEventListener('click', event => {
    const cell = event.target.closest('[data-point]');
    if (cell) choose(Number(cell.dataset.point));
  });
  document.querySelectorAll('[data-mode]').forEach(button => button.onclick = () => {
    mode = button.dataset.mode;
    render();
  });
  byId('undo').onclick = () => restore(undo, redo);
  byId('redo').onclick = () => restore(redo, undo);
  const readInt = (id, fallback) => {
    const input = byId(id);
    return input.value && input.validity.valid ? Number(input.value) : fallback;
  };
  byId('load').onclick = () => {
    const n = readInt('size', null);
    if (n === null) { byId('size').reportValidity(); return; }
    record();
    game = Lab.fresh(n, byId('preset').value);
    mode = 'play';
    message = '已载入局面。';
    render();
  };
  for (const id of ['turn', 'left']) byId(id).onchange = () => {
    record();
    game.turn = Number(byId('turn').value);
    game.stonesLeft = readInt('left', game.stonesLeft);
    resetHistory();
    message = '已设置执棋方与剩余棋子，并从当前盘面重新记录超级劫。';
    render();
  };
  for (const id of ['turn-size', 'end', ...Object.values(switches)]) byId(id).onchange = () => {
    record();
    rules.turnSize = readInt('turn-size', rules.turnSize);
    rules.end = byId('end').value;
    for (const [name, field] of Object.entries(switches)) rules[name] = byId(field).checked;
    message = '规则已更新。下次推演落子时应用终局条件。';
    render();
  };
  byId('overlay').onchange = render;
  byId('check-end').onclick = () => {
    const reason = Lab.endReason(rules, analysis);
    if (reason) {
      record();
      Lab.settle(game, reason);
    }
    message = reason ? reason + '，已按当前局面结算。' : '当前规则下可继续推演。';
    render();
  };
  byId('adjudicate').onclick = () => {
    record();
    Lab.settle(game, '手动结算');
    message = '已按围环计分规则结算。';
    render();
  };
  byId('reopen').onclick = () => {
    record();
    resetHistory();
    message = '已打开当前盘面。可继续摆棋或切换终局条件。';
    render();
  };

  const dialog = byId('transfer');
  const payload = byId('payload');
  const feedback = byId('transfer-message');
  byId('share').onclick = () => {
    payload.value = Lab.encode(game, rules);
    feedback.textContent = '';
    dialog.showModal();
    payload.select();
  };
  byId('copy').onclick = async () => {
    payload.select();
    try {
      await navigator.clipboard.writeText(payload.value);
      feedback.textContent = '已复制。';
    } catch {
      feedback.textContent = '文字已选中，按 Ctrl+C 复制。';
    }
  };
  byId('import').onclick = () => {
    let imported;
    try { imported = Lab.decode(payload.value); }
    catch (error) { feedback.textContent = error.message; return; }
    record();
    ({ game, rules } = imported);
    byId('size').value = game.n;
    message = '已导入局面和实验规则。';
    dialog.close();
    render();
  };
  render();
}
