/* ============================================================
 * 围环 · 好友、在线状态、私聊与对局邀请引擎
 *
 * - 支持跨网 MQTT 实时推送（好友请求 / 同意拒绝 / 在线心跳 / 1v1 私聊 / 一键约战）
 * - 同时在 localStorage 按账号分箱持久化，单机切换多账号也可完整互通测试
 * - 严守隐私：所有广播与存储只包含公开资料 { id, name, elo, peakElo, ranked }
 * ============================================================ */
(function (root) {
  'use strict';

  var SOCIAL_KEY = 'rings.social.v1';
  var BROKER = 'wss://broker.emqx.io:8084/mqtt';
  var PRESENCE_TOPIC = 'rings-social/v1/presence';
  var INBOX_PREFIX = 'rings-social/v1/inbox/';

  var client = null;
  var connectedAccId = null;
  var presenceTimer = null;
  var onlineMap = new Map(); // accountId -> { id, name, elo, peakElo, ranked, status, lastSeen }
  var listeners = new Set();

  function Accounts() { return root.RingsAccounts || null; }

  function loadSocial() {
    try {
      var raw = localStorage.getItem(SOCIAL_KEY);
      if (raw) {
        var d = JSON.parse(raw);
        if (d && typeof d === 'object') {
          if (!d.users) d.users = {};
          if (!d.chats) d.chats = {};
          return d;
        }
      }
    } catch (_) {}
    return { users: {}, chats: {} };
  }

  function ensureUserBox(store, accId) {
    if (!store.users[accId]) {
      store.users[accId] = {
        friends: [],      // [{ id, name, elo, peakElo, ranked, addedAt }]
        incoming: [],     // [{ fromId, fromName, fromElo, sentAt }]
        outgoing: [],     // [{ toId, toName, sentAt }]
        invites: [],      // [{ id, fromId, fromName, fromElo, room, sentAt }]
        unreadDm: {}      // peerId -> count
      };
    }
    return store.users[accId];
  }

  function chatKey(idA, idB) {
    return idA < idB ? (idA + '__' + idB) : (idB + '__' + idA);
  }

  function saveSocial(store) {
    try { localStorage.setItem(SOCIAL_KEY, JSON.stringify(store)); } catch (_) {}
    emitChange();
  }

  function emitChange() {
    listeners.forEach(function (fn) { try { fn(); } catch (_) {} });
    try {
      window.dispatchEvent(new CustomEvent('rings-social-changed'));
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'rings-social-changed' }, '*');
      }
    } catch (_) {}
  }

  function onChange(fn) {
    listeners.add(fn);
    return function () { listeners.delete(fn); };
  }

  function me() {
    var A = Accounts();
    return A ? A.getCurrent() : null;
  }

  function myPublic() {
    var cur = me();
    if (!cur) return null;
    return {
      id: cur.id,
      name: cur.name,
      elo: cur.elo,
      peakElo: cur.peakElo || cur.elo,
      ranked: cur.ranked || { wins: 0, losses: 0, draws: 0, games: 0 }
    };
  }

  function publish(topic, obj) {
    if (!client || !client.connected) return;
    try { client.publish(topic, JSON.stringify(obj), { qos: 0 }); } catch (_) {}
  }

  function sendInbox(targetId, payload) {
    if (!targetId) return;
    publish(INBOX_PREFIX + targetId, payload);
  }

  // 查找公开用户（按 ID 或昵称，搜索顺序：本机账号库 -> 排行榜对手 -> 实时在线表）
  function findPublicPlayer(query) {
    var q = String(query || '').trim();
    if (!q) return null;
    var qLow = q.toLowerCase();
    var A = Accounts();
    if (A) {
      var list = A.getLeaderboard();
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === q || list[i].name.toLowerCase() === qLow) {
          return {
            id: list[i].id, name: list[i].name, elo: list[i].elo,
            peakElo: list[i].peakElo || list[i].elo,
            ranked: list[i].ranked || { wins: 0, losses: 0, draws: 0, games: 0 }
          };
        }
      }
    }
    for (var entry of onlineMap.values()) {
      if (entry.id === q || entry.name.toLowerCase() === qLow) return Object.assign({}, entry);
    }
    return null;
  }

  function isFriend(peerId) {
    var cur = me();
    if (!cur || !peerId) return false;
    var st = loadSocial();
    var box = ensureUserBox(st, cur.id);
    return box.friends.some(function (f) { return f.id === peerId; });
  }

  function getStatus(peerId) {
    var cur = me();
    if (cur && peerId === cur.id) return 'online';
    var rec = onlineMap.get(peerId);
    if (!rec) return 'offline';
    if (Date.now() - rec.lastSeen > 18000) return 'offline';
    return rec.status || 'online';
  }

  function listOnlinePlayers() {
    var now = Date.now();
    var out = [];
    for (var rec of onlineMap.values()) {
      if (now - rec.lastSeen <= 18000) out.push(Object.assign({}, rec));
    }
    return out;
  }

  function getMyState() {
    var cur = me();
    if (!cur) return { friends: [], incoming: [], outgoing: [], invites: [], unreadDm: {}, totalUnread: 0 };
    var st = loadSocial();
    var box = ensureUserBox(st, cur.id);
    // 清理超过 10 分钟的过期对局邀请
    var now = Date.now();
    box.invites = box.invites.filter(function (inv) { return now - inv.sentAt < 600000; });
    var dmSum = 0;
    Object.keys(box.unreadDm).forEach(function (k) { dmSum += (box.unreadDm[k] || 0); });
    return {
      friends: box.friends.map(function (f) {
        var live = onlineMap.get(f.id);
        var pub = findPublicPlayer(f.id);
        return {
          id: f.id,
          name: (live && live.name) || (pub && pub.name) || f.name,
          elo: (live && live.elo) || (pub && pub.elo) || f.elo || 1200,
          peakElo: (live && live.peakElo) || (pub && pub.peakElo) || f.peakElo || 1200,
          ranked: (live && live.ranked) || (pub && pub.ranked) || f.ranked || { wins: 0, losses: 0, draws: 0, games: 0 },
          status: getStatus(f.id),
          unread: box.unreadDm[f.id] || 0
        };
      }),
      incoming: box.incoming.slice(),
      outgoing: box.outgoing.slice(),
      invites: box.invites.slice(),
      unreadDm: Object.assign({}, box.unreadDm),
      totalUnread: box.incoming.length + box.invites.length + dmSum
    };
  }

  // 发送好友请求
  function sendFriendRequest(targetNameOrId) {
    var mine = myPublic();
    if (!mine) return { ok: false, error: '请先注册并登录账号。' };
    var target = findPublicPlayer(targetNameOrId);
    if (!target) return { ok: false, error: '未找到该棋手（需为已在本机或在线见过的昵称/ID）。' };
    if (target.id === mine.id) return { ok: false, error: '不能添加自己为好友。' };

    var st = loadSocial();
    var myBox = ensureUserBox(st, mine.id);
    if (myBox.friends.some(function (f) { return f.id === target.id; })) {
      return { ok: false, error: '对方已经是你的好友了。' };
    }
    if (myBox.outgoing.some(function (o) { return o.toId === target.id; })) {
      return { ok: false, error: '已向对方发送过好友请求，请等待回复。' };
    }

    var now = Date.now();
    myBox.outgoing.push({ toId: target.id, toName: target.name, sentAt: now });

    // 同步写入目标本机收件箱（单机多账号即时可见）+ MQTT 跨网实时推送
    var targetBox = ensureUserBox(st, target.id);
    if (!targetBox.incoming.some(function (r) { return r.fromId === mine.id; })) {
      targetBox.incoming.push({ fromId: mine.id, fromName: mine.name, fromElo: mine.elo, sentAt: now });
    }
    saveSocial(st);
    sendInbox(target.id, { type: 'friend-req', from: mine, sentAt: now });
    return { ok: true, target: target };
  }

  // 接受 / 拒绝好友请求
  function respondFriendRequest(fromId, accept) {
    var mine = myPublic();
    if (!mine) return { ok: false, error: '请先登录账号。' };
    var st = loadSocial();
    var myBox = ensureUserBox(st, mine.id);
    var reqIdx = myBox.incoming.findIndex(function (r) { return r.fromId === fromId; });
    if (reqIdx < 0) return { ok: false, error: '该好友请求已不存在。' };
    var req = myBox.incoming.splice(reqIdx, 1)[0];

    var otherBox = ensureUserBox(st, fromId);
    otherBox.outgoing = otherBox.outgoing.filter(function (o) { return o.toId !== mine.id; });

    if (accept) {
      var pubOther = findPublicPlayer(fromId) || { id: fromId, name: req.fromName, elo: req.fromElo || 1200, peakElo: req.fromElo || 1200, ranked: { wins: 0, losses: 0, draws: 0, games: 0 } };
      if (!myBox.friends.some(function (f) { return f.id === fromId; })) {
        myBox.friends.push(Object.assign({}, pubOther, { addedAt: Date.now() }));
      }
      if (!otherBox.friends.some(function (f) { return f.id === mine.id; })) {
        otherBox.friends.push(Object.assign({}, mine, { addedAt: Date.now() }));
      }
    }
    saveSocial(st);
    sendInbox(fromId, { type: 'friend-resp', from: mine, accepted: Boolean(accept), sentAt: Date.now() });
    return { ok: true };
  }

  function removeFriend(peerId) {
    var cur = me();
    if (!cur) return;
    var st = loadSocial();
    var myBox = ensureUserBox(st, cur.id);
    myBox.friends = myBox.friends.filter(function (f) { return f.id !== peerId; });
    var otherBox = ensureUserBox(st, peerId);
    otherBox.friends = otherBox.friends.filter(function (f) { return f.id !== cur.id; });
    saveSocial(st);
    sendInbox(peerId, { type: 'friend-remove', fromId: cur.id });
  }

  // ==================== 1v1 好友私聊 ====================
  function getMessages(peerId) {
    var cur = me();
    if (!cur || !peerId) return [];
    var st = loadSocial();
    return (st.chats[chatKey(cur.id, peerId)] || []).slice();
  }

  function markRead(peerId) {
    var cur = me();
    if (!cur || !peerId) return;
    var st = loadSocial();
    var myBox = ensureUserBox(st, cur.id);
    if (myBox.unreadDm[peerId]) {
      delete myBox.unreadDm[peerId];
      saveSocial(st);
    }
  }

  function sendMessage(peerId, text) {
    var mine = myPublic();
    if (!mine) return { ok: false, error: '请先登录。' };
    var clean = String(text || '').trim().slice(0, 300);
    if (!clean) return { ok: false, error: '消息不能为空。' };
    if (!isFriend(peerId)) return { ok: false, error: '只有好友之间才能发送私聊。' };

    var msg = {
      id: 'dm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      fromId: mine.id,
      fromName: mine.name,
      toId: peerId,
      text: clean,
      at: Date.now()
    };
    var st = loadSocial();
    var k = chatKey(mine.id, peerId);
    if (!st.chats[k]) st.chats[k] = [];
    st.chats[k].push(msg);
    if (st.chats[k].length > 200) st.chats[k] = st.chats[k].slice(-200);
    var otherBox = ensureUserBox(st, peerId);
    otherBox.unreadDm[mine.id] = (otherBox.unreadDm[mine.id] || 0) + 1;
    saveSocial(st);
    sendInbox(peerId, { type: 'dm', msg: msg });
    return { ok: true, msg: msg };
  }

  // ==================== 随时发送对局邀请 ====================
  function sendGameInvite(peerId, roomCode) {
    var mine = myPublic();
    if (!mine) return { ok: false, error: '请先登录。' };
    var room = roomCode || (root.RingsRelay ? root.RingsRelay.randomRoom() : '');
    if (!room) return { ok: false, error: '无法生成房间码。' };
    var inv = {
      id: 'inv_' + Date.now().toString(36),
      fromId: mine.id,
      fromName: mine.name,
      fromElo: mine.elo,
      room: room,
      sentAt: Date.now()
    };
    var st = loadSocial();
    var otherBox = ensureUserBox(st, peerId);
    otherBox.invites = otherBox.invites.filter(function (x) { return x.fromId !== mine.id; });
    otherBox.invites.push(inv);
    saveSocial(st);
    sendInbox(peerId, { type: 'game-invite', invite: inv });
    return { ok: true, invite: inv };
  }

  function dismissInvite(invId) {
    var cur = me();
    if (!cur) return;
    var st = loadSocial();
    var myBox = ensureUserBox(st, cur.id);
    myBox.invites = myBox.invites.filter(function (x) { return x.id !== invId; });
    saveSocial(st);
  }

  // ==================== MQTT 实时连接与收件箱处理 ====================
  function handleIncoming(topic, rawBuf) {
    var cur = me();
    if (!cur) return;
    var data;
    try { data = JSON.parse(new TextDecoder().decode(rawBuf)); } catch (_) { return; }
    if (!data || typeof data !== 'object') return;

    if (topic === PRESENCE_TOPIC) {
      if (!data.id || data.id === cur.id) return;
      onlineMap.set(data.id, {
        id: data.id,
        name: String(data.name || '棋手').slice(0, 16),
        elo: Number(data.elo) || 1200,
        peakElo: Number(data.peakElo) || Number(data.elo) || 1200,
        ranked: data.ranked || { wins: 0, losses: 0, draws: 0, games: 0 },
        status: data.status || 'online',
        lastSeen: Date.now()
      });
      var A = Accounts();
      if (A) A.upsertPeerProfile(onlineMap.get(data.id));
      emitChange();
      return;
    }

    if (topic === INBOX_PREFIX + cur.id) {
      var st = loadSocial();
      var myBox = ensureUserBox(st, cur.id);
      if (data.type === 'friend-req' && data.from && data.from.id !== cur.id) {
        if (!myBox.friends.some(function (f) { return f.id === data.from.id; })
            && !myBox.incoming.some(function (r) { return r.fromId === data.from.id; })) {
          myBox.incoming.push({ fromId: data.from.id, fromName: data.from.name, fromElo: data.from.elo || 1200, sentAt: data.sentAt || Date.now() });
          if (Accounts()) Accounts().upsertPeerProfile(data.from);
          saveSocial(st);
        }
      } else if (data.type === 'friend-resp' && data.from) {
        myBox.outgoing = myBox.outgoing.filter(function (o) { return o.toId !== data.from.id; });
        if (data.accepted && !myBox.friends.some(function (f) { return f.id === data.from.id; })) {
          myBox.friends.push(Object.assign({}, data.from, { addedAt: Date.now() }));
        }
        saveSocial(st);
      } else if (data.type === 'friend-remove' && data.fromId) {
        myBox.friends = myBox.friends.filter(function (f) { return f.id !== data.fromId; });
        saveSocial(st);
      } else if (data.type === 'dm' && data.msg && data.msg.fromId !== cur.id) {
        var k = chatKey(cur.id, data.msg.fromId);
        if (!st.chats[k]) st.chats[k] = [];
        if (!st.chats[k].some(function (m) { return m.id === data.msg.id; })) {
          st.chats[k].push(data.msg);
          if (st.chats[k].length > 200) st.chats[k] = st.chats[k].slice(-200);
          myBox.unreadDm[data.msg.fromId] = (myBox.unreadDm[data.msg.fromId] || 0) + 1;
          saveSocial(st);
        }
      } else if (data.type === 'game-invite' && data.invite && data.invite.fromId !== cur.id) {
        myBox.invites = myBox.invites.filter(function (x) { return x.fromId !== data.invite.fromId; });
        myBox.invites.push(data.invite);
        saveSocial(st);
      }
    }
  }

  function broadcastPresence() {
    var pub = myPublic();
    if (!pub) return;
    var A = Accounts();
    var locked = A && A.getMatchLock();
    publish(PRESENCE_TOPIC, Object.assign({}, pub, {
      status: locked ? 'in-match' : 'online',
      ts: Date.now()
    }));
  }

  function disconnect() {
    clearInterval(presenceTimer);
    presenceTimer = null;
    if (client) {
      try { client.end(true); } catch (_) {}
      client = null;
    }
    connectedAccId = null;
  }

  function ensureConnected() {
    var cur = me();
    if (!cur) { disconnect(); return; }
    if (connectedAccId === cur.id && client) return;
    disconnect();
    if (typeof root.mqtt === 'undefined') return;
    connectedAccId = cur.id;
    try {
      client = root.mqtt.connect(BROKER, {
        clientId: 'rings_soc_' + cur.id + '_' + Math.random().toString(36).slice(2, 6),
        reconnectPeriod: 5000,
        connectTimeout: 9000
      });
      client.on('connect', function () {
        if (!client) return;
        client.subscribe(PRESENCE_TOPIC, { qos: 0 });
        client.subscribe(INBOX_PREFIX + cur.id, { qos: 0 });
        broadcastPresence();
      });
      client.on('message', handleIncoming);
      presenceTimer = setInterval(broadcastPresence, 6000);
    } catch (_) {}
  }

  window.addEventListener('rings-account-changed', function () { ensureConnected(); emitChange(); });
  window.addEventListener('storage', function (ev) {
    if (ev.key === SOCIAL_KEY) emitChange();
    if (ev.key === 'rings.accounts.v2') { ensureConnected(); emitChange(); }
  });

  var api = {
    ensureConnected: ensureConnected,
    disconnect: disconnect,
    onChange: onChange,
    findPublicPlayer: findPublicPlayer,
    isFriend: isFriend,
    getStatus: getStatus,
    listOnlinePlayers: listOnlinePlayers,
    getMyState: getMyState,
    sendFriendRequest: sendFriendRequest,
    respondFriendRequest: respondFriendRequest,
    removeFriend: removeFriend,
    getMessages: getMessages,
    markRead: markRead,
    sendMessage: sendMessage,
    sendGameInvite: sendGameInvite,
    dismissInvite: dismissInvite
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RingsFriends = api;
}(typeof window !== 'undefined' ? window : globalThis));
