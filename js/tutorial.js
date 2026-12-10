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
      tag: '两种环实战',
      name: '3. 打入对手斜接软环',
      size: 7,
      turn: R.WHITE,
      stonesLeft: 1,
      instruction: '你执白棋。黑棋围出了一圈看起来很唬人的「斜接环」，但它四个角都有斜角缝隙！大胆落子打入环内中央吧！',
      concept: '斜接环不是密封领地，对手依然可以合法闯入破坏。学会区分真硬地与假软环，是中盘治孤的关键！',
      board: [
        '.......',
        '..BBB..',
        '.B...B.',
        '.B...B.',
        '.B...B.',
        '..BBB..',
        '.......'
      ],
      hints: [24],
      done: (_res, g, pt) => g.cells[pt] === R.WHITE && g.inside4[R.BLACK][pt] === 1,
      success: '打入成功！因为黑环四个转角是斜接，所以环内并非禁着区，白棋可以自由闯入反制！'
    },
    {
      id: 'no_pendant',
      tag: '闭环参与判定',
      name: '4. 拒绝挂件，合大环反杀',
      size: 7,
      turn: R.BLACK,
      stonesLeft: 1,
      instruction: '白棋闯进了你的斜接环！如果在旧环外随便贴一颗只共单点的「挂件」不会提子；请在上方正中补上关键一子，把两头接通成双连通大环提走白子！',
      concept: '单点挂件判定：新落子必须真正成为绕敌子简单环的一员才能提吃；只与旧环共用 1 个顶点的外挂子不算参与该环。',
      board: [
        '..B.B..',
        '..BBB..',
        '.B...B.',
        '.B.W.B.',
        '.B...B.',
        '..BBB..',
        '.......'
      ],
      hints: [3],
      done: ({ captured }) => captured.includes(24),
      success: '一击必杀！新子接通上方两处节点形成真正的双连通新大环，环内白子立刻全提！'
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
      name: '6. 超级劫：先走劫材改盘面',
      size: 7,
      turn: R.BLACK,
      stonesLeft: 1,
      instruction: '上方和下方形成双劫。直接点击下方左侧劫口 (第6行第3列) 会还原历史局面触发「超级劫禁着」！先试试点劫口看提示，再在右侧空处走一步「劫材」打破循环！',
      concept: '超级劫：若落子后「盘面 + 行棋方 + 本回合剩余子数」三项完全重复历史，则禁下；必须先在别处落子改变全盘指纹！',
      setup: () => {
        const g = R.createGame(7);
        const set = (r, c, v) => { g.cells[r * 7 + c] = v; };
        // 上劫 r=1..3, c=1..4；下劫 r=4..6? 放 7x7 上劫 r=1, 下劫 r=5
        [[0,2],[1,1],[2,2],[4,2],[5,1],[6,2]].forEach(([r,c]) => set(r,c,R.WHITE));
        [[0,3],[1,4],[2,3],[4,3],[5,4],[6,3]].forEach(([r,c]) => set(r,c,R.BLACK));
        // 历史记录：上下左格皆黑 (1,2) & (5,2)，轮白方剩 2 子
        set(1, 2, R.BLACK); set(5, 2, R.BLACK);
        g.turn = R.WHITE; g.stonesLeft = 2;
        R.refreshInside(g);
        const histKey = R.posKey(g);
        // 当前局面：上劫黑在 (1,2)，下劫白在 (5,3)，轮黑剩 1 子！若黑落 (5,2) 会提白 (5,3) 并精确退回 histKey！
        set(5, 2, R.EMPTY); set(5, 3, R.WHITE);
        g.turn = R.BLACK; g.stonesLeft = 1;
        R.refreshInside(g);
        g.posSeen = [histKey, R.posKey(g)];
        return g;
      },
      hints: [26, 19],
      done: (res, g, pt) => res.ok && pt !== (5 * 7 + 2),
      onIllegal: (reason, pt) => (reason === 'superko' || pt === (5 * 7 + 2))
        ? '命中超级劫禁着！落这里会让「盘面 + 轮白方 + 剩 2 子」完全重演历史。请改在右侧别处落子寻劫！'
        : '该点无法落子，请在空处落子走劫材。',
      success: '正确！在别处走劫材改变了全盘棋子分布，成功打破超级劫循环！'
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

    const hintSet = new Set(showHint && !completed ? (lesson.hints || []) : []);
    cellEls.forEach((cell, pt) => {
      const st = game.cells[pt];
      let cls = st ? ('stone-' + st) : '';
      if (game.last === pt) cls += ' last';
      if (st === R.EMPTY && game.inside8[R.BLACK][pt]) cls += ' terr-b';
      else if (st === R.EMPTY && game.inside8[R.WHITE][pt]) cls += ' terr-w';
      if (hintSet.has(pt) && st === R.EMPTY) cls += ' hint-cell';
      cell.className = cls.trim();
      cell.disabled = completed || st !== R.EMPTY;
    });
  }

  function load(number) {
    index = number;
    completed = false;
    showHint = false;
    const lesson = lessons[index];
    rebuildGrid(lesson.size);

    if (lesson.setup) {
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
    const next = R.cloneGame(game);
    const result = R.play(next, point);

    if (!result.ok) {
      el('feedback').className = 'fb-err';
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
  el('next').onclick = () => { if (index + 1 < lessons.length) load(index + 1); };
  load(0);
}());
