// OCR 引擎：裁切 → 前處理 → 切行 → 逐行 Tesseract。
// 在遊戲分頁的 content script 裡執行（前景分頁的程序，Windows 不會把它降成效率模式），
// 用 2～3 個 worker 平行辨識，沒有變過的行直接用快取。
(function (root) {
  'use strict';
  const Pre = root.HulinPre;
  let poolP = null;

  // ---------- 省記憶體模式 ----------
  // 記憶體小的電腦（Chrome 回報 4 GB 以下）、使用者在設定裡勾了、或辨識時真的遇到記憶體不夠：
  // 只開 1 個辨識 worker，截圖也縮小一點再處理
  let lowMemForced = false, oomHit = false, oomMsg = '';
  const devMem = () => (root.navigator && navigator.deviceMemory) || 0;
  const lowMem = () => lowMemForced || oomHit || (devMem() > 0 && devMem() <= 4);
  function setLowMem(on) {
    const before = lowMem();
    lowMemForced = !!on;
    if (lowMem() !== before) { dropTess(); dropPaddle(); }   // 下次用的時候照新的數量重開
  }
  // 錯誤是不是「記憶體不夠」：wasm 的 OOM／Aborted、陣列配置失敗、worker 被瀏覽器砍掉
  // OOM 要分大小寫、整個字：不分大小寫的話，錯誤訊息裡的遊戲網址「hulin-back*rooms*-rpg」會被當成 OOM
  const isOom = e => { const s = String((e && (e.message || e.name)) || e); return /memory|allocation|Aborted\(|out of bounds|Array buffer|worker.*(terminated|crash)|無法執行/i.test(s) || /\bOOM\b/.test(s); };
  function noteOom(e, where) {
    if (oomHit) return false;
    oomHit = true;
    oomMsg = String((e && e.message) || e).slice(0, 80);
    console.warn(`[後室小幫手] ${where}時記憶體不夠，改用省記憶體模式：`, e);
    dropTess(); dropPaddle();
    return true;
  }
  function dropTess() {
    const p = poolP;
    poolP = null; tessLoaded = false;
    if (p) p.then(pool => pool.forEach(w => { try { w.terminate(); } catch (e) {} }), () => {});
  }

  function poolSize() {
    if (lowMem()) return 1;
    const hc = (root.navigator && navigator.hardwareConcurrency) || 4;
    return hc >= 12 ? 4 : hc >= 8 ? 3 : 2;
  }

  function getPool(base, opts) {
    if (!poolP) {
      poolP = (async () => {
        const make = async () => {
          const w = await root.Tesseract.createWorker('chi_tra', 1, Object.assign({
            workerPath: base + 'vendor/tesseract/worker.min.js',
            corePath: base + 'vendor/tesseract/core',
            langPath: base + 'vendor/tesseract/lang',
            // content script 不能直接 new Worker(擴充功能網址)，要透過 blob 轉一手
            workerBlobURL: opts && opts.blob !== undefined ? opts.blob : true,
            gzip: true,
            cacheMethod: 'none',
          }, root.__hulinTessOverride || {})); // 測試用：在別的環境換掉檔案路徑
          // 自己切行後逐行辨識，所以用「單行」模式
          await w.setParameters({ tessedit_pageseg_mode: '7', preserve_interword_spaces: '1' });
          return w;
        };
        const first = await make(); // 先建一個，確定能用再建其他的
        // 其他的建不起來（記憶體不夠）就只用建好的，不要整個放棄
        const rest = (await Promise.allSettled(Array.from({ length: poolSize() - 1 }, make))).filter(r => r.status === 'fulfilled').map(r => r.value);
        tessLoaded = true;
        return [first, ...rest];
      })().catch(e => { poolP = null; throw e; });
    }
    return poolP;
  }

  // ---------- 引擎：tesseract（預設）或 paddle（PaddleOCR v6 small，比較準）----------
  // PaddleOCR 在 blob worker 裡跑（paddle-worker.js），載入失敗就記下原因、改用 Tesseract（重新選一次引擎會再試）
  let engine = 'tesseract', paddleP = null, paddleErr = '';
  let tessLoaded = false, paddleLoaded = false;
  // 顯示卡（WebGPU）：wantGpu＝設定要不要用，paddleGpu＝目前載好的是不是顯示卡版，gpuErr＝顯示卡版失敗的原因（之後改用 CPU 版）
  let wantGpu = true, paddleGpu = false, gpuErr = '';
  // 快取世代：換引擎或 PaddleOCR 失敗就 +1。辨識開始時記下世代，結束時世代變了就不寫進快取（避免新引擎的快取混到舊引擎的結果）
  let gen = 0;
  function resetCache() { gen++; cache.clear(); }
  const REC_TIMEOUT = 20000;   // PaddleOCR 單行辨識上限（正常一行 0.1 秒內）
  const activeEngine = () => (engine === 'paddle' && !paddleErr ? 'paddle' : 'tesseract');
  // name：'tesseract'、'paddle'（能用顯示卡就用）、'paddle-cpu'（只用 CPU）
  function setEngine(name) {
    const e = name === 'paddle' || name === 'paddle-cpu' ? 'paddle' : 'tesseract';
    const g = name !== 'paddle-cpu';
    // 換 CPU／顯示卡：重新載入 worker。世代也 +1，辨識到一半被關掉的那一批才不會被當成「PaddleOCR 壞了」
    if (e === 'paddle' && g !== wantGpu) { wantGpu = g; gpuErr = ''; resetCache(); dropPaddle(); }
    if (e !== engine) { engine = e; resetCache(); }
    if (e === 'paddle' && paddleErr) { paddleErr = ''; resetCache(); }
    if (e === 'tesseract') dropPaddle();   // 不用了就關掉，放掉模型佔的記憶體
  }
  // loaded：目前要用的引擎模型載好了沒（還沒的話第一次辨識要等載入）
  function engineInfo() {
    const a = activeEngine();
    return { engine: a, want: engine, error: paddleErr, loaded: a === 'paddle' ? paddleLoaded : tessLoaded, gpu: a === 'paddle' && paddleGpu, wantGpu, gpuError: gpuErr,
      lowMem: lowMem(), lowMemWhy: lowMemForced ? '設定' : oomHit ? '記憶體不夠：' + oomMsg : lowMem() ? `電腦記憶體 ${devMem()} GB` : '' };
  }
  // 關掉所有 PaddleOCR worker（還在等的辨識會直接失敗），下次要用再重新載入
  function dropPaddle() {
    const p = paddleP;
    paddleP = null;
    paddleLoaded = false;
    paddleGpu = false;
    if (p) p.then(pool => pool.forEach(w => w.kill()), () => {});
  }
  // 辨識途中出錯：記下原因、關掉 worker、改用 Tesseract
  function paddleFailed(e, what) {
    paddleErr = String((e && e.message) || e);
    resetCache();
    dropPaddle();
    console.warn(`[後室小幫手] PaddleOCR ${what}，改用 Tesseract：`, e);
  }

  function getPaddle(base) {
    if (!paddleP) {
      const me = paddleP = (async () => {
        await null;   // 讓 me 先指定好
        const make = async gpu => {
          // content script 不能直接 new Worker(擴充功能網址)，跟 Tesseract 一樣用 blob 轉一手
          const url = URL.createObjectURL(new Blob([`importScripts(${JSON.stringify(base + 'paddle-worker.js')});`], { type: 'text/javascript' }));
          const w = new Worker(url);
          const waiting = new Map();
          let seq = 0;
          const failAll = err => { for (const p of waiting.values()) p.rej(err); waiting.clear(); };
          w.onmessage = e => { const m = e.data || {}, p = waiting.get(m.id); if (!p) return; waiting.delete(m.id); if (m.ok) p.res(m); else p.rej(new Error(m.error)); };
          w.onerror = e => { e.preventDefault(); failAll(new Error('PaddleOCR worker 錯誤：' + (e.message || '無法執行'))); };
          // timeout：超過就當這次失敗（worker 卡住時不會讓整個分析一直等下去）
          const call = (msg, transfer, timeout) => new Promise((res, rej) => {
            const id = ++seq;
            const t = timeout ? setTimeout(() => { if (waiting.delete(id)) rej(new Error(`單行辨識超過 ${timeout / 1000} 秒沒回應`)); }, timeout) : 0;
            waiting.set(id, { res: v => { clearTimeout(t); res(v); }, rej: err => { clearTimeout(t); rej(err); } });
            w.postMessage(Object.assign({ id }, msg), transfer || []);
          });
          try {
            await Promise.race([call({ type: 'init', base, gpu }), new Promise((_, rej) => setTimeout(() => rej(new Error('載入超過 60 秒')), 60000))]);
          } catch (e) { w.terminate(); URL.revokeObjectURL(url); throw e; }
          URL.revokeObjectURL(url);
          return {
            rec: img => call({ type: 'rec', data: img.data, width: img.width, height: img.height }, [img.data.buffer], REC_TIMEOUT),
            kill: () => { failAll(Object.assign(new Error('PaddleOCR 已關閉'), { closed: true })); w.terminate(); },
          };
        };
        // 先試顯示卡版（快約 10 倍）；不能用就記下原因、改用 CPU 版
        let gpu = wantGpu && !gpuErr, first = null;
        if (gpu) {
          try { first = await make(true); }
          catch (e) { gpuErr = String((e && e.message) || e); gpu = false; console.warn('[後室小幫手] PaddleOCR 顯示卡版無法使用，改用 CPU：', e); }
        }
        // 省記憶體模式：PaddleOCR CPU 版一個 worker 就要好幾百 MB，不開；顯示卡不能用就改用 Tesseract
        if (!first && lowMem()) throw new Error(wantGpu ? `省記憶體模式只用顯示卡版 PaddleOCR（${gpuErr || '顯示卡不能用'}）` : '省記憶體模式不跑 PaddleOCR CPU 版');
        if (!first) first = await make(false); // 先建一個，確定能用再建其他的
        // 顯示卡版一個 worker 就夠（顯示卡本來就是一件一件排隊做）；CPU 版依核心數多開幾個
        const hc = (root.navigator && navigator.hardwareConcurrency) || 4;
        const n = gpu || lowMem() ? 1 : hc >= 12 ? 3 : hc >= 8 ? 2 : 1;
        // 第二個建不起來（例如記憶體不夠）就只用第一個，不要整個放棄
        const rest = (await Promise.allSettled(Array.from({ length: n - 1 }, () => make(false)))).filter(r => r.status === 'fulfilled').map(r => r.value);
        if (paddleP === me) { paddleLoaded = true; paddleGpu = gpu; }
        return [first, ...rest];
      })().catch(e => { paddleP = null; throw e; });
    }
    return paddleP;
  }

  // 先把目前引擎載好（PaddleOCR 失敗就記下來、改載 Tesseract）
  async function ready(opts) {
    if (activeEngine() === 'paddle') {
      try { return await getPaddle(opts.base || ''); }
      catch (e) {
        // 載入時記憶體不夠：省記憶體模式（1 個 worker）再試一次
        if (isOom(e) && noteOom(e, 'PaddleOCR 載入')) { try { return await getPaddle(opts.base || ''); } catch (e2) { paddleFailed(e2, '無法載入'); } }
        else paddleFailed(e, '無法載入');
      }
    }
    try { return await getPool(opts.base || '', opts); }
    catch (e) { if (isOom(e) && noteOom(e, 'Tesseract 載入')) return getPool(opts.base || '', opts); throw e; }
  }

  // 依目前引擎辨識一批行，回傳用了幾個 worker
  async function recognizeJobs(jobs, opts) {
    let noCache = false;
    if (activeEngine() === 'paddle') {
      let aborted = false;
      const g = gen;
      try {
        const pool = await getPaddle(opts.base || '');
        let next = 0;
        // 任何一個 worker 出錯就讓其他 worker 停手、結果也不寫回（整批改由 Tesseract 重跑）
        await Promise.all(pool.map(async w => {
          try {
            while (!aborted && next < jobs.length) {
              const j = jobs[next++];
              // 原色圖在這裡才切（切行時引擎可能還是 Tesseract，途中換成 PaddleOCR 也能辨識）
              const r = await w.rec(Pre.crop(j.src, ...j.crect));
              if (aborted) return;
              j.text = r.text; j.conf = r.conf; j.gen = g;
            }
          } catch (e) { aborted = true; throw e; }
        }));
        return pool.length;
      } catch (e) {
        aborted = true;
        // 途中換過引擎、或 worker 被關掉（例如切換省記憶體模式）不算 PaddleOCR 壞掉，這批直接交給 Tesseract
        if (g === gen && !(e && e.closed)) {
          // 顯示卡版出錯（例如顯示卡被重置）：下次改用 CPU 版的 PaddleOCR，不用整個退回 Tesseract
          // 這一批先給 Tesseract 讀，但不寫進快取（下一次就會用 PaddleOCR CPU 版重讀）
          if (paddleGpu) { gpuErr = String((e && e.message) || e); noCache = true; console.warn('[後室小幫手] PaddleOCR 顯示卡版辨識失敗，改用 CPU：', e); dropPaddle(); }
          // 記憶體不夠：先改成省記憶體模式（1 個 worker）再試 PaddleOCR，還是不行才退回 Tesseract
          else if (isOom(e) && noteOom(e, 'PaddleOCR 辨識')) noCache = true;
          else paddleFailed(e, '辨識失敗');
        }
      }
    }
    const g = gen;
    let pool = await getPool(opts.base || '', opts);
    try { await recognizeAll(pool, jobs); }
    catch (e) {
      // 記憶體不夠：關掉多的 worker、改成 1 個，整批再試一次
      if (!isOom(e) || !noteOom(e, 'Tesseract 辨識')) throw e;
      pool = await getPool(opts.base || '', opts);
      await recognizeAll(pool, jobs);
    }
    for (const j of jobs) j.gen = noCache ? -1 : g;
    return pool.length;
  }
  // 這一行可以寫進快取嗎：辨識完、而且辨識途中沒換過引擎
  const cacheable = j => !j.cached && j.gen === gen;

  function cropFrom(bmp, rect) {
    const w = Math.max(1, Math.round(rect.w)), h = Math.max(1, Math.round(rect.h));
    const oc = new OffscreenCanvas(w, h);
    const g = oc.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, rect.x, rect.y, rect.w, rect.h, 0, 0, w, h);
    const id = g.getImageData(0, 0, w, h);
    return { data: id.data, width: w, height: h };
  }

  // 給 Tesseract 的圖：前處理後已經是灰階，直接包成 PGM（不用壓縮，比編 PNG 快很多；Leptonica 讀得懂）
  function toBlob(img) {
    const { width: w, height: h, data: d } = img;
    const head = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`);
    const out = new Uint8Array(head.length + w * h);
    out.set(head);
    for (let i = 0, p = 0, o = head.length; i < w * h; i++, p += 4) out[o + i] = d[p];
    return new Blob([out], { type: 'image/x-portable-graymap' });
  }

  // ---------- 行快取：同一行字（不管在畫面哪個位置）辨識一次就好 ----------
  const cache = new Map();
  const CACHE_MAX = 600;
  function bandKey(img) {
    // 遊戲畫面有會動的雜訊顆粒，逐像素比對幾乎每次都不一樣 → 切成 4×4 小格，比「墨水量」分 4 階
    const W = img.width, H = img.height, d = img.data, B = 4;
    let h = 0x811c9dc5 ^ W ^ (H << 16);
    for (let by = 0; by < H; by += B) for (let bx = 0; bx < W; bx += B) {
      let ink = 0, n = 0;
      for (let y = by; y < Math.min(H, by + B); y++) for (let x = bx; x < Math.min(W, bx + B); x++) { if (d[(y * W + x) * 4] < 128) ink++; n++; }
      h ^= Math.min(3, Math.floor(ink / n * 4 + 0.25)); h = Math.imul(h, 0x01000193);
    }
    return W + 'x' + H + ':' + (h >>> 0).toString(36);
  }
  function cacheGet(k) { if (!cache.has(k)) return undefined; const v = cache.get(k); cache.delete(k); cache.set(k, v); return v; }
  function cacheSet(k, v) { cache.set(k, v); if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value); }

  // 把一批行影像丟給 worker 池（每個 worker 一次處理一行）
  async function recognizeAll(pool, jobs) {
    let next = 0;
    const run = async w => {
      while (next < jobs.length) {
        const j = jobs[next++];
        const blob = await toBlob(j.img);
        let r = await w.recognize(blob);
        if (!r.data.text.trim() && j.h >= 20) {
          // 有些粗體短行在「單行」模式會被版面分析當成圖片、整行回傳空白；改用「原始單行」再試一次
          await w.setParameters({ tessedit_pageseg_mode: '13' });
          try { r = await w.recognize(blob); } finally { await w.setParameters({ tessedit_pageseg_mode: '7' }); }
        }
        j.text = r.data.text.replace(/\n+/g, ' ').trim();
        j.conf = r.data.confidence;
      }
    };
    await Promise.all(pool.map(run));
  }

  // 前處理 → 切行，回傳待辨識的行（命中快取的直接帶文字）
  // toClient(x, y)：裁切圖上的座標 → 網頁座標（點選項用）。點的位置＝行首往右一點、行高中間
  // 一行裡離得很遠的右邊小塊（選項列最右邊的「說出來／已說出」按鈕）：切開分別辨識。
  // 黏在一起讀會把按鈕的字接在選項後面（「穿過一排空隔間已說出」），中間空一大段也容易漏字。
  // 回傳 [左半, 右半]（右半帶 side: true）；不用切就回傳 [原本的]
  function splitSide(o, b) {
    const W = o.width, d = o.data, h = b.h;
    let gapS = -1, gapE = -1, run = 0, runS = 0;
    for (let x = b.x0; x <= b.x1; x++) {
      let n = 0;
      for (let y = b.y0; y <= b.y1 && n < 2; y++) if (d[(y * W + x) * 4] < 128) n++;
      if (n < 2) { if (!run) runS = x; run++; }
      else { if (run > gapE - gapS) { gapS = runS; gapE = x; } run = 0; }
    }
    if (gapS < 0 || gapE - gapS < 6 * h) return [b];
    if (b.x1 - gapE > 8 * h || gapS - b.x0 < h) return [b];
    return [Object.assign({}, b, { x1: gapS - 1 }), Object.assign({}, b, { x0: gapE, side: true })];
  }
  // 右邊那一小塊是不是按鈕（不要接回去）：「說出來」「已說出」，或被上下切一半讀成的怪字。
  // 也包含辨識不出來的一兩個怪字（Tesseract 常把按鈕讀成亂碼）；有數字的（例如機率）和「跟隨多數」留著
  const isSideButton = t => { const c = String(t || '').replace(/\s/g, ''); if (/\d|多數|跟隨/.test(c)) return false; return c.length <= 3 || (c.length <= 5 && /說|出來|已[說説]/.test(c)); };

  function prepLines(img, targetWidth, maxLines, toClient, split) {
    const o = Pre.toOcrImage(img, { targetWidth });
    const k = img.width / o.width;
    let bands = Pre.segmentLines(o);
    if (maxLines && bands.length > maxLines) bands = bands.slice(-maxLines); // 選項在最下面，保留下半部
    const mk = (b, withPos) => {
      const bi = Pre.bandImage(o, b);
      const key = bandKey(bi);
      const hit = cacheGet(key);
      const pos = withPos && toClient ? toClient((b.x0 + Math.min(40, (b.x1 - b.x0) / 2)) * k, ((b.y0 + b.y1) / 2) * k) : null;
      const j = hit ? { h: b.h, key, text: hit.text, conf: hit.conf, cached: true } : { h: b.h, key, img: bi };
      // PaddleOCR 吃原色圖比較準：同一行、同樣留白，從還沒黑白化的裁切圖切（記下範圍，辨識時才切）
      if (!hit) {
        const cx0 = Math.max(0, (b.x0 - 16) * k), cy0 = Math.max(0, (b.y0 - 8) * k);
        j.src = img; j.crect = [cx0, cy0, (b.x1 + 17) * k - cx0, (b.y1 + 9) * k - cy0];
      }
      if (pos) {
        j.x = Math.round(pos.x); j.y = Math.round(pos.y);
        // 整行的左右邊界與上下緣（網頁座標）：一行裡黏了好幾個按鈕時，用來推算某幾個字的位置
        const a = toClient(b.x0 * k, b.y0 * k), z = toClient(b.x1 * k, b.y1 * k);
        j.xl = Math.round(a.x); j.xr = Math.round(z.x); j.yt = Math.round(a.y); j.yb = Math.round(z.y);
      }
      j.cy0 = Math.floor(b.y0 * k); j.cy1 = Math.ceil(b.y1 * k); // 這一行在裁切圖上的上下範圍
      return j;
    };
    const out = [];
    for (const b of bands) {
      const j = mk(b, true);
      out.push(j);
      // 最右邊離很遠的一小塊（可能是「說出來／已說出」按鈕）：先單獨辨識它；確定是按鈕，這一行就改用去掉它的版本
      const parts = split ? splitSide(o, b) : [b];
      if (parts.length === 2) { j.trim = () => mk(parts[0], true); const sd = mk(parts[1], false); sd.sideOf = j; out.push(sd); }
    }
    return out;
  }

  function finish(jobs) {
    const out = [];
    let confSum = 0;
    for (const j of jobs) {
      if (cacheable(j)) cacheSet(j.key, { text: j.text, conf: j.conf });
      if (j.sideOf) continue;      // 右邊的小塊只拿來判斷是不是按鈕，不算一行
      if (j.text) { out.push(j.x != null ? { text: j.text, h: j.h, x: j.x, y: j.y, xl: j.xl, xr: j.xr, yt: j.yt, yb: j.yb } : { text: j.text, h: j.h }); confSum += j.conf; }
    }
    out.conf = out.length ? Math.round(confSum / out.length) : 0;
    return out;
  }

  const tabState = {};

  function geometry(bmp, layout) {
    const sx = bmp.width / layout.vw, sy = bmp.height / layout.vh;
    const C = layout.canvas;
    const rectOf = r => ({
      x: (C.x + r.x0 * C.w) * sx, y: (C.y + r.y0 * C.h) * sy,
      w: (r.x1 - r.x0) * C.w * sx, h: (r.y1 - r.y0) * C.h * sy,
    });
    // 裁切圖座標 → 網頁座標
    const mapper = rect => (x, y) => ({ x: (rect.x + x) / sx, y: (rect.y + y) / sy });
    return { rectOf, mapper };
  }

  // 只辨識一塊範圍（例如背包視窗的屬性區），回傳 [{text, h, x, y}]
  async function ocrRegion(bmp, layout, region, opts) {
    opts = opts || {};
    const { rectOf, mapper } = geometry(bmp, layout);
    const rect = rectOf(region);
    const img = cropFrom(bmp, rect);
    await ready(opts);
    const jobs = prepLines(img, Math.max(opts.targetWidth || 1200, img.width), opts.maxLines || 30, mapper(rect));
    await recognizeJobs(jobs.filter(j => !j.cached), opts);
    return finish(jobs).slice();
  }

  // 在背包畫面裡找「屬性」那幾條黃色方塊，回傳屬性區的範圍（畫布比例）；找不到回傳 null。
  // 背包的版面會隨視窗比例變，固定範圍在某些視窗大小會切歪，所以用方塊的位置來定位。
  function findSheetRegion(bmp, layout) {
    const { rectOf } = geometry(bmp, layout);
    const area = { x0: 0, y0: 0.04, x1: 0.55, y1: 0.98 };
    const rect = rectOf(area);
    const img = cropFrom(bmp, rect);
    const W = img.width, H = img.height, d = img.data;
    const ch = rect.h / (area.y1 - area.y0); // 畫布高度（截圖像素）
    const mask = new Uint8Array(W * H);
    for (let i = 0, p = 0; i < mask.length; i++, p += 4) if (Pre.isYellow(d[p], d[p + 1], d[p + 2])) mask[i] = 1;
    const minS = Math.max(4, ch * 0.007), maxS = ch * 0.045;
    const boxes = [];
    const stack = [];
    for (let s = 0; s < mask.length; s++) {
      if (mask[s] !== 1) continue;
      let x0 = W, x1 = 0, y0 = H, y1 = 0, n = 0;
      mask[s] = 2; stack.push(s);
      while (stack.length) {
        const i = stack.pop(), x = i % W, y = (i - x) / W;
        n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && mask[i - 1] === 1) { mask[i - 1] = 2; stack.push(i - 1); }
        if (x < W - 1 && mask[i + 1] === 1) { mask[i + 1] = 2; stack.push(i + 1); }
        if (y > 0 && mask[i - W] === 1) { mask[i - W] = 2; stack.push(i - W); }
        if (y < H - 1 && mask[i + W] === 1) { mask[i + W] = 2; stack.push(i + W); }
      }
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      // 實心、接近正方形、大小合理的才算方塊（字的筆畫不是實心）
      if (w >= minS && h >= minS && w <= maxS && h <= maxS && Math.abs(w - h) <= 0.35 * Math.max(w, h) && n >= 0.75 * w * h) {
        boxes.push({ x0, x1, cy: (y0 + y1) / 2, s: (w + h) / 2 });
      }
    }
    if (boxes.length < 3) return null;
    // 依高度分成一列一列
    boxes.sort((a, b) => a.cy - b.cy);
    const rows = [];
    for (const b of boxes) {
      const r = rows[rows.length - 1];
      if (r && Math.abs(b.cy - r.cy) < b.s * 0.5) { r.n++; r.left = Math.min(r.left, b.x0); r.s = (r.s * (r.n - 1) + b.s) / r.n; }
      else rows.push({ cy: b.cy, left: b.x0, n: 1, s: b.s });
    }
    // 屬性條都從同一個 x 開始：找出最多列共用的起點
    let best = null;
    for (const r of rows) {
      const same = rows.filter(o => Math.abs(o.left - r.left) <= r.s * 0.6 && Math.abs(o.s - r.s) <= r.s * 0.3);
      if (!best || same.length > best.length) best = same;
    }
    if (!best || best.length < 3) return null;
    const s = best.reduce((a, r) => a + r.s, 0) / best.length;
    const gaps = [];
    for (let i = 1; i < best.length; i++) gaps.push(best[i].cy - best[i - 1].cy);
    gaps.sort((a, b) => a - b);
    const pitch = gaps[0] > s ? gaps[0] : s * 2; // 最小的間距＝一列的高度（中間可能有 0 分沒方塊的列）
    if (best[best.length - 1].cy - best[0].cy > pitch * 6.5) return null; // 不像同一塊屬性區
    const left = best.reduce((a, r) => a + r.left, 0) / best.length;
    const top = best[0].cy - pitch * 2.6;                                     // 往上多抓「屬性」標題（和 0 分的力量列）
    const bottom = Math.max(best[best.length - 1].cy, best[0].cy + pitch * 5) + pitch * 1.4;   // 0.8 太貼：最後一列（0 分的魅力）碰到下緣會被當成切一半的行丟掉
    const px0 = Math.max(0, left - s * 7), px1 = Math.min(W, left + s * 16);
    const py0 = Math.max(0, top), py1 = Math.min(H, bottom);
    // 換回畫布比例
    const C = layout.canvas, sx = bmp.width / layout.vw, sy = bmp.height / layout.vh;
    const fx = px => (rect.x + px) / sx, fy = py => (rect.y + py) / sy;
    return {
      x0: (fx(px0) - C.x) / C.w, x1: (fx(px1) - C.x) / C.w,
      y0: (fy(py0) - C.y) / C.h, y1: (fy(py1) - C.y) / C.h,
      rows: best.length, square: Math.round(s),
    };
  }

  // 找出某個底色的「列表框」所在的直欄（背包右側的裝備／物品清單、販賣機的商品卡片）。
  // color：[r,g,b] 或多個顏色 [[r,g,b],...]（例如販賣機選中的卡片會變黃），tol：容許差；
  // opts.colFrac：一欄至少多少比例的列是這個底色；opts.rowFrac：一列至少多少比例是底色才算在框裡。
  // 回傳 [{x0,x1,rows:[{y0,y1}]}]（畫布比例），由左到右。
  function findBoxColumns(bmp, layout, area, color, tol, opts) {
    tol = tol || 7;
    opts = opts || {};
    const cols = Array.isArray(color[0]) ? color : [color];
    const { rectOf } = geometry(bmp, layout);
    const rect = rectOf(area);
    const img = cropFrom(bmp, rect);
    const W = img.width, H = img.height, d = img.data;
    const hit = (x, y) => { const p = (y * W + x) * 4; return cols.some(c => Math.abs(d[p] - c[0]) <= tol && Math.abs(d[p + 1] - c[1]) <= tol && Math.abs(d[p + 2] - c[2]) <= tol); };
    const colCnt = new Uint32Array(W);
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x++) if (hit(x, y)) colCnt[x]++;
    const need = (H / 2) * (opts.colFrac || 0.2);
    const runs = [];
    let s = -1, gap = 0;
    for (let x = 0; x <= W; x++) {
      const on = x < W && colCnt[x] >= need;
      if (on) { if (s < 0) s = x; gap = 0; }
      else if (s >= 0 && ++gap > 6) { runs.push([s, x - gap]); s = -1; gap = 0; }
    }
    const C = layout.canvas, sx = bmp.width / layout.vw, sy = bmp.height / layout.vh;
    const fx = px => ((rect.x + px) / sx - C.x) / C.w, fy = py => ((rect.y + py) / sy - C.y) / C.h;
    return runs.filter(([a, b]) => b - a >= W * 0.12).map(([a, b]) => {
      // 這一欄裡一個一個的框（每一列）
      const rows = [];
      let r0 = -1;
      for (let y = 0; y <= H; y++) {
        let n = 0;
        if (y < H) for (let x = a; x <= b; x += 3) if (hit(x, y)) n++;
        const on = y < H && n >= ((b - a) / 3) * (opts.rowFrac || 0.5);
        if (on && r0 < 0) r0 = y;
        if (!on && r0 >= 0) { if (y - r0 >= 6) rows.push({ y0: fy(r0), y1: fy(y) }); r0 = -1; }
      }
      return { x0: fx(a), x1: fx(b), rows };
    });
  }

  // 整塊交給 Tesseract 自己找行（PSM 6）：版面擠在一起、切行會黏成一行時用（例如隊伍卡）
  async function ocrBlock(bmp, layout, region, opts) {
    opts = opts || {};
    const { rectOf } = geometry(bmp, layout);
    const img = cropFrom(bmp, rectOf(region));
    const o = Pre.toOcrImage(img, { targetWidth: Math.max(opts.targetWidth || 1000, img.width), dark: !!opts.dark });
    const pool = await getPool(opts.base || '', opts);
    const w = pool[pool.length - 1];
    await w.setParameters({ tessedit_pageseg_mode: opts.psm || '6' });
    try { return (await w.recognize(await toBlob(o))).data.text; }
    finally { await w.setParameters({ tessedit_pageseg_mode: '7' }); }
  }

  // 背包視窗的屬性區：方塊塗掉再 OCR，另外數每一列的黃色方塊 → [{text, h, squares}]
  async function readSheet(bmp, layout, region, opts) {
    opts = opts || {};
    const { rectOf } = geometry(bmp, layout);
    const img = cropFrom(bmp, rectOf(region));
    await ready(opts);
    const jobs = prepLines(Pre.blankYellow(img), Math.max(1200, img.width), 30, null);
    await recognizeJobs(jobs.filter(j => !j.cached), opts);
    for (const j of jobs) if (cacheable(j)) cacheSet(j.key, { text: j.text, conf: j.conf });
    return jobs.filter(j => j.text).map(j => ({ text: j.text, h: j.h, squares: Pre.countSquares(img, j.cy0, j.cy1) }));
  }

  // layout：{ vw, vh, canvas:{x,y,w,h}（CSS px）, regions:{main, header, party?}（畫布比例）}
  async function process(bmp, layout, opts) {
    opts = opts || {};
    const { rectOf, mapper } = geometry(bmp, layout);
    const mainRect = rectOf(layout.regions.main);
    const main = cropFrom(bmp, mainRect);

    // 畫面沒變、或文字還在逐字出現（跟上一張不一樣）就先不做 OCR
    const key = opts.key || 'default';
    const st = tabState[key] || (tabState[key] = {});
    // opts.thumb：同一刻先用 JPEG 截圖看過（peek）的縮圖。JPEG 和 PNG 的縮圖會有些微差異，
    // 所以「畫面有沒有變」一律拿 JPEG 的縮圖互相比，不混著比
    const thumb = opts.thumb || Pre.thumbHash(main);
    if (!opts.thumb) {
      const changed = Pre.thumbDiff(thumb, st.lastOcrThumb); // 跟上次 OCR 時比，有幾格變了
      const moving = Pre.thumbDiff(thumb, st.prevThumb);     // 跟一秒前比（文字還在逐字出現）
      st.prevThumb = thumb;
      st.movingRuns = moving >= 2 ? (st.movingRuns || 0) + 1 : 0;
      // 一直在動（例如有動畫的區塊）超過 3 次也照樣辨識，不要卡住
      if (!opts.force && (changed < 2 || (moving >= 2 && st.movingRuns <= 3))) {
        return { skipped: true, reason: changed < 2 ? 'unchanged' : 'animating' };
      }
      // peek：只看要不要辨識；要的話呼叫端會再截一張 PNG、帶著這個縮圖來辨識
      if (opts.peek) return { skipped: false, peek: true, thumb };
    }
    const header = cropFrom(bmp, rectOf(layout.regions.header));
    const party = layout.regions.party ? cropFrom(bmp, rectOf(layout.regions.party)) : null;

    await ready(opts);
    const t0 = performance.now();
    const mainJobs = prepLines(main, 1800, 26, mapper(mainRect), true);
    const headJobs = prepLines(header, Math.max(900, header.width), 3);
    const partyJobs = party ? prepLines(party, Math.max(1000, party.width), 6) : [];
    // 先辨識選項列最右邊的小塊：是按鈕（說出來／已說出）的話，那一行改用去掉按鈕的版本，不然照舊整行讀
    const sides = mainJobs.filter(j => j.sideOf);
    if (sides.some(j => !j.cached)) await recognizeJobs(sides.filter(j => !j.cached), opts);
    for (const sd of sides) {
      if (!isSideButton(sd.text)) continue;
      const m = sd.sideOf, t = m.trim();
      for (const k2 of ['text', 'conf', 'cached', 'img', 'src', 'crect', 'gen']) delete m[k2];
      Object.assign(m, t);
    }
    const todo = [...mainJobs, ...headJobs, ...partyJobs].filter(j => !j.cached && !j.sideOf);
    const workers = await recognizeJobs(todo, opts);
    st.lastOcrThumb = thumb;
    const mainLines = finish(mainJobs);
    return {
      main: mainLines.slice(), header: finish(headJobs).slice(), party: finish(partyJobs).slice(),
      conf: mainLines.conf, ms: Math.round(performance.now() - t0),
      lines: mainJobs.length + headJobs.length + partyJobs.length, fresh: todo.length,
      workers, engine: activeEngine(), gpu: activeEngine() === 'paddle' && paddleGpu, size: `${main.width}x${main.height}`,
    };
  }

  // 小幫手被重新載入、這一份程式失效了：關掉所有辨識 worker（不然舊版的 PaddleOCR 一直佔著顯示卡，新版載不起來）
  function shutdown() { dropTess(); dropPaddle(); }

  root.HulinOcr = { shutdown, process, ocrRegion, ocrBlock, readSheet, findSheetRegion, findBoxColumns, getPool, setEngine, engineInfo, resetCache, setLowMem, lowMem, isOom, noteOom };
})(typeof globalThis !== 'undefined' ? globalThis : this);
