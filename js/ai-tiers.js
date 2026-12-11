/* ============================================================
 * 围环 · AI 难度分档统一配置（单一数据源）
 *
 * 规则：
 *   1. 每个难度档位仅切换底层神经网络权重，不干涉玩家的思考限时、
 *      限时开关、并发算力等自定义选项。
 *   2. 界面只展示 unlocked === true 的已解锁档位。
 *   3. 后续新模型训练完成后，导出 .onnx 放入 js/ 目录，并在下方 TIERS
 *      数组中追加一条 { id: 'lv2', level: 2, ..., unlocked: true }，
 *      人机对弈、AI 擂台、棋谱复盘与主界面大厅会自动同步解锁该难度。
 * ============================================================ */
(function (root) {
  'use strict';

  var TIERS = [
    {
      id: 'lv1',
      level: 1,
      name: '难度 1',
      short: '难度 1（轻搜）',
      detail: '难度 1 · 轻搜入门（80 搜索 · 1200 Elo）',
      iter: 4249,
      games: 50984,
      elo: 1200,
      rankedSims: 80,
      casualMaxSims: 80,
      temperature: 0.18,
      modelUrl: 'js/rings-4249.onnx',
      unlocked: true
    },
    {
      id: 'lv2',
      level: 2,
      name: '难度 2',
      short: '难度 2（800搜）',
      detail: '难度 2 · 4249 轮标准（800 搜索 · 1400 Elo）',
      iter: 4249,
      games: 50984,
      elo: 1400,
      rankedSims: 800,
      casualMaxSims: null,
      temperature: 0.05,
      modelUrl: 'js/rings-4249.onnx',
      unlocked: true
    }
    // ---------- 后续扩展模板（训出更强权重后按顺序追加 lv3 / lv4 / lv5 即可） ----------
    // {
    //   id: 'lv3',
    //   level: 3,
    //   name: '难度 3',
    //   short: '难度 3',
    //   detail: '难度 3 · XXXX 轮（6万局 · 800 搜索 · 1600 Elo）',
    //   iter: 5000,
    //   games: 60000,
    //   elo: 1600,
    //   rankedSims: 800,
    //   casualMaxSims: null,
    //   temperature: 0.05,
    //   modelUrl: 'js/rings-5000.onnx',
    //   unlocked: true
    // }
  ];

  function unlocked() {
    return TIERS.filter(function (t) { return t.unlocked; });
  }

  function highest() {
    var list = unlocked();
    return list[list.length - 1] || TIERS[0];
  }

  function secondHighest() {
    var list = unlocked();
    return list.length >= 2 ? list[list.length - 2] : highest();
  }

  function findById(id) {
    var list = unlocked();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  function resolveId(id) {
    if (!id || id === 'latest') return highest().id;
    var found = findById(id);
    if (found) return found.id;
    // 兼容旧版保存的 prev2329 / prev1987 / prev1042：回退到当前最低已解锁档
    var list = unlocked();
    return (list[0] || highest()).id;
  }

  function get(id) {
    return findById(resolveId(id)) || highest();
  }

  function url(id) {
    return get(id).modelUrl;
  }

  function summaryText() {
    var list = unlocked();
    if (list.length === 1) return list[0].name;
    return list[0].name + ' ~ ' + list[list.length - 1].name;
  }

  function populateSelect(selectEl, preferredId) {
    if (!selectEl) return null;
    var list = unlocked();
    var targetId = resolveId(preferredId);
    selectEl.innerHTML = '';
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      var opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.detail;
      if (t.id === targetId) opt.selected = true;
      selectEl.appendChild(opt);
    }
    selectEl.value = targetId;
    return targetId;
  }

  var api = {
    TIERS: TIERS,
    unlocked: unlocked,
    highest: highest,
    secondHighest: secondHighest,
    resolveId: resolveId,
    get: get,
    url: url,
    summaryText: summaryText,
    populateSelect: populateSelect
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RingsAITiers = api;
}(typeof window !== 'undefined' ? window : globalThis));
