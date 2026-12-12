/* ============================================================
 * 围环 · 神经网络推理（onnxruntime-web）
 *
 * 负责两件事：
 *   1. encode(g)：把 rules.js 的局面编码成网络输入（9、10、11 或 12 个平面）
 *      —— 必须和 train/engine.py 的 Engine.encode 完全一致
 *   2. createNet(opts)：加载 train/rings_ai.onnx，提供 evaluate()
 *
 * 浏览器里由 nn-worker.js 调用；Node 里 events/测试也可以直接 require。
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && typeof module.exports === 'object') {
    module.exports = factory(require('./rules.js'),
      (typeof globalThis !== 'undefined' && globalThis.ort) || null);
  } else {
    root.RingsNN = factory(root.RingsRules, root.ort);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R, ortGlobal) {
  'use strict';

  var EMPTY = R.EMPTY, BLACK = R.BLACK, WHITE = R.WHITE;
  var borderCache = {};

  function borderMask(n) {
    var m = borderCache[n];
    if (m) return m;
    m = new Uint8Array(n * n);
    for (var i = 0; i < n * n; i++) {
      var c = i % n, r = (i - c) / n;
      if (c === 0 || c === n - 1 || r === 0 || r === n - 1) m[i] = 1;
    }
    borderCache[n] = m;
    return m;
  }

  /* 和 train/engine.py 的 Engine.encode 对齐：
   * 0 己方子 1 对方子 2 己方 4 连通包围圈 3 对方包围圈 4 外缘
   * 5 外缘里的己方子 6 空点 7 黑白(黑=1) 8 本回合剩余(0/1)
   * 11 平面版把 2/3 改成仅斜接包围，4/5 改成己方/对方外缘子，
   * 9/10 分别是己方/对方正交密封。12 平面版末尾增加超级劫禁入图。
   * 10 平面版从 12 平面版移除 4/5。视角永远是「当前行棋方」。
   *
   * 位序：下标 i 就是棋盘下标 i。
   * （2026-11 之前 engine.py 的 _plane 用 np.unpackbits 默认的 MSB-first，
   *  等于每 8 格一组翻转、还丢掉了最后 4 个格子；已修正为 bitorder="little"。
   *  旧 checkpoint 和旧 rings_ai.onnx 是错位编码训出来的，不能再用。）
   */
  function computeSideRingThreats(cells, n, attackerColor, targetColor, dangerOut, cutsOut) {
    var N = n * n;
    var SRC = 2 * N, SNK = 2 * N + 1, numNodes = 2 * N + 2;
    var isBorder = borderMask(n);
    var passable = new Uint8Array(N);
    var isTarget = new Uint8Array(N);
    var isEmpty = new Uint8Array(N);
    var outReach = new Uint8Array(N);
    var borderSafe = new Uint8Array(N);
    var visited = new Uint8Array(N);
    var i, r, c, u, v, k, nr, nc;
    var dr = [-1, 1, 0, 0], dc = [0, 0, -1, 1];

    dangerOut.fill(0);
    cutsOut.fill(0);
    for (i = 0; i < N; i++) {
      var cell = cells[i];
      if (cell !== attackerColor) {
        passable[i] = 1;
        if (cell === targetColor) isTarget[i] = 1;
        else isEmpty[i] = 1;
      }
    }

    var q = new Int32Array(numNodes);
    var qh = 0, qt = 0;
    for (i = 0; i < N; i++) {
      if (isBorder[i] && passable[i]) { outReach[i] = 1; q[qt++] = i; }
    }
    while (qh < qt) {
      u = q[qh++]; r = (u / n) | 0; c = u - r * n;
      for (k = 0; k < 4; k++) {
        nr = r + dr[k]; nc = c + dc[k];
        if (nr >= 0 && nr < n && nc >= 0 && nc < n) {
          v = nr * n + nc;
          if (passable[v] && !outReach[v]) { outReach[v] = 1; q[qt++] = v; }
        }
      }
    }

    qh = 0; qt = 0;
    for (i = 0; i < N; i++) {
      if (isBorder[i] && isTarget[i]) { borderSafe[i] = 1; q[qt++] = i; }
    }
    while (qh < qt) {
      u = q[qh++]; r = (u / n) | 0; c = u - r * n;
      for (k = 0; k < 4; k++) {
        nr = r + dr[k]; nc = c + dc[k];
        if (nr >= 0 && nr < n && nc >= 0 && nc < n) {
          v = nr * n + nc;
          if (isTarget[v] && !borderSafe[v]) { borderSafe[v] = 1; q[qt++] = v; }
        }
      }
    }

    var comp = new Int32Array(N);
    var inComp = new Uint8Array(N);
    var head = new Int32Array(numNodes);
    var to = new Int32Array(9600);
    var nxt = new Int32Array(9600);
    var cap = new Int32Array(9600);
    var parentEdge = new Int32Array(numNodes);
    var reachSrc = new Uint8Array(numNodes);
    var reachSnk = new Uint8Array(numNodes);

    for (i = 0; i < N; i++) {
      if (!(isTarget[i] && outReach[i] && !borderSafe[i] && !visited[i])) continue;
      var compLen = 0;
      qh = 0; qt = 0;
      visited[i] = 1; q[qt++] = i;
      while (qh < qt) {
        u = q[qh++]; comp[compLen++] = u;
        r = (u / n) | 0; c = u - r * n;
        for (k = 0; k < 4; k++) {
          nr = r + dr[k]; nc = c + dc[k];
          if (nr >= 0 && nr < n && nc >= 0 && nc < n) {
            v = nr * n + nc;
            if (isTarget[v] && outReach[v] && !borderSafe[v] && !visited[v]) {
              visited[v] = 1; q[qt++] = v;
            }
          }
        }
      }

      inComp.fill(0);
      for (k = 0; k < compLen; k++) inComp[comp[k]] = 1;
      head.fill(-1);
      var edgeCnt = 0;

      for (u = 0; u < N; u++) {
        if (!outReach[u]) continue;
        to[edgeCnt] = 2 * u + 1; cap[edgeCnt] = isEmpty[u] ? 1 : 99; nxt[edgeCnt] = head[2 * u]; head[2 * u] = edgeCnt++;
        to[edgeCnt] = 2 * u;     cap[edgeCnt] = 0;                    nxt[edgeCnt] = head[2 * u + 1]; head[2 * u + 1] = edgeCnt++;
        if (isBorder[u]) {
          to[edgeCnt] = 2 * u; cap[edgeCnt] = 99; nxt[edgeCnt] = head[SRC]; head[SRC] = edgeCnt++;
          to[edgeCnt] = SRC;   cap[edgeCnt] = 0;  nxt[edgeCnt] = head[2 * u]; head[2 * u] = edgeCnt++;
        }
        if (inComp[u]) {
          to[edgeCnt] = SNK;       cap[edgeCnt] = 99; nxt[edgeCnt] = head[2 * u + 1]; head[2 * u + 1] = edgeCnt++;
          to[edgeCnt] = 2 * u + 1; cap[edgeCnt] = 0;  nxt[edgeCnt] = head[SNK]; head[SNK] = edgeCnt++;
        }
        r = (u / n) | 0; c = u - r * n;
        for (k = 0; k < 4; k++) {
          nr = r + dr[k]; nc = c + dc[k];
          if (nr >= 0 && nr < n && nc >= 0 && nc < n) {
            v = nr * n + nc;
            if (outReach[v]) {
              to[edgeCnt] = 2 * v;     cap[edgeCnt] = 99; nxt[edgeCnt] = head[2 * u + 1]; head[2 * u + 1] = edgeCnt++;
              to[edgeCnt] = 2 * u + 1; cap[edgeCnt] = 0;  nxt[edgeCnt] = head[2 * v];     head[2 * v] = edgeCnt++;
            }
          }
        }
      }

      var flow = 0;
      while (flow < 3) {
        parentEdge.fill(-1);
        qh = 0; qt = 0;
        parentEdge[SRC] = -2; q[qt++] = SRC;
        while (qh < qt && parentEdge[SNK] === -1) {
          var cur = q[qh++];
          for (var e = head[cur]; e !== -1; e = nxt[e]) {
            if (cap[e] > 0) {
              var nb = to[e];
              if (parentEdge[nb] === -1) {
                parentEdge[nb] = e;
                if (nb === SNK) break;
                q[qt++] = nb;
              }
            }
          }
        }
        if (parentEdge[SNK] === -1) break;
        var node = SNK;
        while (node !== SRC) {
          var pe = parentEdge[node];
          cap[pe]--; cap[pe ^ 1]++;
          node = to[pe ^ 1];
        }
        flow++;
      }

      if (flow === 1 || flow === 2) {
        var val = flow === 1 ? 1.0 : 0.5;
        for (k = 0; k < compLen; k++) {
          u = comp[k];
          if (val > dangerOut[u]) dangerOut[u] = val;
        }
        reachSrc.fill(0);
        qh = 0; qt = 0; reachSrc[SRC] = 1; q[qt++] = SRC;
        while (qh < qt) {
          var cs = q[qh++];
          for (var es = head[cs]; es !== -1; es = nxt[es]) {
            if (cap[es] > 0 && !reachSrc[to[es]]) { reachSrc[to[es]] = 1; q[qt++] = to[es]; }
          }
        }
        reachSnk.fill(0);
        qh = 0; qt = 0; reachSnk[SNK] = 1; q[qt++] = SNK;
        while (qh < qt) {
          var ct = q[qh++];
          for (var et = head[ct]; et !== -1; et = nxt[et]) {
            if (cap[et ^ 1] > 0 && !reachSnk[to[et]]) { reachSnk[to[et]] = 1; q[qt++] = to[et]; }
          }
        }
        for (u = 0; u < N; u++) {
          if (isEmpty[u] && outReach[u]) {
            if ((reachSrc[2 * u] && !reachSrc[2 * u + 1]) || (reachSnk[2 * u + 1] && !reachSnk[2 * u])) {
              if (val > cutsOut[u]) cutsOut[u] = val;
            }
          }
        }
      }
    }
  }

  function encode(g, out, planes = 9, koBanned) {
    if (![9, 10, 11, 12, 14].includes(planes)) throw Error('模型输入平面数必须为 9、10、11、12 或 14');
    var basePlanes = planes === 14 ? 10 : planes;
    var n = g.n, N = g.N;
    out = out || new Float32Array(planes * N);
    if (out.length !== planes * N) out = new Float32Array(planes * N);
    out.fill(0);
    var me = g.turn, op = R.OTHER[me];
    var border = basePlanes === 10 ? null : borderMask(n);
    var emptyPlane = basePlanes === 10 ? 4 : 6;
    var hardPlane = emptyPlane + 3;
    var meInside = g.inside[me], opInside = g.inside[op];
    var meHard = g.inside8[me], opHard = g.inside8[op];
    for (var i = 0; i < N; i++) {
      var c = g.cells[i];
      if (c === me) out[i] = 1;
      else if (c === op) out[N + i] = 1;
      if (meInside[i] && (basePlanes === 9 || !meHard[i])) out[2 * N + i] = 1;
      if (opInside[i] && (basePlanes === 9 || !opHard[i])) out[3 * N + i] = 1;
      if (border && border[i]) {
        if (basePlanes === 9 || c === me) out[4 * N + i] = 1;
        if (c === (basePlanes === 9 ? me : op)) out[5 * N + i] = 1;
      }
      if (c === EMPTY) out[emptyPlane * N + i] = 1;
      if (basePlanes !== 9) {
        out[hardPlane * N + i] = meHard[i];
        out[(hardPlane + 1) * N + i] = opHard[i];
      }
    }
    out.fill(me === BLACK ? 1 : 0, (emptyPlane + 1) * N, (emptyPlane + 2) * N);
    out.fill(g.stonesLeft === 2 ? 1 : 0, (emptyPlane + 2) * N, hardPlane * N);
    if (basePlanes === 10 || basePlanes === 12) out.set(koBanned || R.superkoBans(g), (basePlanes - 1) * N);
    if (planes === 14) {
      computeSideRingThreats(g.cells, n, me, op, out.subarray(10 * N, 11 * N), out.subarray(12 * N, 13 * N));
      computeSideRingThreats(g.cells, n, op, me, out.subarray(11 * N, 12 * N), out.subarray(13 * N, 14 * N));
    }
    return out;
  }

  function now() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }

  var AI_CACHE_NAME = 'rings-ai-cache-v3';
  var WASM_BYTES = 29520971;
  var GZIP_WASM_BYTES = 7010133;
  var TYPICAL_MODEL_BYTES = 15065631;
  var cachedWasmBuf = null;
  var wasmLoadPromise = null;
  var modelBufCache = {};
  var modelLoadPromises = {};

  function isLocalHost() {
    if (typeof location === 'undefined') return true;
    var h = location.hostname || '';
    return h === 'localhost' || h === '127.0.0.1' || h === '' || location.protocol === 'file:';
  }

  function buildMirrorUrls(urlStr, kind) {
    var absUrl = urlStr;
    try { absUrl = new URL(urlStr, (typeof window !== 'undefined' ? window.location.href : undefined)).href; } catch (_) {}
    var list = [absUrl];
    if (!isLocalHost()) {
      if (kind === 'onnx') {
        var m = absUrl.match(/\/(js\/rings-[^/?#]+\.onnx)/);
        if (m) {
          list.push('https://gcore.jsdelivr.net/gh/XH00018/weihuan@main/' + m[1]);
        }
      } else if (kind === 'wasm') {
        if (typeof DecompressionStream === 'function') list.unshift(absUrl + '.gz');
        list.push('https://registry.npmmirror.com/onnxruntime-web/1.31.1/files/dist/ort-wasm-simd-threaded.jsep.wasm');
      }
    }
    return { cacheKey: absUrl, urls: list };
  }

  async function fetchOneWithProgress(url, onChunk, ctrl) {
    var timer = null;
    var arm = function () {
      if (!ctrl) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, 45000);
    };
    arm();
    var resp;
    try {
      resp = await fetch(url, { mode: 'cors', credentials: 'omit', signal: ctrl ? ctrl.signal : undefined });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      var total = Number(resp.headers.get('content-length') || 0);
      if (!resp.body || !resp.body.getReader) {
        var ab = await resp.arrayBuffer();
        if (onChunk) onChunk(ab.byteLength, ab.byteLength);
        return new Uint8Array(ab);
      }
      var reader = resp.body.getReader();
      var chunks = [];
      var loaded = 0;
      while (true) {
        arm();
        var step = await reader.read();
        if (step.done) break;
        chunks.push(step.value);
        loaded += step.value.byteLength;
        if (onChunk) onChunk(loaded, total);
      }
      var out = new Uint8Array(loaded);
      var off = 0;
      for (var i = 0; i < chunks.length; i++) {
        out.set(chunks[i], off);
        off += chunks[i].byteLength;
      }
      return out;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function fetchCachedBinary(urlStr, kind, expectedBytes, onProgress) {
    var spec = buildMirrorUrls(urlStr, kind);
    // 1. 先查浏览器持久 Cache API（二次访问秒开）
    if (typeof caches !== 'undefined' && caches.open) {
      try {
        var cache = await caches.open(AI_CACHE_NAME);
        var hit = await cache.match(spec.cacheKey);
        if (hit && hit.ok) {
          var hitBuf = new Uint8Array(await hit.arrayBuffer());
          if (usableBinary(hitBuf, kind, expectedBytes)) {
            if (onProgress) onProgress(0, 0);
            return hitBuf;
          }
        }
      } catch (_) {}
    }

    var controllers = spec.urls.map(() => new AbortController());
    var bestFraction = 0;
    var expedite;
    var backup = new Promise(resolve => { expedite = resolve; });
    var timer = setTimeout(expedite, kind === 'wasm' && spec.urls[0].endsWith('.gz') ? 4500 : 1500);
    try {
      var bytes = await Promise.any(spec.urls.map(async function (url, index) {
        if (index > 0) await backup;
        if (controllers[index].signal.aborted) throw new Error('已取消备用下载');
        var compressed = url.endsWith('.gz');
        try {
          var data = await fetchOneWithProgress(url, function (loaded, total) {
            var fraction = Math.min(1, loaded / (total || (compressed ? GZIP_WASM_BYTES : expectedBytes)));
            if (fraction > bestFraction) {
              bestFraction = fraction;
              if (onProgress) onProgress(loaded, total || (compressed ? GZIP_WASM_BYTES : expectedBytes));
            }
          }, controllers[index]);
          var transferSize = data.byteLength;
          if (compressed) {
            var decoded = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
            data = new Uint8Array(await new Response(decoded).arrayBuffer());
          }
          if (!usableBinary(data, kind, expectedBytes)) throw new Error('AI 文件不完整');
          if (onProgress) onProgress(transferSize, transferSize);
          return data;
        } catch (error) {
          if (index === 0) expedite();
          throw error;
        }
      }));
      controllers.forEach(controller => controller.abort());
      if (typeof caches !== 'undefined' && caches.open) {
        try {
          var c2 = await caches.open(AI_CACHE_NAME);
          var type = kind === 'wasm' ? 'application/wasm' : 'application/octet-stream';
          await c2.put(spec.cacheKey, new Response(bytes, {headers:{'Content-Type':type}}));
        } catch (_) {}
      }
      return bytes;
    } finally {
      clearTimeout(timer);
      controllers.forEach(controller => controller.abort());
      expedite();
    }
  }

  function usableBinary(bytes, kind, expectedBytes) {
    if (kind === 'wasm') return bytes.length === expectedBytes &&
      bytes[0] === 0 && bytes[1] === 97 && bytes[2] === 115 && bytes[3] === 109;
    return bytes.length > 100000 && bytes[0] === 8;
  }

  function loadWasmBinary(wasmDirUrl, onProgress) {
    if (cachedWasmBuf) {
      if (onProgress) onProgress(0, 0);
      return Promise.resolve(cachedWasmBuf);
    }
    if (wasmLoadPromise) return wasmLoadPromise;
    var wasmUrl = wasmDirUrl + 'ort-wasm-simd-threaded.jsep.wasm';
    wasmLoadPromise = fetchCachedBinary(wasmUrl, 'wasm', WASM_BYTES, onProgress).then(function (u8) {
      cachedWasmBuf = u8;
      return u8;
    }).catch(function (err) {
      wasmLoadPromise = null;
      throw err;
    });
    return wasmLoadPromise;
  }

  function loadModelBinary(modelUrl, onProgress) {
    if (modelBufCache[modelUrl]) {
      var b = modelBufCache[modelUrl];
      if (onProgress) onProgress(0, 0);
      return Promise.resolve(b);
    }
    if (modelLoadPromises[modelUrl]) return modelLoadPromises[modelUrl];
    modelLoadPromises[modelUrl] = fetchCachedBinary(modelUrl, 'onnx', TYPICAL_MODEL_BYTES, onProgress).then(function (u8) {
      modelBufCache[modelUrl] = u8;
      return u8;
    }).catch(function (err) {
      delete modelLoadPromises[modelUrl];
      throw err;
    });
    return modelLoadPromises[modelUrl];
  }

  function preloadAssets(opts) {
    opts = opts || {};
    var modelUrl = opts.modelUrl || 'js/rings-50k.onnx';
    var wasmPaths = opts.wasmPaths || (typeof window !== 'undefined' ? new URL('js/vendor/ort/', window.location.href).href : '');
    var tasks = [loadModelBinary(modelUrl).catch(function () {})];
    if (wasmPaths) tasks.push(loadWasmBinary(wasmPaths).catch(function () {}));
    return Promise.all(tasks);
  }

  /* opts:
   *   modelUrl   模型地址（http(s):// 或 file://；Node 也可以传 Uint8Array）
   *   ort        可选，显式传 onnxruntime-web（Node 测试用）
   *   wasmPaths  ort-wasm-*.wasm / .mjs 所在目录（浏览器里必须是 URL）
   *   threads    wasm 线程数（默认 min(8, 核数-2)；非 crossOriginIsolated 时强制 1）
   *   providers  ['webgpu','wasm']（默认） / ['wasm']
   *   logLevel   'error'（默认）
   *   onProgress 可选，function({ pct, loadedMB, totalMB, stage })
   */
  function createNet(opts) {
    opts = opts || {};
    var ort = opts.ort || ortGlobal;
    if (!ort) return Promise.reject(new Error('onnxruntime-web 没有加载'));
    var env = ort.env || {};
    if (opts.wasmPaths) env.wasm.wasmPaths = opts.wasmPaths;
    var th = opts.threads || 1;
    // SharedArrayBuffer 需要 crossOriginIsolated（COOP/COEP）；否则强制单线程
    if (typeof crossOriginIsolated !== 'undefined' && !crossOriginIsolated && th > 1) th = 1;
    if (th) env.wasm.numThreads = th;
    if (opts.logLevel) env.logLevel = opts.logLevel;
    if (env.webgpu) env.webgpu.powerPreference = 'high-performance';

    var providers = opts.providers ||
      ((typeof navigator !== 'undefined' && navigator.gpu) ? ['webgpu', 'wasm'] : ['wasm']);
    var t0 = now();
    var note = null;
    var gpuName = '';
    var isFallbackGpu = false;
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

    var adapterProbe = (providers[0] === 'webgpu' && typeof navigator !== 'undefined' && navigator.gpu && navigator.gpu.requestAdapter)
      ? navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).then(function (ad) {
          if (!ad) return '';
          var info = ad.info || {};
          gpuName = (info.description || info.device || info.vendor || '').trim();
          isFallbackGpu = Boolean(ad.isFallbackAdapter) || /microsoft basic render|warp|swiftshader|llvmpipe|software/i.test(gpuName);
          return gpuName;
        }).catch(function () { return ''; })
      : Promise.resolve('');

    // 在浏览器中并行拉取 WASM 引擎与 ONNX 权重（优先持久缓存 + 国内极速镜像），避免串行傻等
    var preparePromise;
    if (typeof opts.modelUrl === 'string' && typeof fetch === 'function' && opts.wasmPaths) {
      var st = { wLoaded: 0, wTotal: !isLocalHost() && typeof DecompressionStream === 'function' ? GZIP_WASM_BYTES : WASM_BYTES, mLoaded: 0, mTotal: TYPICAL_MODEL_BYTES };
      var emit = function () {
        if (!onProgress) return;
        var loaded = st.wLoaded + st.mLoaded;
        var total = Math.max(loaded, st.wTotal + st.mTotal);
        var pct = Math.min(99, Math.round((loaded / total) * 100));
        onProgress({
          stage: 'download',
          pct: pct,
          loadedMB: (loaded / 1048576).toFixed(1),
          totalMB: (total / 1048576).toFixed(1)
        });
      };
      emit();
      preparePromise = Promise.all([
        loadWasmBinary(opts.wasmPaths, function (l, t) { st.wLoaded = l; if (t != null) st.wTotal = t; emit(); }).catch(function () { return null; }),
        loadModelBinary(opts.modelUrl, function (l, t) { st.mLoaded = l; if (t != null) st.mTotal = t; emit(); })
      ]).then(function (pair) {
        var wasmBytes = pair[0], modelBytes = pair[1];
        if (wasmBytes && env.wasm) env.wasm.wasmBinary = wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength);
        if (onProgress) onProgress({ stage: 'init', pct: 100 });
        return modelBytes;
      });
    } else {
      preparePromise = Promise.resolve(opts.modelUrl);
    }

    function make(modelInput, list) {
      return ort.InferenceSession.create(modelInput, {
        executionProviders: list,
        graphOptimizationLevel: 'all'
      });
    }

    var p = preparePromise.then(function (modelInput) {
      if (providers[0] === 'webgpu') {
        return adapterProbe.then(function () { return make(modelInput, providers); }).catch(function (err) {
          note = 'WebGPU 初始化失败，改用 WASM：' + ((err && err.message) || err);
          return make(modelInput, ['wasm']);
        });
      }
      return make(modelInput, providers);
    });

    return p.then(function (sess) {
      var loadMs = now() - t0;
      var inputName = (sess.inputNames && sess.inputNames[0]) || 'board';
      var inputShape = sess.inputMetadata && sess.inputMetadata[0] && sess.inputMetadata[0].shape;
      var inputPlanes = (inputShape && inputShape[1]) || 9;
      var batchDim = inputShape ? inputShape[0] : 1;
      var supportsBatch = typeof batchDim !== 'number' || batchDim <= 0;
      var outNames = sess.outputNames || ['policy', 'value'];
      var policyName = outNames[0] || 'policy';
      var valueName = outNames[1] || 'value';
      var joint = valueName.startsWith('joint_value_');
      var evals = 0, evalMs = 0;
      var backend = (providers[0] === 'webgpu' && !note) ? 'webgpu' : 'wasm';
      var batchScratch = null;
      var runQueue = Promise.resolve();

      function runSerialized(feeds) {
        var job = runQueue.then(function () { return sess.run(feeds); });
        runQueue = job.catch(function () {});
        return job;
      }

      function evaluate(planes) {
        if (backend === 'webgpu' && supportsBatch) {
          return evaluateBatch([planes]).then(function (arr) { return arr[0]; });
        }
        var tensor = new ort.Tensor('float32', planes, [1, inputPlanes, 18, 18]);
        var feeds = {};
        feeds[inputName] = tensor;
        var t = now();
        return runSerialized(feeds).then(function (out) {
          var pt = out[policyName], vt = out[valueName];
          var pd = pt.data;
          var policy = new Float32Array(pd.length);
          policy.set(pd);
          var ownership = null;
          if (out.ownership && out.ownership.data) {
            ownership = new Float32Array(out.ownership.data.length);
            ownership.set(out.ownership.data);
          }
          evalMs += now() - t;
          evals++;
          return { policy: policy, value: vt.data[0],
            wdl: out.wdl ? Array.from(out.wdl.data) : null,
            score: out.score_mean ? out.score_mean.data[0] : null,
            ownership: ownership };
        });
      }

      function evaluateBatch(planesList) {
        var b = planesList.length;
        if (b === 0) return Promise.resolve([]);
        if (!supportsBatch || (b === 1 && backend !== 'webgpu')) {
          var results = new Array(b);
          var chain = Promise.resolve();
          for (var idx = 0; idx < b; idx++) {
            (function (k) {
              chain = chain.then(function () {
                return evaluate(planesList[k]).then(function (r) { results[k] = r; });
              });
            })(idx);
          }
          return chain.then(function () { return results; });
        }
        var planeSize = inputPlanes * 324;
        // WebGPU 对每种新 batch 形状都会重新编译全套 WGSL 着色器管线（每次 2~4 秒）：
        // 将所有 b <= 24（含单叶子展开）统一复用同一套 batch=24 管线，首手零重编译卡顿！
        var padB = b;
        if (backend === 'webgpu') {
          padB = b <= 24 ? 24 : (b <= 32 ? 32 : b);
        }
        var totalLen = padB * planeSize;
        if (!batchScratch || batchScratch.length !== totalLen) {
          batchScratch = new Float32Array(totalLen);
        }
        for (var i = 0; i < b; i++) {
          batchScratch.set(planesList[i], i * planeSize);
        }
        if (padB > b) {
          batchScratch.fill(0, b * planeSize, totalLen);
        }
        var tensor = new ort.Tensor('float32', batchScratch, [padB, inputPlanes, 18, 18]);
        var feeds = {};
        feeds[inputName] = tensor;
        var t = now();
        return runSerialized(feeds).then(function (out) {
          var pd = out[policyName].data;
          var vd = out[valueName].data;
          var wd = out.wdl ? out.wdl.data : null;
          var sd = out.score_mean ? out.score_mean.data : null;
          var od = out.ownership ? out.ownership.data : null;
          var pStride = pd.length / padB;
          var oStride = od ? (od.length / padB) : 0;
          var res = new Array(b);
          for (var k = 0; k < b; k++) {
            var pol = new Float32Array(pStride);
            pol.set(pd.subarray(k * pStride, (k + 1) * pStride));
            var own = null;
            if (od) {
              own = new Float32Array(oStride);
              own.set(od.subarray(k * oStride, (k + 1) * oStride));
            }
            res[k] = {
              policy: pol,
              value: vd[k],
              wdl: wd ? [wd[k * 3], wd[k * 3 + 1], wd[k * 3 + 2]] : null,
              score: sd ? sd[k] : null,
              ownership: own
            };
          }
          evalMs += now() - t;
          evals += b;
          return res;
        });
      }

      var model = {
        encode: function (game, koBanned) {
          if (!joint) return encode(game, undefined, inputPlanes, koBanned);
          var input = new Float32Array(inputPlanes * game.N);
          input.set(encode(game, undefined, inputPlanes - 1, koBanned));
          var opponent = R.OTHER[game.turn];
          var delta = game.capCount[opponent] - game.capCount[game.turn];
          for (var i = 0; i < game.N; i++) {
            delta += Number(game.cells[i] === game.turn) - Number(game.cells[i] === opponent);
          }
          input.fill(delta / game.N, (inputPlanes - 1) * game.N);
          return input;
        },
        valueTarget: joint ? 'joint' : valueName === 'score_value' ? 'score' : 'win',
        hasWdl: outNames.includes('wdl'),
        hasOwnership: outNames.includes('ownership'),
        dynamicScoreUtility: outNames.includes('score_mean') ?
          Number(outNames[4]?.replace('dynamic_score_weight_', '') ?? '0.30') : null,
        scoreUtility: joint ? Number(valueName.slice('joint_value_'.length)) : 0,
        supportsBatch: supportsBatch,
        session: sess,
        backend: backend,
        gpuName: gpuName,
        isFallbackGpu: isFallbackGpu,
        note: note,
        loadMs: loadMs,
        evalCount: function () { return evals; },
        avgEvalMs: function () { return evals ? evalMs / evals : 0; },
        evaluate: evaluate,
        evaluateBatch: evaluateBatch,
        release: function () { try { return sess.release(); } catch (e) { return null; } }
      };
      // WebGPU 预热唯一的 batch=24 着色器管线，首手落子直接全速运行，不再出现前 200 访 17/s 的编译卡顿
      if (backend === 'webgpu' && supportsBatch) {
        return evaluateBatch([new Float32Array(inputPlanes * 324)]).then(function () {
          evals = 0;
          evalMs = 0;
          model.loadMs = now() - t0;
          return model;
        }).catch(function () {
          evals = 0;
          evalMs = 0;
          return model;
        });
      }
      return model;
    });
  }

  return {
    encode: encode,
    createNet: createNet,
    preloadAssets: preloadAssets,
    borderMask: borderMask,
    PLANES: 9
  };
});
