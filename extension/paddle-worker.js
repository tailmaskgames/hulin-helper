// PaddleOCR 辨識 worker：在遊戲分頁裡用 blob 建的 worker 裡執行（跟 Tesseract 一樣，不卡遊戲畫面）。
// 載入 onnxruntime-web 與 PP-OCRv6 small 辨識模型，一次辨識一行。
// 訊息：{ id, type: 'init', base, gpu } → { id, ok, gpu }；{ id, type: 'rec', data, width, height } → { id, ok, text, conf }
// gpu：用顯示卡（WebGPU，快約 10 倍）。顯示卡版的 onnxruntime 跟 CPU 版是不同的檔案，
// 一個 worker 只能載一種，所以顯示卡版失敗時回傳錯誤（gpuFailed），由 ocr-engine.js 另開一個 CPU 版的 worker。
'use strict';
let rec = null;
// onnxruntime 的 wasm 用 gzip 壓縮存，這裡解壓後直接交給它
async function gunzip(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('onnxruntime 載入失敗 ' + r.status);
  return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
async function init(m) {
  const ortDir = m.base + 'vendor/ort/';
  const dir = m.base + 'vendor/paddle/v6_small/';
  const opts = { modelUrl: dir + 'inference.onnx', dictUrl: dir + 'dict.json', banUrl: dir + 's2t.json' };
  if (m.gpu) {
    // 顯示卡版需要 WebGPU 和 JSPI（Chrome 137 起預設開）
    if (!self.navigator.gpu) throw new Error('這個瀏覽器不能用 WebGPU');
    if (typeof WebAssembly.Suspending !== 'function') throw new Error('Chrome 版本太舊（顯示卡版需要 137 以上）');
    const adapter = await self.navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('找不到可以用的顯示卡');
    importScripts(ortDir + 'ort.jspi.min.js', m.base + 'lib/paddle-rec.js');
    self.ort.env.wasm.wasmBinary = await gunzip(ortDir + 'ort-wasm-simd-threaded.jspi.wasm.gz');
    opts.providers = ['webgpu'];
  } else {
    importScripts(ortDir + 'ort.wasm.min.js', m.base + 'lib/paddle-rec.js');
    self.ort.env.wasm.wasmBinary = await gunzip(ortDir + 'ort-wasm-simd-threaded.wasm.gz');
  }
  self.ort.env.wasm.wasmPaths = ortDir;
  self.ort.env.wasm.numThreads = 1;   // 遊戲分頁沒有跨來源隔離，多執行緒用不了
  self.ort.env.wasm.proxy = false;    // 已經在 worker 裡了
  rec = await self.HulinPaddle.create(opts);
  // 先跑一行空白圖：顯示卡版有些問題要真的跑才會出現，在這裡失敗才能改用 CPU 版
  const w = 64, h = 24, data = new Uint8ClampedArray(w * h * 4).fill(40);
  await rec.recognize({ data, width: w, height: h });
}
self.onmessage = async e => {
  const m = e.data || {};
  try {
    if (m.type === 'init') {
      await init(m);
      self.postMessage({ id: m.id, ok: true, gpu: !!m.gpu });
    } else if (m.type === 'rec') {
      if (!rec) throw new Error('辨識模型還沒載入');
      const r = await rec.recognize({ data: m.data, width: m.width, height: m.height });
      self.postMessage({ id: m.id, ok: true, text: r.text, conf: r.conf });
    }
  } catch (err) {
    self.postMessage({ id: m.id, ok: false, error: String((err && err.message) || err) });
  }
};
