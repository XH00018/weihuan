/* ============================================================
 * 围环 · 跨网加密中继（MQTT over WebSocket + AES-GCM）
 *
 * 支持：
 *   1. openRoom(room, onMessage, onFailure)    多人加密好友房（同频道广播 + 全员解密）
 *   2. openPublic(channel, onMessage, onFailure) 公共天梯匹配大厅（明文 JSON 配对，配对后转私密加密房）
 *   3. open(...)                               保留兼容旧接口
 * ============================================================ */
(function () {
  'use strict';

  const prefix = 'rings3-';
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const hex = bytes => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  const randomId = () => hex(crypto.getRandomValues(new Uint8Array(16)));
  const roomPattern = /^rings3-[a-f0-9]{32}$/;
  const broker = 'wss://broker.emqx.io:8084/mqtt';

  async function openRoom(room, onMessage, onFailure) {
    const secret = Uint8Array.from(room.slice(prefix.length).match(/../g), value => parseInt(value, 16));
    const [key, topicHash] = await Promise.all([
      crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']),
      crypto.subtle.digest('SHA-256', encoder.encode('rings-relay/topic/v4/' + room)),
    ]);
    const topic = 'rings-friend/v4/' + hex(new Uint8Array(topicHash)) + '/room';
    const id = randomId();
    const client = window.mqtt.connect(broker, { clientId: 'rings4_' + id, reconnectPeriod: 0, connectTimeout: 9000 });
    const seen = new Set();
    let incoming = Promise.resolve(), outgoing = Promise.resolve();
    let closed = false, opened = false;

    function close() {
      closed = true;
      try { client.end(true); } catch (_) {}
    }

    function send(message) {
      outgoing = outgoing.then(async () => {
        if (closed) return;
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const clear = encoder.encode(JSON.stringify({ ...message, from: id }));
        const cipher = new Uint8Array(await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: encoder.encode(topic) }, key, clear));
        const frame = new Uint8Array(iv.length + cipher.length);
        frame.set(iv);
        frame.set(cipher, iv.length);
        if (closed) return;
        await new Promise((resolve, reject) => client.publish(topic, frame, { qos: 1 },
          error => error ? reject(error) : resolve()));
      });
      outgoing.catch(() => { if (!closed) onFailure('网络发送失败，连接已关闭。'); });
      return outgoing;
    }

    return new Promise((resolve, reject) => {
      function failed() {
        if (closed) return;
        close();
        if (opened) onFailure('中继连接已断开，请重新加入房间。');
        else reject(Error('无法连接中继服务器，请检查网络。'));
      }
      client.on('error', failed);
      client.on('close', failed);
      client.on('message', (_topic, data) => {
        if (data.length < 29 || data.length > 65536) return;
        incoming = incoming.then(async () => {
          if (closed) return;
          const iv = data.subarray(0, 12);
          const nonce = hex(iv);
          if (seen.has(nonce)) return;
          let message;
          try {
            const clear = await crypto.subtle.decrypt(
              { name: 'AES-GCM', iv, additionalData: encoder.encode(topic) }, key, data.subarray(12));
            message = JSON.parse(decoder.decode(clear));
          } catch { return; }
          seen.add(nonce);
          if (seen.size > 2048) seen.delete(seen.values().next().value);
          if (message && message.from === id) return; // 过滤自己发出的回环消息
          if (!closed) onMessage(message);
        }).catch(() => {});
      });
      client.on('connect', () => client.subscribe(topic, { qos: 1 }, (error, granted) => {
        if (error || granted?.[0]?.qos !== 1) { failed(); return; }
        opened = true;
        resolve({ id, send, close });
      }));
    });
  }

  function openPublic(channel, onMessage, onFailure) {
    const topic = 'rings-ranked/v1/' + channel;
    const id = randomId();
    const client = window.mqtt.connect(broker, { clientId: 'ringspub_' + id, reconnectPeriod: 0, connectTimeout: 9000 });
    let closed = false, opened = false;

    function close() {
      closed = true;
      try { client.end(true); } catch (_) {}
    }

    function send(message) {
      if (closed) return Promise.resolve();
      const payload = JSON.stringify({ ...message, from: id });
      return new Promise((resolve, reject) => {
        client.publish(topic, payload, { qos: 0 }, err => err ? reject(err) : resolve());
      }).catch(() => { if (!closed && onFailure) onFailure('匹配大厅连接异常。'); });
    }

    return new Promise((resolve, reject) => {
      function failed() {
        if (closed) return;
        close();
        if (opened && onFailure) onFailure('匹配大厅连接已断开。');
        else reject(Error('无法连接跨网匹配服务器，请检查网络。'));
      }
      client.on('error', failed);
      client.on('close', failed);
      client.on('message', (_topic, data) => {
        if (closed || data.length > 8192) return;
        try {
          const msg = JSON.parse(decoder.decode(data));
          if (!msg || msg.from === id) return;
          onMessage(msg);
        } catch (_) {}
      });
      client.on('connect', () => client.subscribe(topic, { qos: 0 }, err => {
        if (err) { failed(); return; }
        opened = true;
        resolve({ id, send, close });
      }));
    });
  }

  window.RingsRelay = {
    open: (room, _host, onMessage, onFailure) => openRoom(room, onMessage, onFailure),
    openRoom,
    openPublic,
    roomPattern,
    randomRoom: () => prefix + randomId(),
  };
}());
