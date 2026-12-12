(function () {
  'use strict';
  const R = window.RingsRules;
  const Sound = window.RingsSound || null;
  const el = id => document.getElementById(id);
  const CLEAR_KEY = 'rings.tutorial.cleared.v2';

  function loadCleared() {
    try {
      const arr = JSON.parse(localStorage.getItem(CLEAR_KEY));
      return new Set(Array.isArray(arr) ? arr : []);
    } catch (_) { return new Set(); }
  }
  function saveCleared(set) {
    try { localStorage.setItem(CLEAR_KEY, JSON.stringify([...set])); } catch (_) {}
  }
  const cleared = loadCleared();

  const lessons = [
    {
      id: 'diag_ring',
      tag: '基础提子',
      name: '1. 斜接成环提子',
      size: 5,
      turn: R.BLACK,
      stonesLeft: 1,
      instruction: '你执黑棋。在白子右侧补上一颗黑子，让四颗黑子斜角相连构成闭环，立刻提走中央白子！',
      concept: '核心规则：围环没有「气」。上下左右与四个斜角（八方向）均算连通，只要新落子参与闭合环，环内全部敌子瞬间被提！',
      board: [
        '.....',
        '..B..',
        '.BW..',
        '..B..',
        '.....'
      ],
      hints: [13],
      done: ({ captured }) => captured.includes(12),
      success: '漂亮！四颗黑子斜接成环，中央白子瞬间被提。记住：斜角相接一样能合环提子！'
    },
    {
      id: 'ortho_seal',
      tag: '两种环区分',
      name: '2. 正交环与永久领地',
      size: 5,
      turn: R.BLACK,
      stonesLeft: 1,
      instruction: '补上黑框右下角的缺口，让黑框四方向（正交）严丝合缝，把中央空点变成白方终身禁入的永久黑地！',
      concept: '两种环的区别：带斜角的「斜接环」只提子、不算领地；全上下左右相邻的「正交环」会立刻密封内部，算己方领地且对方永久禁着！',
      board: [
        '.....',
        '.BBB.',
        '.B.B.',
        '.BB..',
        '.....'
      ],
      hints: [18],
      done: (_res, g) => Boolean(g.inside8[R.BLACK][12]),
      success: '成功封地！中央绿色空点已成为黑方正交永久领地（+1 分），白棋以后永远不能落进去！'
    },
    {
      id: 'invade_soft',
      tag: '两子合环提吃',
      name: '3. 白棋合环提两子',
      size: 8,
      turn: R.WHITE,
      stonesLeft: 2,
      instruction: '你执白棋。本回合还有两子，补上红圈黑子正下方的两个空点，把它们一起提掉。两处的落子顺序可以互换。',
      concept: '第一子先接上一侧，第二子把两侧连起来。新落子补成闭环时，环内两颗黑子会同时被提。',
      board: [
        '........',
        '...WW...',
        '..W..W..',
        '..WBBW..',
        '..B..B..',
        '..B..B..',
        '...BB...',
        '........'
      ],
      targets: [27, 28],
      hints: [35, 36],
      canTry: pt => pt === 35 || pt === 36,
      done: ({ captured }) => captured.includes(27) && captured.includes(28),
      stepFeedback: () => '还剩一子。补上红圈黑子下方的另一个缺口。',
      success: '白棋合环成功，两颗标记的黑子同时被提！'
    },
    {
      id: 'no_pendant',
      tag: '四种合环落点',
      name: '4. 四个斜角都能合环',
      size: 7,
      turn: R.BLACK,
      stonesLeft: 1,
      instruction: '你执黑棋。中心白子的四个斜角都是合环点。任选一个落子，提走中间的白子。',
      concept: '补上任意一个斜角，新黑子都会参与绕白子的闭环。点「显示提示」可以一次看到全部四个落点。',
      board: [
        '.......',
        '.......',
        '...B...',
        '..BWB..',
        '...B...',
        '.......',
        '.......'
      ],
      hints: [16, 18, 30, 32],
      done: ({ captured }) => captured.includes(24),
      success: '合环成功！其余三个斜角也能独立提走这颗白子。'
    },
    {
      id: 'two_stones_combo',
      tag: '双子战术',
      name: '5. 每回合两子：双缺口合环',
      size: 7,
      turn: R.BLACK,
      stonesLeft: 2,
      instruction: '本回合黑方可以【连续下 2 子】！黑大环左右两侧还各缺 1 个口子，用这两手同时补齐左右缺口，一举全提中央 3 颗白子！',
      concept: '围环灵魂：除黑方首手下 1 子外，之后双方每回合各连下 2 子。同时封堵两个缺口、强行合环是核心杀招！',
      board: [
        '.......',
        '..BBB..',
        '.B...B.',
        '..WWW..',
        '.B...B.',
        '..BBB..',
        '.......'
      ],
      hints: [21, 27],
      done: (_res, g) => g.capCount[R.BLACK] >= 3,
      success: '双子连发大成功！一口气补齐双缺口，3 颗白子全军覆没！'
    },
    {
      id: 'superko_threat',
      tag: '超级劫规则',
      name: '6. 超级劫：对照历史盘面',
      size: 7,
      turn: R.BLACK,
      stonesLeft: 1,
      instruction: '先浏览右侧的劫争记录。然后在主棋盘点第 6 行第 3 列，试着提回下方劫中的白子。比较试下结果和历史，再到别处走一手。',
      concept: '超级劫比较棋子分布、下一行棋方和该回合剩余子数。如果三项与任一历史局面完全一致，这一手就被禁止。',
      history: () => {
        const g = R.createGame(7);
        for (const row of [0, 4]) {
          for (const [dr, c] of [[0, 2], [1, 1], [2, 2]]) g.cells[(row + dr) * 7 + c] = R.WHITE;
          for (const [dr, c] of [[0, 3], [1, 4], [2, 3], [1, 2]]) g.cells[(row + dr) * 7 + c] = R.BLACK;
        }
        g.turn = R.WHITE;
        g.stonesLeft = 2;
        R.refreshInside(g);
        g.posSeen = [R.posKey(g)];
        const frames = [R.cloneGame(g)];
        for (const point of [38, 10, 9]) {
          R.play(g, point);
          frames.push(R.cloneGame(g));
        }
        return frames;
      },
      historyLabels: ['劫争开始', '白第 1 子 · 提下方劫', '白第 2 子 · 提上方劫', '黑第 1 子 · 提回上方劫'],
      koPoint: 37,
      hints: [26, 19],
      done: ({ ok }) => ok,
      success: '你在别处落子，产生了新的局面。这一步合法，禁着的试下没有记入棋局。'
    },
    {
      id: 'endgame_counter',
      tag: 'v9 终局核心',
      name: '7. 终局保留反击：26:23 逆转',
      size: 7,
      turn: R.BLACK,
      stonesLeft: 2,
      instruction: '无主空点已归零（白 25 : 黑 24），但 v9 保留了反击权！你还有 2 子：① 先在黑领地内空位 (第2行第5列) 合环反杀 2 白子；② 再顺手落右侧格正交封死左格多占 1 分，以 26:23 锁定胜局！',
      concept: 'v9 双重终局条件：只有无主空点归零且双方填子都再也无法提吃时才终局。先提子再落右格，可以把左格白白封成己方 +1 分领地！',
      board: [
        'WWBBBBB',
        'WBBB.BB',
        'BBBBBBW',
        'BBWWBWW',
        'BBBBWWW',
        'WWWWWWW',
        'WWWWWWW'
      ],
      hints: [11, 24],
      done: (_res, g) => g.over && R.scores(g).black >= 26,
      stepFeedback: (res, g) => {
        if (res.captured.length >= 2) {
          return '反杀成功，提走 2 颗白子！还剩 1 子：注意不要下左边，下在【右边那一格】把左格正交封死多占 1 分！';
        }
        return '还差一步达成 26:23 完美逆转，点「重玩本关」再试一次！';
      },
      success: '教科书级逆转！先补领地合环反杀，再落右格封死左格多占 1 分，最终黑 26 : 白 23 直接自动终局！'
    },
    {
      id: 'efficient_seal',
      tag: '计分与效率',
      name: '8. 一子封双空 · 高效收官',
      size: 5,
      turn: R.BLACK,
      stonesLeft: 1,
      instruction: '黑棋只剩 1 子。找出只需落 1 颗黑子就能同时把两个空点都正交密封为黑地（得分一次性 +3）的最佳官子点！',
      concept: '计分公式：己方得分 = 盘上己方棋子 + 己方正交密封空点。同分时累计落子更少者胜，所以一子封多空价值极高！',
      board: [
        '.BBB.',
        '.B.B.',
        '.B..B',
        '.B.BB',
        '.BBB.'
      ],
      hints: [13],
      done: (_res, g) => {
        let terr = 0;
        for (let i = 0; i < 25; i++) if (g.cells[i] === R.EMPTY && g.inside8[R.BLACK][i]) terr++;
        return terr >= 2;
      },
      success: '太精准了！这一手既加 1 颗子又同时密封 2 个正交空点，效率拉满！恭喜你已全部通关围环 8 大核心教程！'
    }
  ];

  let index = 0, game, completed = false, showHint = false;
  let cellEls = [];
  let koFrames = [], koPreview = null;
  const boardEl = el('board');

  const menus = lessons.map((lesson, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = lesson.name;
    btn.onclick = () => load(i);
    el('lessons').append(btn);
    return btn;
  });

  function updateProgress() {
    const cnt = cleared.size;
    el('progText').textContent = `学习进度：${cnt} / ${lessons.length} 关`;
    el('progFill').style.width = ((cnt / lessons.length) * 100).toFixed(1) + '%';
    menus.forEach((btn, i) => {
      btn.setAttribute('aria-pressed', String(i === index));
      btn.classList.toggle('cleared', cleared.has(lessons[i].id));
    });
  }

  function rebuildGrid(size) {
    boardEl.style.setProperty('--size', size);
    boardEl.replaceChildren();
    cellEls = Array.from({ length: size * size }, (_, pt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-label', `第 ${Math.floor(pt / size) + 1} 行第 ${pt % size + 1} 列`);
      btn.onclick = () => play(pt);
      boardEl.append(btn);
      return btn;
    });
  }

  function draw() {
    const lesson = lessons[index];
    const sc = R.scores(game);
    const neutral = Math.max(0, game.N - sc.black - sc.white);
    el('scoreLine').textContent = `黑 ${sc.black} 分 · 白 ${sc.white} 分（无主空点 ${neutral}）`;
    el('turnBadge').textContent = completed
      ? '本关已通关！'
      : `${game.turn === R.BLACK ? '黑方' : '白方'}行棋 · 本回合剩 ${game.stonesLeft} 子`;

    const hints = lesson.history && !koPreview ? [lesson.koPoint] : (lesson.hints || []);
    const hintSet = new Set(showHint && !completed ? hints : []);
    cellEls.forEach((cell, pt) => {
      const st = game.cells[pt];
      let cls = st ? ('stone-' + st) : '';
      if (game.last === pt) cls += ' last';
      if (st === R.EMPTY && game.inside8[R.BLACK][pt]) cls += ' terr-b';
      else if (st === R.EMPTY && game.inside8[R.WHITE][pt]) cls += ' terr-w';
      if (hintSet.has(pt) && st === R.EMPTY) cls += ' hint-cell';
      const target = st === R.BLACK && lesson.targets?.includes(pt);
      if (target) cls += ' capture-target';
      cell.setAttribute('aria-label', `第 ${Math.floor(pt / game.n) + 1} 行第 ${pt % game.n + 1} 列${target ? '，待提黑子' : ''}`);
      cell.className = cls.trim();
      cell.disabled = completed || st !== R.EMPTY;
    });
  }

  function drawKoPosition(frame, board, caption, description) {
    const turn = frame.turn === R.BLACK ? '黑方' : '白方';
    el(caption).textContent = `${turn}行棋 · 剩 ${frame.stonesLeft} 子`;
    el(board).setAttribute('aria-label', description + '，' + el(caption).textContent);
    el(board).replaceChildren(...Array.from(frame.cells, (stone, pt) => {
      const cell = document.createElement('span');
      cell.className = (stone ? 'stone-' + stone : '') + (frame.last === pt ? ' last' : '');
      return cell;
    }));
  }

  function drawKoHistory() {
    const picker = el('koHistorySelect');
    const selected = koFrames[Number(picker.value)];
    if (!selected) return;
    drawKoPosition(selected, 'koPastBoard', 'koHistoryState', picker.selectedOptions[0].textContent);
    el('koTrial').hidden = !koPreview;
    if (koPreview) drawKoPosition(koPreview, 'koTrialBoard', 'koTrialState', '禁着试下结果');
    const same = koPreview && R.posKey(selected) === R.posKey(koPreview);
    el('koComparison').textContent = koPreview
      ? (same ? '右图为试下结果。它与所选历史的棋子、行棋方、剩余子数完全相同。'
        : '右图为试下结果。切换其他历史记录，找出完全相同的局面。')
      : '主棋盘是最后一个局面。切换记录可以回看每一步。';
  }

  function load(number) {
    index = number;
    completed = false;
    showHint = false;
    const lesson = lessons[index];
    rebuildGrid(lesson.size);
    koFrames = lesson.history ? lesson.history() : [];
    koPreview = null;
    el('koHistory').hidden = !koFrames.length;

    if (koFrames.length) {
      game = R.cloneGame(koFrames.at(-1));
      el('koHistorySelect').replaceChildren(...lesson.historyLabels.map((label, i) => new Option(label, i)));
      drawKoHistory();
    } else if (lesson.setup) {
      game = lesson.setup();
    } else {
      game = R.createGame(lesson.size);
      game.cells.set([...lesson.board.join('')].map(ch => ({ B: R.BLACK, W: R.WHITE, '.': R.EMPTY })[ch]));
      game.turn = lesson.turn;
      game.stonesLeft = lesson.stonesLeft;
      R.refreshInside(game);
      game.posSeen = [R.posKey(game)];
    }

    el('stageNum').textContent = `第 ${index + 1} / ${lessons.length} 关`;
    el('stageTag').textContent = lesson.tag;
    el('lesson-title').textContent = lesson.name;
    el('instruction').textContent = lesson.instruction;
    el('conceptBox').textContent = lesson.concept;
    el('feedback').className = '';
    el('feedback').textContent = '请点击棋盘空位落子尝试。';
    el('next').disabled = !cleared.has(lesson.id);
    el('next').hidden = index === lessons.length - 1;
    el('btnHint').textContent = '显示提示';
    updateProgress();
    draw();
  }

  function play(point) {
    if (completed) return;
    const lesson = lessons[index];
    if (lesson.history && !koPreview && point !== lesson.koPoint) {
      el('feedback').className = 'fb-err';
      el('feedback').textContent = '请先试下第 6 行第 3 列。点「显示提示」可找到劫口。';
      return;
    }
    if (lesson.canTry && !lesson.canTry(point)) {
      el('feedback').className = 'fb-err';
      el('feedback').textContent = '请补红圈黑子正下方的空点。也可以点「显示提示」。';
      return;
    }
    const next = R.cloneGame(game);
    const result = R.play(next, point);

    if (!result.ok) {
      el('feedback').className = 'fb-err';
      if (lesson.history && result.superko) {
        const trial = R.cloneGame(game);
        if (R.play(trial, point, {superko:false}).ok) {
          const match = koFrames.findIndex(frame => R.posKey(frame) === R.posKey(trial));
          if (match >= 0) {
            koPreview = trial;
            el('koHistorySelect').value = String(match);
            drawKoHistory();
            draw();
            el('feedback').textContent = '超级劫禁着。对照两张小棋盘后，再在主棋盘的其他空点走一手。';
            return;
          }
        }
      }
      el('feedback').textContent = lesson.onIllegal
        ? lesson.onIllegal(result.reason || result.why, point)
        : (result.reason === 'forbidden' ? '该点是对方的正交密封禁着区，无法落子。' : '这一步不合法，换个位置再试试。');
      return;
    }

    if (Sound) {
      if (result.captured.length > 0 && Sound.playCapture) Sound.playCapture();
      else if (Sound.playStone) Sound.playStone();
    }

    next.last = point;
    // 如果达成通关目标
    if (lesson.done(result, next, point)) {
      game = next;
      completed = true;
      cleared.add(lesson.id);
      saveCleared(cleared);
      el('feedback').className = 'fb-ok';
      el('feedback').textContent = lesson.success;
      el('next').disabled = false;
      updateProgress();
      draw();
      return;
    }

    // 多子关卡（如每回合 2 子）：若本回合还剩子数且仍归玩家，允许继续落第 2 子！
    if (next.turn === lesson.turn && next.stonesLeft > 0 && !next.over) {
      game = next;
      el('feedback').className = '';
      el('feedback').textContent = lesson.stepFeedback
        ? lesson.stepFeedback(result, next)
        : `已落第 1 子，本回合还剩 ${next.stonesLeft} 子，请继续落子完成目标！`;
      draw();
      return;
    }

    el('feedback').className = 'fb-err';
    el('feedback').textContent = '这一步还没有达成目标，试试换个落点（或点「显示提示」查看金圈位置）。';
  }

  el('btnHint').onclick = () => {
    showHint = !showHint;
    el('btnHint').textContent = showHint ? '隐藏提示' : '显示提示';
    draw();
  };
  el('reset').onclick = () => load(index);
  el('koHistorySelect').onchange = drawKoHistory;
  el('next').onclick = () => { if (index + 1 < lessons.length) load(index + 1); };
  load(0);
}());
