// 影像前處理：把遊戲畫面（深色底、淺色字）轉成 OCR 比較好讀的「白底黑字」。
// 純函式，輸入/輸出都是 {data: Uint8ClampedArray(RGBA), width, height}，
// 擴充功能（OffscreenCanvas）和 Node 測試（sharp）共用。
(function (root) {
  'use strict';

  function crop(img, x, y, w, h) {
    x = Math.max(0, Math.round(x)); y = Math.max(0, Math.round(y));
    w = Math.min(img.width - x, Math.round(w)); h = Math.min(img.height - y, Math.round(h));
    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) {
      const src = ((y + row) * img.width + x) * 4;
      out.set(img.data.subarray(src, src + w * 4), row * w * 4);
    }
    return { data: out, width: w, height: h };
  }

  // 雙線性縮放（灰階單通道）
  function resizeGray(gray, w, h, nw, nh) {
    const out = new Float32Array(nw * nh);
    const sx = w / nw, sy = h / nh;
    // 每一欄的來源位置與權重先算好（每一列都一樣）
    const X0 = new Int32Array(nw), X1 = new Int32Array(nw), DX = new Float64Array(nw);
    for (let i = 0; i < nw; i++) {
      const fx = Math.max(0, (i + 0.5) * sx - 0.5);
      X0[i] = Math.min(w - 1, Math.floor(fx)); X1[i] = Math.min(w - 1, X0[i] + 1); DX[i] = fx - X0[i];
    }
    for (let j = 0; j < nh; j++) {
      const fy = Math.max(0, (j + 0.5) * sy - 0.5);
      const y0 = Math.min(h - 1, Math.floor(fy)), y1 = Math.min(h - 1, y0 + 1), dy = fy - y0;
      const r0 = y0 * w, r1 = y1 * w, o = j * nw;
      for (let i = 0; i < nw; i++) {
        const x0 = X0[i], x1 = X1[i], dx = DX[i];
        const a = gray[r0 + x0], b = gray[r0 + x1], c = gray[r1 + x0], d = gray[r1 + x1];
        out[o + i] = (a * (1 - dx) + b * dx) * (1 - dy) + (c * (1 - dx) + d * dx) * dy;
      }
    }
    return out;
  }

  // 主流程：亮度取 RGB 最大值（彩色字也算亮）→ 依局部背景做對比拉伸 → 反相成白底黑字 → 縮放到目標寬度
  function toOcrImage(img, opts) {
    opts = opts || {};
    const targetWidth = opts.targetWidth || 1800;
    const { width: w, height: h, data } = img;
    // 兩種亮度：RGB 最大值（彩色字也算亮），RGB 最小值（金色底的選中列裡，白字和金底差最多）
    const gMax = new Uint8Array(w * h), gMin = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < w * h; i++, p += 4) {
      const r = data[p], g = data[p + 1], b = data[p + 2];
      gMax[i] = r > g ? (r > b ? r : b) : (g > b ? g : b);
      gMin[i] = r < g ? (r < b ? r : b) : (g < b ? g : b);
    }
    // 一列裡第 k 小的值：亮度只有 0～255，用直方圖找（跟排序後取第 k 個完全一樣，但快很多）
    const hist = new Uint32Array(256);
    const rowRank = (arr, y, ...fracs) => {
      hist.fill(0);
      for (let x = y * w, e = x + w; x < e; x++) hist[arr[x]]++;
      return fracs.map(f => {
        const k = Math.floor(w * f);
        let v = 0, c = hist[0];
        while (c <= k && v < 255) c += hist[++v];
        return v;
      });
    };
    const rowStats = (arr, y) => { const [bg, hi] = rowRank(arr, y, 0.35, 0.995); return { bg, hi }; };
    // 每一列先決定用哪個通道：背景偏亮（金色選中列）就用最小值通道
    const useMin = new Uint8Array(h);
    for (let y = 0; y < h; y++) useMin[y] = rowStats(gMax, y).bg > 95 ? 1 : 0;
    // 平滑：選中列是一整塊，避免單列跳來跳去
    const useMinS = new Uint8Array(h);
    for (let y = 0; y < h; y++) {
      let s = 0, n = 0;
      for (let k = Math.max(0, y - 4); k <= Math.min(h - 1, y + 4); k++) { s += useMin[k]; n++; }
      useMinS[y] = s * 2 > n ? 1 : 0;
    }
    const out = new Float32Array(w * h);
    if (opts.dark) {
      // 深色字、淺色底（例如戰鬥中輪到你時變成金色的隊伍卡）：比背景暗的才是字
      for (let y = 0; y < h; y++) {
        const [bg, lo] = rowRank(gMax, y, 0.6, 0.005);
        const span = Math.max(60, bg - lo);
        for (let x = 0; x < w; x++) {
          const v = Math.min(1, Math.max(0, (bg - gMax[y * w + x]) / span));
          out[y * w + x] = 255 - v * 255;
        }
      }
    } else
    for (let y = 0; y < h; y++) {
      const arr = useMinS[y] ? gMin : gMax;
      const st = rowStats(arr, y);
      const bg = st.bg, hi = Math.max(bg + 60, st.hi);
      for (let x = 0; x < w; x++) {
        let v = (arr[y * w + x] - bg) / (hi - bg); // 0 = 背景, 1 = 文字
        v = Math.min(1, Math.max(0, v));
        out[y * w + x] = 255 - v * 255; // 反相：白底黑字
      }
    }
    let nw = w, nh = h, res = out;
    if (Math.abs(w - targetWidth) / w > 0.1) {
      nw = targetWidth; nh = Math.round(h * targetWidth / w);
      res = resizeGray(out, w, h, nw, nh);
    }
    const rgba = new Uint8ClampedArray(nw * nh * 4);
    for (let i = 0, p = 0; i < nw * nh; i++, p += 4) {
      const v = res[i];
      rgba[p] = rgba[p + 1] = rgba[p + 2] = v; rgba[p + 3] = 255;
    }
    return { data: rgba, width: nw, height: nh };
  }

  // 低解析度縮圖（判斷畫面有沒有變）
  // 畫面「文字指紋」：每格裡亮字（最亮通道 > 150）的比例。
  // 遊戲整個畫面蓋著會動的雜訊顆粒、背景的 3D 場景燈光也會閃，直接比亮度每一張都不一樣；
  // 只看亮字就穩定（靜止畫面每格最多差 12/255），字一變就會有好幾格差很多。
  function thumbHash(img, cols, rows) {
    cols = cols || 48; rows = rows || 32;
    const out = new Uint8Array(cols * rows);
    const cw = img.width / cols, ch = img.height / rows, d = img.data, W = img.width;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      let e = 0, n = 0;
      const x0 = Math.floor(c * cw), y0 = Math.floor(r * ch);
      const x1 = Math.floor((c + 1) * cw), y1 = Math.floor((r + 1) * ch);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x += 2) {
        const p = (y * W + x) * 4;
        if (Math.max(d[p], d[p + 1], d[p + 2]) > 150) e++;
        n++;
      }
      out[r * cols + c] = n ? Math.round(e / n * 255) : 0;
    }
    return out;
  }

  // 有幾格明顯不一樣（> 24/255）；沒有上一張就當作全部都變了
  function thumbDiff(a, b) {
    if (!a || !b || a.length !== b.length) return 9999;
    let n = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 24) n++;
    return n;
  }

  // 用水平投影把（白底黑字）影像切成一行一行：回傳 [{y0, y1, h, x0, x1}]
  function segmentLines(img) {
    const { width: w, height: h, data } = img;
    const xEnd = Math.floor(w * 0.985); // 右邊捲軸不算
    // 判斷「這一列有字」只看 3%~80% 的寬度：左邊是選項框的直框線，右側的頭像、按鈕會跨行
    const xInk0 = Math.floor(w * 0.03), xInk = Math.floor(w * 0.8);
    // 直的框線不是字：一欄裡連續的墨水比好幾行字還高、或幾乎從上到下都有，算行的時候不算，
    // 不然行與行之間永遠有墨水，整張圖會黏成一行
    const colInk = new Int32Array(w), colRun = new Int32Array(w), cur = new Int32Array(w);
    for (let y = 0; y < h; y++) for (let x = xInk0; x < xInk; x++) {
      if (data[(y * w + x) * 4] < 128) { colInk[x]++; if (++cur[x] > colRun[x]) colRun[x] = cur[x]; }
      else cur[x] = 0;
    }
    const maxRun = Math.max(60, h / 10); // 一個字大約 30～50 px 高
    const skipCol = new Uint8Array(w);
    for (let x = xInk0; x < xInk; x++) {
      if (colInk[x] > h * 0.7 || colRun[x] > maxRun) {
        for (let k = Math.max(0, x - 2); k <= Math.min(w - 1, x + 2); k++) skipCol[k] = 1; // 連同反鋸齒的邊
      }
    }
    const ink = new Int32Array(h);
    for (let y = 0; y < h; y++) {
      let n = 0;
      for (let x = xInk0; x < xInk; x++) if (!skipCol[x] && data[(y * w + x) * 4] < 128) n++;
      ink[y] = n;
    }
    const minInk = Math.max(3, Math.floor(w * 0.002));
    const isInk = y => ink[y] >= minInk && ink[y] < (xInk - xInk0) * 0.6; // 太滿的是框線
    let bands = [];
    let y = 0;
    while (y < h) {
      if (!isInk(y)) { y++; continue; }
      let y1 = y, gap = 0;
      while (y1 + 1 < h && (isInk(y1 + 1) || (gap < 2 && y1 + 2 < h && isInk(y1 + 2)))) { if (!isInk(y1 + 1)) gap++; y1++; }
      // 碰到上下邊緣的是被切一半的行，丟掉
      if (y1 - y + 1 >= 8 && y > 2 && y1 < h - 3) bands.push({ y0: y, y1 });
      y = y1 + 1;
    }
    // 太高的行（兩行黏在一起）從最空的那一列拆開
    const hs = bands.map(b => b.y1 - b.y0 + 1).sort((a, b) => a - b);
    const medH = hs.length ? hs[Math.floor(hs.length / 2)] : 0;
    const split = [];
    for (const b of bands) {
      const bh = b.y1 - b.y0 + 1;
      if (medH && bh > medH * 1.55) {
        let best = -1, bestInk = Infinity, avg = 0;
        for (let yy = b.y0; yy <= b.y1; yy++) avg += ink[yy];
        avg /= bh;
        for (let yy = b.y0 + Math.floor(bh * 0.25); yy <= b.y1 - Math.floor(bh * 0.25); yy++) {
          if (ink[yy] < bestInk) { bestInk = ink[yy]; best = yy; }
        }
        if (best > 0 && bestInk < avg * 0.25) {
          split.push({ y0: b.y0, y1: best - 1 }, { y0: best + 1, y1: b.y1 });
          continue;
        }
      }
      split.push(b);
    }
    bands = split.filter(b => b.y1 - b.y0 + 1 >= 8);
    // 每一行的左右範圍
    for (const b of bands) {
      let x0 = xEnd, x1 = 0;
      for (let yy = b.y0; yy <= b.y1; yy++) for (let x = 0; x < xEnd; x++) {
        if (data[(yy * w + x) * 4] < 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
      }
      b.h = b.y1 - b.y0 + 1; b.x0 = x0; b.x1 = x1;
    }
    return bands;
  }

  // 從影像切出一行（上下左右留白）
  function bandImage(img, b, pad) {
    pad = pad == null ? 8 : pad;
    const y0 = Math.max(0, b.y0 - pad), y1 = Math.min(img.height - 1, b.y1 + pad);
    const x0 = Math.max(0, b.x0 - pad * 2), x1 = Math.min(img.width - 1, b.x1 + pad * 2);
    return crop(img, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }

  // 屬性條的實心方塊是飽和的黃色（名稱、數字是米白色，加成是綠色）
  const isYellow = (r, g, b) => r > 140 && g > 110 && b < g * 0.65 && r - b > 80;

  // 把黃色方塊塗成背景色，OCR 才不會把方塊認成亂碼
  function blankYellow(img) {
    const d = new Uint8ClampedArray(img.data);
    for (let p = 0; p < d.length; p += 4) {
      if (isYellow(d[p], d[p + 1], d[p + 2])) { d[p] = 40; d[p + 1] = 34; d[p + 2] = 18; }
    }
    return { data: d, width: img.width, height: img.height };
  }

  // 數一列（y0~y1）裡有幾個實心黃方塊：取中間幾條掃描線，數黃色連續段
  function countSquares(img, y0, y1) {
    const { width: w, data } = img;
    const h = y1 - y0 + 1;
    const counts = [];
    for (const f of [0.4, 0.5, 0.6]) {
      const y = Math.round(y0 + h * f);
      if (y < 0 || y >= img.height) continue;
      let runs = 0, len = 0;
      for (let x = 0; x <= w; x++) {
        const p = (y * w + x) * 4;
        const yel = x < w && isYellow(data[p], data[p + 1], data[p + 2]);
        if (yel) len++;
        else { if (len >= Math.max(2, h * 0.25)) runs++; len = 0; }
      }
      counts.push(runs);
    }
    counts.sort((a, b) => a - b);
    return counts.length ? counts[Math.floor(counts.length / 2)] : 0;
  }

  // 隊伍卡的血條（紅）和理智條（藍）：量長度算百分比（條上的「9/19」字太小，OCR 讀不出來）
  // img：隊伍卡範圍的像素；geom：上次量到的位置（{hpL, sanL}，0～1 的相對寬度），只有一條時靠它判斷
  // 回傳 [{ y, hp, san, hpL, sanL }]（由上到下，每張卡一筆；hp／san 是 0～1，量不到是 null）
  function partyBars(img, geom) {
    const { data, width: W, height: H } = img;
    const isRed = (r, g, b) => r > 150 && r - g > 60 && r - b > 70;
    const isBlue = (r, g, b) => b > 150 && b - r > 40 && g > 110;
    const rows = [];
    for (let y = 0; y < H; y++) {
      let rL = -1, rR = -1, bL = -1, bR = -1, rN = 0, bN = 0;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
        if (isRed(r, g, b)) { if (rL < 0) rL = x; rR = x; rN++; }
        else if (isBlue(r, g, b)) { if (bL < 0) bL = x; bR = x; bN++; }
      }
      // 太稀疏的（頭像、文字）不算：紅／藍點要佔那一段的 6 成以上
      const red = rL >= 0 && rN > 0.6 * (rR - rL + 1) && rR - rL > W * 0.02 ? [rL, rR] : null;
      const blue = bL >= 0 && bN > 0.6 * (bR - bL + 1) && bR - bL > W * 0.02 ? [bL, bR] : null;
      rows.push({ y, red, blue });
    }
    // 連續幾行都有條＝一張卡的血條那一列
    const bands = [];
    let cur = null;
    for (const r of rows) {
      const has = r.red || (r.blue && (r.blue[1] - r.blue[0] > W * 0.12 || (geom && Math.abs(r.blue[0] / W - geom.sanL) < 0.02)));
      if (has) { if (!cur) { cur = { y0: r.y, rows: [] }; bands.push(cur); } cur.rows.push(r); }
      else cur = null;
    }
    const out = [];
    for (const bd of bands) {
      if (bd.rows.length < 3) continue;
      const mid = bd.rows.slice(Math.floor(bd.rows.length * 0.25), Math.ceil(bd.rows.length * 0.75));
      const med = arr => { const v = arr.filter(x => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
      // 右端用整條的最大值：條上「16/16」這種字會蓋住中間幾行的右半段
      const mx = arr => { const v = arr.filter(x => x != null); return v.length ? Math.max(...v) : null; };
      const rL = med(mid.map(r => r.red && r.red[0])), rR = rL == null ? null : mx(bd.rows.map(r => r.red && r.red[1]));
      const bL = med(mid.map(r => r.blue && r.blue[0])), bR = bL == null ? null : mx(bd.rows.map(r => r.blue && r.blue[1]));
      let hpL = geom ? geom.hpL * W : null, sanL = geom ? geom.sanL * W : null;
      // 紅條在藍條左邊、兩條都在：這張卡的位置可以直接量
      if (rL != null && bL != null && bL > rR) { hpL = rL; sanL = bL; }
      if (hpL == null || sanL == null || sanL - hpL < W * 0.15) { out.push({ y: bd.y0, hp: null, san: null }); continue; }
      const len = sanL - hpL;
      const near = (a, b) => a != null && Math.abs(a - b) < W * 0.02;
      const hp = near(rL, hpL) && rR < sanL ? Math.min(1, (rR - rL + 1) / len * 1.03) : (near(bL, sanL) ? 0 : null);
      const san = near(bL, sanL) ? Math.min(1, (bR - bL + 1) / len * 1.03) : (near(rL, hpL) ? 0 : null);
      // 血條下面的兩條小條：左半＝飢餓（米黃）、右半＝口渴（淺藍）；各約血條長度的 48%
      const yEnd = bd.y0 + bd.rows.length - 1, hb = bd.rows.length;
      const isTan = (r, g, b) => r > 170 && g > 125 && b < 160 && r - b > 55 && r - g > 15 && r - g < 75;
      const runIn = (y, xa, xb, test) => {
        let L = -1, R = -1, n = 0;
        for (let x = Math.max(0, Math.round(xa)); x < Math.min(W, Math.round(xb)); x++) {
          const i = (y * W + x) * 4;
          if (test(data[i], data[i + 1], data[i + 2])) { if (L < 0) L = x; R = x; n++; }
        }
        return L >= 0 && n > 0.6 * (R - L + 1) ? [L, R] : null;
      };
      const tl = len * 0.48;
      let fR = null, wL = null, wR = null, found = false;
      for (let y = yEnd + 1; y < Math.min(H, yEnd + 1 + hb * 3); y++) {
        const f = runIn(y, hpL - W * 0.01, hpL + len * 0.5, (r, g, b) => isTan(r, g, b) || isRed(r, g, b));
        const w = runIn(y, hpL + len * 0.5, hpL + len + W * 0.01, isBlue);
        if (f && near(f[0], hpL)) { fR = Math.max(fR == null ? 0 : fR, f[1]); found = true; }
        if (w && Math.abs(w[0] - (hpL + len * 0.525)) < W * 0.03) { wL = wL == null ? w[0] : Math.min(wL, w[0]); wR = Math.max(wR == null ? 0 : wR, w[1]); found = true; }
      }
      const food = found ? (fR != null ? Math.min(1, (fR - hpL + 1) / tl) : 0) : null;
      const water = found ? (wR != null ? Math.min(1, (wR - wL + 1) / tl) : 0) : null;
      out.push({ y: bd.y0, hp, san, food, water, hpL: hpL / W, sanL: sanL / W });
    }
    return out;
  }

  const api = { crop, toOcrImage, thumbHash, thumbDiff, segmentLines, bandImage, blankYellow, countSquares, isYellow, partyBars };
  root.HulinPre = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
