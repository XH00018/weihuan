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
      short: '难度 1（100搜）',
      detail: '难度 1 · 入门（100 搜索 · 1200 Elo）',
      modelLabel: '第 4167 轮神经网络（5万局里程碑）',
      iter: 4167,
      games: 50000,
      elo: 1200,
      rankedSims: 100,
      temperature: 0.05,
      modelUrl: 'js/rings-50k.onnx',
      unlocked: true
    },
    {
      id: 'lv2',
      level: 2,
      name: '难度 2',
      short: '难度 2（280搜）',
      detail: '难度 2 · 进阶（280 搜索 · 1440 Elo）',
      modelLabel: '第 4167 轮神经网络（5万局里程碑）',
      iter: 4167,
      games: 50000,
      elo: 1440,
      rankedSims: 280,
      temperature: 0.05,
      modelUrl: 'js/rings-50k.onnx',
      unlocked: true
    },
    {
      id: 'lv3',
      level: 3,
      name: '难度 3',
      short: '难度 3（800搜）',
      detail: '难度 3 · 强手（800 搜索 · 1670 Elo）',
      modelLabel: '第 4167 轮神经网络（5万局里程碑）',
      iter: 4167,
      games: 50000,
      elo: 1670,
      rankedSims: 800,
      temperature: 0.05,
      modelUrl: 'js/rings-50k.onnx',
      unlocked: true
    }
    // ---------- 后续扩展模板（训出更强权重后按顺序追加 lv4 / lv5 即可） ----------
    // {
    //   id: 'lv4',
    //   level: 4,
    //   name: '难度 4',
    //   short: '难度 4（800搜）',
    //   detail: '难度 4 · 6万局（800 搜索 · 1800 Elo）',
    //   modelLabel: '第 5001 轮神经网络（6万局里程碑）',
    //   iter: 5001,
    //   games: 60000,
    //   elo: 1800,
    //   rankedSims: 800,
    //   temperature: 0.05,
    //   modelUrl: 'js/rings-60k.onnx',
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

  function uniqueModels() {
    var list = unlocked();
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (seen[t.modelUrl]) continue;
      seen[t.modelUrl] = true;
      out.push(t);
    }
    return out;
  }

  function populateModelSelect(selectEl, preferredId) {
    if (!selectEl) return null;
    var list = uniqueModels();
    var prefTier = preferredId ? get(preferredId) : list[list.length - 1];
    var targetId = list[0] ? list[0].id : null;
    for (var k = 0; k < list.length; k++) {
      if (prefTier && list[k].modelUrl === prefTier.modelUrl) { targetId = list[k].id; break; }
    }
    selectEl.innerHTML = '';
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      var opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.modelLabel || (t.iter + ' 轮神经网络');
      if (t.id === targetId) opt.selected = true;
      selectEl.appendChild(opt);
    }
    if (targetId) selectEl.value = targetId;
    return targetId;
  }

  var api = {
    TIERS: TIERS,
    unlocked: unlocked,
    uniqueModels: uniqueModels,
    highest: highest,
    secondHighest: secondHighest,
    resolveId: resolveId,
    get: get,
    url: url,
    summaryText: summaryText,
    populateSelect: populateSelect,
    populateModelSelect: populateModelSelect
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RingsAITiers = api;
}(typeof window !== 'undefined' ? window : globalThis));
