// PaddleOCR 辨識模型（只做「一行字 → 文字」，切行沿用 HulinPre）。
// 需要先載入 onnxruntime-web（全域 ort）。輸入/輸出跟 HulinPre 一樣用 {data: RGBA, width, height}。
// 模型：PP-OCRv5／v6 的 rec ONNX；字典是從 inference.yml 的 character_dict 轉出來的 JSON 陣列。
(function (root) {
  'use strict';
  const H = 48;            // 模型輸入高度
  const MIN_W = 320;       // 官方推論的最小寬度（不足補 0）
  const MAX_W = 3200;      // 官方動態寬度上限

  // 等比縮到高 48（雙線性），轉成 BGR、(v/255-0.5)/0.5，CHW；右邊補 0
  function toTensorData(img) {
    const w = Math.max(1, Math.min(MAX_W, Math.ceil(H * img.width / img.height)));
    const W = Math.max(MIN_W, w);
    const out = new Float32Array(3 * H * W);
    const sx = img.width / w, sy = img.height / H, d = img.data, iw = img.width, ih = img.height;
    for (let j = 0; j < H; j++) {
      const fy = Math.max(0, (j + 0.5) * sy - 0.5);
      const y0 = Math.min(ih - 1, Math.floor(fy)), y1 = Math.min(ih - 1, y0 + 1), dy = fy - y0;
      for (let i = 0; i < w; i++) {
        const fx = Math.max(0, (i + 0.5) * sx - 0.5);
        const x0 = Math.min(iw - 1, Math.floor(fx)), x1 = Math.min(iw - 1, x0 + 1), dx = fx - x0;
        const p00 = (y0 * iw + x0) * 4, p01 = (y0 * iw + x1) * 4, p10 = (y1 * iw + x0) * 4, p11 = (y1 * iw + x1) * 4;
        for (let c = 0; c < 3; c++) {
          const ch = 2 - c; // BGR：第 0 通道放 B
          const v = (d[p00 + ch] * (1 - dx) + d[p01 + ch] * dx) * (1 - dy) + (d[p10 + ch] * (1 - dx) + d[p11 + ch] * dx) * dy;
          out[c * H * W + j * W + i] = (v / 255 - 0.5) / 0.5;
        }
      }
    }
    return { data: out, W };
  }

  // CTC 解碼：每個時間步取最大類別，去掉 blank（0）和連續重複；信心＝留下來的字的平均機率
  // ban：Uint8Array(C)，1＝這個類別不准輸出（例如只用在簡體的字），改取次高的
  function decode(probs, T, C, chars, ban) {
    let text = '', sum = 0, n = 0, prev = -1;
    for (let t = 0; t < T; t++) {
      const base = t * C;
      let best = 0, bv = -Infinity;
      for (let k = 0; k < C; k++) { const v = probs[base + k]; if (v > bv && !(ban && ban[k])) { bv = v; best = k; } }
      if (best !== 0 && best !== prev) {
        text += best <= chars.length ? chars[best - 1] : ' ';
        sum += bv; n++;
      }
      prev = best;
    }
    return { text: text.trim(), conf: n ? Math.round(sum / n * 100) : 0 };
  }

  // 建一個辨識器：create({ modelUrl, dictUrl, banUrl? }) → { recognize(img) → {text, conf, ms} }
  // banUrl：{ map: { 簡體字: 繁體字 } } 的 JSON，map 的鍵全部禁止輸出（模型會改選次高的字，通常就是繁體）
  async function create(opts) {
    const ort = root.ort;
    if (!ort) throw new Error('沒有載入 onnxruntime-web');
    const [modelBuf, chars, banData] = await Promise.all([
      fetch(opts.modelUrl).then(r => { if (!r.ok) throw new Error('模型載入失敗 ' + r.status); return r.arrayBuffer(); }),
      fetch(opts.dictUrl).then(r => { if (!r.ok) throw new Error('字典載入失敗 ' + r.status); return r.json(); }),
      opts.banUrl ? fetch(opts.banUrl).then(r => { if (!r.ok) throw new Error('簡體表載入失敗 ' + r.status); return r.json(); }) : null,
    ]);
    let ban = null;
    if (banData && banData.map) {
      ban = new Uint8Array(chars.length + 2);
      chars.forEach((c, i) => { if (c in banData.map) ban[i + 1] = 1; });
    }
    // opts.providers：例如 ['webgpu']（顯示卡）；預設 ['wasm']（CPU）
    const providers = opts.providers || ['wasm'];
    const session = await ort.InferenceSession.create(new Uint8Array(modelBuf), { executionProviders: providers, graphOptimizationLevel: 'all' });
    const inName = session.inputNames[0], outName = session.outputNames[0];
    let checked = false, needSoftmax = false;
    // 擴充功能用的模型最後加了「擋簡體 → 每步取最大」（ocr-bench/tools/paddle_argmax.py），輸出 hulin_idx／hulin_prob 兩個 [1, T]：
    // 不用把整張 [T, 1.8 萬類] 的機率表傳回來（顯示卡跑時這一步最花時間），簡體字也已經在模型裡擋掉
    const fast = session.outputNames.includes('hulin_idx') && session.outputNames.includes('hulin_prob');

    async function recognize(img) {
      const t0 = performance.now();
      const { data, W } = toTensorData(img);
      const res = await session.run({ [inName]: new ort.Tensor('float32', data, [1, 3, H, W]) });
      if (fast) {
        const idx = res.hulin_idx.data, prob = res.hulin_prob.data;
        let text = '', sum = 0, n = 0, prev = -1;
        for (let t = 0; t < idx.length; t++) {
          const best = Number(idx[t]);
          if (best !== 0 && best !== prev) { text += best <= chars.length ? chars[best - 1] : ' '; sum += prob[t]; n++; }
          prev = best;
        }
        return { text: text.trim(), conf: n ? Math.round(sum / n * 100) : 0, ms: performance.now() - t0 };
      }
      const o = res[outName];
      const [, T, C] = o.dims;
      if (C !== chars.length + 2) throw new Error(`字典大小不符：模型 ${C} 類，字典 ${chars.length}+2`);
      let probs = o.data;
      // 確認輸出是不是已經 softmax 過（第一次檢查就好）
      if (!checked) { let s = 0; for (let k = 0; k < C; k++) s += probs[k]; needSoftmax = Math.abs(s - 1) > 0.05; checked = true; }
      if (needSoftmax) {
        probs = new Float32Array(probs);
        for (let t = 0; t < T; t++) {
          let m = -Infinity, s = 0; const b = t * C;
          for (let k = 0; k < C; k++) m = Math.max(m, probs[b + k]);
          for (let k = 0; k < C; k++) { probs[b + k] = Math.exp(probs[b + k] - m); s += probs[b + k]; }
          for (let k = 0; k < C; k++) probs[b + k] /= s;
        }
      }
      const r = decode(probs, T, C, chars, ban);
      r.ms = performance.now() - t0;
      return r;
    }
    return { recognize, classes: chars.length + 2, providers };
  }

  const api = { create, toTensorData, decode };
  root.HulinPaddle = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
