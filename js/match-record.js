(function () {
  'use strict';
  const R = window.RingsRules;
  const pending = new Map();
  const LIBRARY_KEY = 'rings.matches.v1';
  const USE_LOCAL_API = location.hostname === '127.0.0.1' || location.hostname === 'localhost';

  function replay(game, moves) {
    if (!Array.isArray(moves) || moves.length > 6000) throw Error('棋谱长度无效。');
    const states = [game];
    for (const point of moves) {
      if (game.over) throw Error('棋谱在终局后还有落子。');
      game = R.cloneGame(game);
      if (point === null) R.pass(game);
      else if (!Number.isInteger(point) || !R.play(game, point).ok) throw Error('棋谱含有非法着法。');
      states.push(game);
    }
    return states;
  }

  function readLocal(record) {
    if (!record || record.rules !== R.RULES_VERSION || record.size !== 18
        || !['corner', 'side'].includes(record.layout)) throw Error('棋谱或规则版本不兼容。');
    return replay(R.createGame(record.size, { layout: record.layout }), record.moves);
  }

  async function load(mode) {
    if (USE_LOCAL_API) {
      try {
        const response = await fetch('/api/local-save/' + mode, { cache: 'no-store' });
        if (response.ok) return response.json();
      } catch {}
    }
    try { return JSON.parse(localStorage.getItem('rings.record.' + mode)); } catch { return null; }
  }

  function save(mode, data) {
    const body = JSON.stringify(data);
    try { localStorage.setItem('rings.record.' + mode, body); } catch {}
    if (!USE_LOCAL_API) return Promise.resolve();
    const next = (pending.get(mode) || Promise.resolve()).catch(() => {}).then(() => fetch('/api/local-save/' + mode, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    })).then(response => {
      if (!response.ok) throw Error('本地存档写入失败。');
    }).catch(() => {});
    pending.set(mode, next);
    return next;
  }

  function readLocalLibrary() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LIBRARY_KEY));
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  }

  function writeLocalLibrary(list) {
    try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(list.slice(0, 60))); } catch {}
  }

  async function listMatches() {
    if (USE_LOCAL_API) {
      try {
        const res = await fetch('/api/matches', { cache: 'no-store' });
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows)) return rows;
        }
      } catch {}
    }
    return readLocalLibrary();
  }

  async function saveMatch(entry) {
    const item = Object.assign({
      id: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      savedAt: new Date().toISOString()
    }, entry);
    if (USE_LOCAL_API) {
      try {
        const res = await fetch('/api/matches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item)
        });
        if (res.ok) {
          const saved = await res.json();
          return saved && saved.id ? saved : item;
        }
      } catch {}
    }
    const list = readLocalLibrary().filter(x => x.id !== item.id);
    list.unshift(item);
    writeLocalLibrary(list);
    return item;
  }

  async function loadMatch(id) {
    if (USE_LOCAL_API) {
      try {
        const res = await fetch('/api/matches/' + encodeURIComponent(id), { cache: 'no-store' });
        if (res.ok) return res.json();
      } catch {}
    }
    return readLocalLibrary().find(x => x.id === id) || null;
  }

  async function deleteMatch(id) {
    if (USE_LOCAL_API) {
      try {
        const res = await fetch('/api/matches/' + encodeURIComponent(id), { method: 'DELETE' });
        if (res.ok) return true;
      } catch {}
    }
    const list = readLocalLibrary().filter(x => x.id !== id);
    writeLocalLibrary(list);
    return true;
  }

  function download(data, filename) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || '围环棋谱.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  window.RingsRecord = {
    replay, readLocal, load, save, download,
    listMatches, saveMatch, loadMatch, deleteMatch
  };
}());
