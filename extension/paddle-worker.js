// PaddleOCR 辨識 worker：在遊戲分頁裡用 blob 建的 worker 裡執行（跟 Tesseract 一樣，不卡遊戲畫面）。
// 載入 onnxruntime-web 與 PP-OCRv6 small 辨識模型，一次辨識一行。
// 訊息：{ id, type: 'init', base } → { id, ok }；{ id, type: 'rec', data, width, height } → { id, ok, text, conf }
'use strict';
let rec = null;
self.onmessage = async e => {
  const m = e.data || {};
  try {
    if (m.type === 'init') {
      importScripts(m.base + 'vendor/ort/ort.wasm.min.js', m.base + 'lib/paddle-rec.js');
      self.ort.env.wasm.wasmPaths = m.base + 'vendor/ort/';
      self.ort.env.wasm.numThreads = 1;   // 遊戲分頁沒有跨來源隔離，多執行緒用不了
      self.ort.env.wasm.proxy = false;    // 已經在 worker 裡了
      const dir = m.base + 'vendor/paddle/v6_small/';
      rec = await self.HulinPaddle.create({ modelUrl: dir + 'inference.onnx', dictUrl: dir + 'dict.json', banUrl: dir + 's2t.json' });
      self.postMessage({ id: m.id, ok: true });
    } else if (m.type === 'rec') {
      if (!rec) throw new Error('辨識模型還沒載入');
      const r = await rec.recognize({ data: m.data, width: m.width, height: m.height });
      self.postMessage({ id: m.id, ok: true, text: r.text, conf: r.conf });
    }
  } catch (err) {
    self.postMessage({ id: m.id, ok: false, error: String((err && err.message) || err) });
  }
};
