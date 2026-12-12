/* ============================================================
 * 围环 · 账号、Elo 等级分、天梯 AI 战绩、排行榜与防作弊锁
 *
 * 安全与隐私原则：
 *   1. 注册只需：全局唯一昵称（1~16 字）+ 必选密码（至少 6 位）
 *   2. 密码使用加盐 SHA-256 哈希存储，绝不保存明文密码
 *   3. 昵称全局唯一（不区分大小写），不能注册已有名字
 *   4. 登录及切换账号必须校验密码
 *   5. 任何对外场景（排行榜、好友房、天梯匹配、好友列表）只暴露
 *      公开字段 { id, name, elo, peakElo, ranked }，绝不暴露密码哈希
 * ============================================================ */
(function (root) {
  'use strict';

  var STORE_KEY = 'rings.accounts.v2';
  var LEGACY_KEY = 'rings.accounts.v1';
  var LOCK_KEY = 'rings.active_pvp_lock.v1';
  var DEFAULT_ELO = 1200;
  var LADDER_URL = (typeof window !== 'undefined' && window.RINGS_LADDER_URL) ||
    (typeof location !== 'undefined' && /^(www\.weihuan123\.com|xh00018\.github\.io)$/.test(location.hostname)
      ? 'https://weihuan123.com/api/ladder' : '/api/ladder');

  function randomHex(bytesLen) {
    var arr = new Uint8Array(bytesLen);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(arr);
    else for (var i = 0; i < bytesLen; i++) arr[i] = Math.floor(Math.random() * 256);
    return Array.from(arr, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  async function hashPassword(password, salt) {
    var text = String(salt) + ':' + String(password) + ':rings-v2';
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
      var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    }
    var h = 2166136261;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return 'fnv_' + h.toString(16).padStart(8, '0');
  }

  function loadStore() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        var data = JSON.parse(raw);
        if (data && typeof data === 'object' && Array.isArray(data.accounts)) {
          if (!Array.isArray(data.peers)) data.peers = [];
          if (!data.tierAiStats || typeof data.tierAiStats !== 'object') data.tierAiStats = {};
          return data;
        }
      }
      var oldRaw = localStorage.getItem(LEGACY_KEY);
      if (oldRaw) {
        var oldData = JSON.parse(oldRaw);
        return { currentId: null, accounts: [], peers: Array.isArray(oldData.peers) ? oldData.peers : [], tierAiStats: {} };
      }
    } catch (_) {}
    return { currentId: null, accounts: [], peers: [], tierAiStats: {} };
  }

  function saveStore(store) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (_) {}
    syncLadder().catch(() => {});
    try {
      window.dispatchEvent(new CustomEvent('rings-account-changed'));
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'rings-account-changed' }, '*');
      }
    } catch (_) {}
  }

  var ladderQueue = Promise.resolve();
  var acknowledged = new Map();
  function syncLadder() {
    if (typeof window === 'undefined' || !/^https?:$/.test(location.protocol)) return Promise.resolve();
    ladderQueue = ladderQueue.catch(() => {}).then(async function () {
      var firstErr = null;
      var uploaded = 0;
      for (const a of loadStore().accounts) {
        if (!a || !/^u_[a-z0-9]+_[a-f0-9]{6}$/.test(String(a.id || ''))) continue;
        const elo = Math.max(100, Math.round(Number(a.elo) || DEFAULT_ELO));
        const peakElo = Math.max(elo, Math.round(Number(a.peakElo) || elo));
        const r = a.ranked || {};
        const wins = Math.max(0, Math.round(Number(r.wins) || 0));
        const losses = Math.max(0, Math.round(Number(r.losses) || 0));
        const draws = Math.max(0, Math.round(Number(r.draws) || 0));
        const profile = {
          id: a.id,
          name: String(a.name || '').trim().slice(0, 16) || '棋手',
          elo: elo,
          peakElo: peakElo,
          ranked: { wins: wins, losses: losses, draws: draws, games: wins + losses + draws },
          revision: Math.max(0, Math.round(Number(a.ladderRevision) || 0))
        };
        const body = JSON.stringify(profile);
        if (acknowledged.get(a.id) === body) continue;
        const key = 'rings.ladder.owner.' + a.id;
        let secret = localStorage.getItem(key);
        if (!secret) { secret = randomHex(32); localStorage.setItem(key, secret); }
        try {
          const reply = await fetch(LADDER_URL, {method:'PUT', headers:{'Content-Type':'application/json',
            Authorization:'Bearer ' + secret}, body, signal:AbortSignal.timeout(8000)});
          if (!reply.ok) throw new Error('同步失败 ' + reply.status);
          acknowledged.set(a.id, body);
          uploaded++;
        } catch (err) {
          if (!firstErr) firstErr = err;
        }
      }
      if (firstErr) throw firstErr;
      return uploaded;
    });
    return ladderQueue;
  }

  // 严格公开资料投影：彻底剔除 passwordHash / passwordSalt
  function publicProfile(acc, isSelf) {
    if (!acc) return null;
    return {
      id: acc.id,
      name: acc.name,
      elo: acc.elo,
      peakElo: acc.peakElo || acc.elo,
      ranked: acc.ranked ? Object.assign({}, acc.ranked) : { wins: 0, losses: 0, draws: 0, games: 0 },
      casual: acc.casual ? Object.assign({}, acc.casual) : { wins: 0, losses: 0, draws: 0, games: 0 },
      history: isSelf && Array.isArray(acc.history) ? acc.history.slice() : [],
      createdAt: isSelf ? acc.createdAt : undefined,
      isSelf: Boolean(isSelf)
    };
  }

  function rankTitle(elo) {
    if (elo >= 1900) return { name: '传世棋圣', color: '#ffcf6e' };
    if (elo >= 1700) return { name: '闭环宗师', color: '#c792ff' };
    if (elo >= 1500) return { name: '围环大师', color: '#58d6ff' };
    if (elo >= 1350) return { name: '进阶棋士', color: '#58ce98' };
    if (elo >= 1150) return { name: '新锐棋手', color: '#e5b168' };
    return { name: '初入围环', color: '#9aa4b4' };
  }

  function calcEloDelta(myElo, oppElo, score, rankedGames) {
    var k = (rankedGames || 0) < 30 ? 32 : 24;
    var expected = 1 / (1 + Math.pow(10, (oppElo - myElo) / 400));
    return Math.round(k * (score - expected));
  }

  // 注册：唯一昵称 + 必选密码(>=6位)
  async function register(opts) {
    var name = String((opts && opts.name) || '').trim();
    var password = String((opts && opts.password) || '');
    var confirmPassword = opts && opts.confirmPassword != null ? String(opts.confirmPassword) : password;

    if (!name || name.length > 16) return { ok: false, error: '请输入 1~16 字的棋手昵称。' };
    if (password.length < 6 || password.length > 32) return { ok: false, error: '密码为必填项，长度需为 6~32 位。' };
    if (password !== confirmPassword) return { ok: false, error: '两次输入的密码不一致。' };

    var st = loadStore();
    for (var i = 0; i < st.accounts.length; i++) {
      if (st.accounts[i].name.toLowerCase() === name.toLowerCase()) {
        return { ok: false, error: '该名字已被注册，不能重复使用已有名字！' };
      }
    }

    var salt = randomHex(12);
    var passHash = await hashPassword(password, salt);
    var acc = {
      id: 'u_' + Date.now().toString(36) + '_' + randomHex(3),
      name: name,
      passwordSalt: salt,
      passwordHash: passHash,
      createdAt: new Date().toISOString(),
      elo: DEFAULT_ELO,
      peakElo: DEFAULT_ELO,
      ranked: { wins: 0, losses: 0, draws: 0, games: 0 },
      casual: { wins: 0, losses: 0, draws: 0, games: 0 },
      history: []
    };
    st.accounts.push(acc);
    st.currentId = acc.id;
    saveStore(st);
    return { ok: true, account: publicProfile(acc, true) };
  }

  // 昵称 + 必选密码登录
  async function loginWithPassword(identifier, password) {
    var key = String(identifier || '').trim();
    var pass = String(password || '');
    if (!key) return { ok: false, error: '请输入棋手昵称。' };
    if (!pass) return { ok: false, error: '请输入登录密码。' };

    var st = loadStore();
    var target = null;
    for (var i = 0; i < st.accounts.length; i++) {
      var a = st.accounts[i];
      if (a.name.toLowerCase() === key.toLowerCase() || a.id === key) {
        target = a;
        break;
      }
    }
    if (!target) return { ok: false, error: '该昵称尚未注册。' };
    if (!target.passwordHash || !target.passwordSalt) {
      return { ok: false, error: '账号凭证异常，请重新注册。' };
    }
    var h = await hashPassword(pass, target.passwordSalt);
    if (h !== target.passwordHash) return { ok: false, error: '密码错误。' };

    st.currentId = target.id;
    saveStore(st);
    return { ok: true, account: publicProfile(target, true) };
  }

  function logout() {
    var st = loadStore();
    st.currentId = null;
    saveStore(st);
  }

  function renameCurrent(newName) {
    var clean = String(newName || '').trim().slice(0, 16);
    if (!clean) return { ok: false, error: '昵称不能为空。' };
    var st = loadStore();
    var cur = null;
    for (var i = 0; i < st.accounts.length; i++) {
      if (st.accounts[i].id === st.currentId) cur = st.accounts[i];
      else if (st.accounts[i].name.toLowerCase() === clean.toLowerCase()) {
        return { ok: false, error: '该名字已被注册，请换一个昵称。' };
      }
    }
    if (!cur) return { ok: false, error: '请先登录账号。' };
    cur.ladderRevision = Math.max(Date.now(), (cur.ladderRevision || 0) + 1);
    cur.name = clean;
    saveStore(st);
    return { ok: true, account: publicProfile(cur, true) };
  }

  function listAccounts() {
    var st = loadStore();
    return st.accounts.map(function (a) { return publicProfile(a, a.id === st.currentId); });
  }

  function getCurrent() {
    var st = loadStore();
    if (!st.currentId) return null;
    for (var i = 0; i < st.accounts.length; i++) {
      if (st.accounts[i].id === st.currentId) return publicProfile(st.accounts[i], true);
    }
    return null;
  }

  function recordRankedResult(opts) {
    var st = loadStore();
    var cur = null;
    for (var i = 0; i < st.accounts.length; i++) {
      if (st.accounts[i].id === st.currentId) { cur = st.accounts[i]; break; }
    }
    if (!cur) return null;
    var score = opts.result === 'win' ? 1 : (opts.result === 'draw' ? 0.5 : 0);
    var oppElo = Number(opts.oppElo) || DEFAULT_ELO;
    var delta = calcEloDelta(cur.elo, oppElo, score, cur.ranked.games);
    var before = cur.elo;
    cur.elo = Math.max(100, cur.elo + delta);
    if (cur.elo > cur.peakElo) cur.peakElo = cur.elo;
    cur.ladderRevision = Math.max(Date.now(), (cur.ladderRevision || 0) + 1);
    cur.ranked.games++;
    if (opts.result === 'win') cur.ranked.wins++;
    else if (opts.result === 'draw') cur.ranked.draws++;
    else cur.ranked.losses++;
    cur.history.unshift({
      at: new Date().toISOString(),
      mode: opts.mode || 'ranked-ai',
      tierId: opts.tierId || null,
      opponent: opts.opponent || '对手',
      oppElo: oppElo,
      result: opts.result,
      reason: opts.reason || '',
      delta: delta,
      eloBefore: before,
      eloAfter: cur.elo
    });
    if (cur.history.length > 100) cur.history.length = 100;

    if ((opts.mode || 'ranked-ai') === 'ranked-ai' && opts.tierId) {
      var tid = opts.tierId;
      if (!st.tierAiStats[tid]) st.tierAiStats[tid] = { games: 0, aiWins: 0, aiLosses: 0, draws: 0 };
      var ts = st.tierAiStats[tid];
      ts.games++;
      if (opts.result === 'loss') ts.aiWins++;
      else if (opts.result === 'win') ts.aiLosses++;
      else ts.draws++;

      if (!cur.tierVs || typeof cur.tierVs !== 'object') cur.tierVs = {};
      if (!cur.tierVs[tid]) cur.tierVs[tid] = { games: 0, wins: 0, losses: 0, draws: 0, recent: [] };
      var tv = cur.tierVs[tid];
      tv.games++;
      if (opts.result === 'win') tv.wins++;
      else if (opts.result === 'loss') tv.losses++;
      else tv.draws++;
      tv.recent.unshift(opts.result);
      if (tv.recent.length > 20) tv.recent.length = 20;
    }
    saveStore(st);
    return { delta: delta, eloBefore: before, eloAfter: cur.elo, account: publicProfile(cur, true) };
  }

  function getTierAIStats(tierId) {
    var st = loadStore();
    var all = (st.tierAiStats && st.tierAiStats[tierId]) || { games: 0, aiWins: 0, aiLosses: 0, draws: 0 };
    var allAiWr = all.games > 0 ? ((all.aiWins + 0.5 * all.draws) / all.games) : null;

    var cur = null;
    for (var i = 0; i < st.accounts.length; i++) {
      if (st.accounts[i].id === st.currentId) { cur = st.accounts[i]; break; }
    }
    var my = (cur && cur.tierVs && cur.tierVs[tierId]) || { games: 0, wins: 0, losses: 0, draws: 0, recent: [] };
    var myWr = my.games > 0 ? ((my.wins + 0.5 * my.draws) / my.games) : null;
    var rec = Array.isArray(my.recent) ? my.recent.slice(0, 20) : [];
    var rScore = 0;
    for (var k = 0; k < rec.length; k++) rScore += (rec[k] === 'win' ? 1 : (rec[k] === 'draw' ? 0.5 : 0));
    var myRecent20Wr = rec.length > 0 ? (rScore / rec.length) : null;

    return {
      tierId: tierId,
      allGames: all.games,
      aiWins: all.aiWins,
      aiLosses: all.aiLosses,
      aiDraws: all.draws,
      aiWinRate: allAiWr,
      myGames: my.games,
      myWins: my.wins,
      myLosses: my.losses,
      myDraws: my.draws,
      myWinRate: myWr,
      myRecentCount: rec.length,
      myRecent20WinRate: myRecent20Wr
    };
  }

  function recordCasualResult(result) {
    var st = loadStore();
    var cur = null;
    for (var i = 0; i < st.accounts.length; i++) {
      if (st.accounts[i].id === st.currentId) { cur = st.accounts[i]; break; }
    }
    if (!cur) return null;
    cur.casual.games++;
    if (result === 'win') cur.casual.wins++;
    else if (result === 'draw') cur.casual.draws++;
    else cur.casual.losses++;
    saveStore(st);
    return publicProfile(cur, true);
  }

  function upsertPeerProfile(peer) {
    if (!peer || !peer.name) return;
    var st = loadStore();
    var id = peer.id || ('peer_' + peer.name);
    for (var j = 0; j < st.accounts.length; j++) {
      if (st.accounts[j].id === id) return;
    }
    var found = null;
    for (var i = 0; i < st.peers.length; i++) {
      if (st.peers[i].id === id) { found = st.peers[i]; break; }
    }
    var entry = {
      id: id,
      name: String(peer.name).slice(0, 16),
      elo: Number(peer.elo) || DEFAULT_ELO,
      peakElo: Math.max(Number(peer.peakElo) || 0, Number(peer.elo) || DEFAULT_ELO),
      ranked: peer.ranked || { wins: 0, losses: 0, draws: 0, games: 0 },
      isPeer: true,
      seenAt: new Date().toISOString()
    };
    if (found) Object.assign(found, entry);
    else st.peers.push(entry);
    if (st.peers.length > 200) st.peers.length = 200;
    saveStore(st);
  }

  function getLeaderboard() {
    var st = loadStore();
    var all = st.accounts.map(function (a) {
      return {
        id: a.id, name: a.name, elo: a.elo, peakElo: a.peakElo,
        ranked: Object.assign({}, a.ranked), isSelf: a.id === st.currentId, isLocal: true
      };
    }).concat(st.peers.map(function (p) {
      return {
        id: p.id, name: p.name, elo: p.elo, peakElo: p.peakElo,
        ranked: Object.assign({}, p.ranked), isSelf: false, isLocal: false
      };
    }));
    all.sort(function (a, b) {
      if (b.elo !== a.elo) return b.elo - a.elo;
      return (b.ranked ? b.ranked.wins : 0) - (a.ranked ? a.ranked.wins : 0);
    });
    return all;
  }

  function setMatchLock(info) {
    try {
      if (!info) localStorage.removeItem(LOCK_KEY);
      else localStorage.setItem(LOCK_KEY, JSON.stringify({
        roomId: info.roomId || '',
        side: info.side || 0,
        mode: info.mode || '',
        updatedAt: Date.now()
      }));
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'rings-match-lock', lock: info || null }, '*');
      }
    } catch (_) {}
  }

  function getMatchLock() {
    try {
      var raw = localStorage.getItem(LOCK_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || !data.updatedAt) return null;
      if (Date.now() - data.updatedAt > 14000) {
        localStorage.removeItem(LOCK_KEY);
        return null;
      }
      return data;
    } catch (_) { return null; }
  }

  var api = {
    DEFAULT_ELO: DEFAULT_ELO,
    rankTitle: rankTitle,
    calcEloDelta: calcEloDelta,
    register: register,
    loginWithPassword: loginWithPassword,
    logout: logout,
    renameCurrent: renameCurrent,
    listAccounts: listAccounts,
    getCurrent: getCurrent,
    recordRankedResult: recordRankedResult,
    getTierAIStats: getTierAIStats,
    recordCasualResult: recordCasualResult,
    upsertPeerProfile: upsertPeerProfile,
    getLeaderboard: getLeaderboard,
    ladderUrl: LADDER_URL,
    syncLadder: syncLadder,
    setMatchLock: setMatchLock,
    getMatchLock: getMatchLock
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RingsAccounts = api;
  if (typeof window !== 'undefined') {
    syncLadder().catch(() => {});
    window.addEventListener('online', function () { syncLadder().catch(() => {}); });
  }
}(typeof window !== 'undefined' ? window : globalThis));
