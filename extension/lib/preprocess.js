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

  // 局部底色：3×3 平均（去顆粒）→ K×K 最小值（分開做水平、垂直，用單調佇列，O(像素數)）
  function localFloor(src, w, h, K) {
    const n = w * h, a = new Float32Array(n), b = new Float32Array(n);
    // 3×3 平均
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue; for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx < 0 || xx >= w) continue; s += src[yy * w + xx]; c++; } }
      a[y * w + x] = s / c;
    }
    const r = K >> 1, q = new Int32Array(Math.max(w, h));
    const slide = (get, set, len) => {
      let qh = 0, qt = 0;
      for (let i = 0; i < len + r; i++) {
        if (i < len) { const v = get(i); while (qt > qh && get(q[qt - 1]) >= v) qt--; q[qt++] = i; }
        const c = i - r;
        if (c >= 0) { while (q[qh] < c - r) qh++; set(c, get(q[qh])); }
      }
    };
    for (let y = 0; y < h; y++) slide(i => a[y * w + i], (i, v) => { b[y * w + i] = v; }, w);
    for (let x = 0; x < w; x++) slide(i => b[i * w + x], (i, v) => { a[i * w + x] = v; }, h);
    return a;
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
    // 只有底色是「金色」（亮而且偏黃：最大值和最小值差很多）才用最小值通道。
    // 灰灰亮亮的底（背後的房間很亮、透過半透明框）用最小值的話，金黃字、綠字的最小值很低，會跟背景混在一起讀不到
    for (let y = 0; y < h; y++) { const mx = rowStats(gMax, y).bg, mn = rowStats(gMin, y).bg; useMin[y] = mx > 95 && mx - mn > 55 ? 1 : 0; }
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
    } else {
    // 局部底色：有些層的畫面上下有彩色光暈、或有半透明的色塊在飄，同一列左右亮度差很多，
    // 只用整列的背景會把光暈、色塊（連同上面的雜訊顆粒）當成字。所以再看「附近一圈最暗的底色」：
    // 先 3×3 平均去掉顆粒，再取 K×K 範圍內的最小值（字的筆畫很細，範圍內一定有底色），
    // 比它亮不夠多（< floorGap）的都算背景。一般深色框裡局部底色＝整列背景，結果不變。
    const floorMax = localFloor(gMax, w, h, opts.floorK || 21), floorMin = localFloor(gMin, w, h, opts.floorK || 21);
    const gap = opts.floorGap != null ? opts.floorGap : 28;
    const floorOff = !!(root.HulinPre && root.HulinPre.floorOff);   // 測試用：關掉局部底色比對
    for (let y = 0; y < h; y++) {
      const arr = useMinS[y] ? gMin : gMax, fl = useMinS[y] ? floorMin : floorMax;
      const st = rowStats(arr, y);
      const bg = st.bg, hi = Math.max(bg + 60, st.hi);
      for (let x = 0; x < w; x++) {
        // 附近底色跟整列背景差不多（一般的深色框）＝照舊；明顯比較亮（光暈、色塊）才把參考底色抬上去，再多留 gap 擋顆粒
        const i = y * w + x, ex = fl[i] - bg;
        const ref = floorOff || ex <= 10 ? bg : bg + ex + gap * Math.min(1, (ex - 10) / 20);
        // 光暈區裡沒有字的那幾列，整列最亮的就是顆粒本身：對比範圍至少要 90，不然顆粒會被拉成字
        let v = (arr[i] - ref) / Math.max(ref > bg ? 90 : 40, hi - ref); // 0 = 背景, 1 = 文字
        v = Math.min(1, Math.max(0, v));
        out[i] = 255 - v * 255; // 反相：白底黑字
      }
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
      // 光暈、半透明色塊上的顆粒會閃：亮字要比這一格的平均亮 50 以上才算（一般深色底的格子平均很低，門檻還是 150）
      let sum = 0, cnt = 0;
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const p = (y * W + x) * 4; sum += Math.max(d[p], d[p + 1], d[p + 2]); cnt++; }
      const thr = Math.max(150, (cnt ? sum / cnt : 0) + 50);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x += 2) {
        const p = (y * W + x) * 4;
        if (Math.max(d[p], d[p + 1], d[p + 2]) > thr) e++;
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
    for (let y = 0; y < h; y++) for (let x = 0; x < xEnd; x++) {
      if (data[(y * w + x) * 4] < 128) { colInk[x]++; if (++cur[x] > colRun[x]) colRun[x] = cur[x]; }
      else cur[x] = 0;
    }
    const maxRun = Math.max(60, h / 10); // 一個字大約 30～50 px 高
    const skipCol = new Uint8Array(w);
    // 高的圖（好幾行字）裡，一欄有快一半都是墨水的不可能是字（字的一欄頂多兩三成）：是框邊或光暈邊緣
    const colFull = h >= 150 ? 0.45 : 0.7;
    for (let x = 0; x < xEnd; x++) {
      if (colInk[x] > h * colFull || colRun[x] > maxRun) {
        for (let k = Math.max(0, x - 3); k <= Math.min(w - 1, x + 3); k++) skipCol[k] = 1; // 連同反鋸齒的邊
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
      // 直的框線、光暈邊緣（上面標成 skipCol 的）不算進這一行的左右範圍，不然「回到大廳」這種按鈕位置會推算錯
      for (let yy = b.y0; yy <= b.y1; yy++) for (let x = 0; x < xEnd; x++) {
        if (!skipCol[x] && data[(yy * w + x) * 4] < 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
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
    // 每一列取「最長的一段」顏色（條上「12/12」白字切開的空隙接起來）。
    // 以前取第一個到最後一個點：頭像裡的紅褐色跟血條在同一列時，左端被拉到頭像、整段變稀疏，體力讀不到
    const gap = Math.max(3, Math.round(W * 0.045));
    const longest = (y, test) => {
      let best = null, L = -1, R = -1, n = 0;
      const close = () => { if (L >= 0 && (!best || n > best.n)) best = { L, R, n }; };
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        if (!test(data[i], data[i + 1], data[i + 2])) continue;
        if (L >= 0 && x - R > gap) { close(); L = -1; n = 0; }
        if (L < 0) L = x;
        R = x; n++;
      }
      close();
      // 太稀疏的（頭像、文字）不算：顏色點要佔那一段的 6 成以上
      return best && best.n > 0.6 * (best.R - best.L + 1) && best.R - best.L > W * 0.02 ? [best.L, best.R] : null;
    };
    const notRedBlue = (r, g, b) => !isRed(r, g, b) && isBlue(r, g, b);
    for (let y = 0; y < H; y++) rows.push({ y, red: longest(y, isRed), blue: longest(y, notRedBlue) });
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
      // 完全沒有紅條：多半是被視窗（背包、合成）蓋住，不是真的 0（真的倒下另外有畫面）→ 當作不知道
      const hp = near(rL, hpL) && rR < sanL ? Math.min(1, (rR - rL + 1) / len * 1.03) : null;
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

  // QTE（「照順序按！」）：畫面中間一排大小差不多的方格，目前要按的那格是黃色、其他是土黃色，格子裡是深色的大箭頭或 WASD。
  // img＝畫面中間那一塊的像素。回傳 { tiles:[{ x0, x1, y0, y1, cx, cy, key, cur }], start }（start＝黃色那格；key 是 ↑↓←→ 或 null＝看起來像字母，要另外辨識）
  // 找不到（不到 2 格、沒有黃色那格）回傳 null。格數不限。
  function qteTiles(img) {
    const { data, width: W, height: H } = img;
    const px = (x, y) => { const i = (y * W + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
    const isY = (r, g, b) => r > 200 && g > 165 && b < 150 && r - b > 85;
    const isO = (r, g, b) => r >= 95 && r <= 200 && g >= 80 && g <= 180 && b >= 35 && b <= 125 && r - b > 35 && r >= g - 4 && g - b > 18 && !isY(r, g, b);
    const tileAt = (x, y) => { const [r, g, b] = px(x, y); return isY(r, g, b) ? 2 : isO(r, g, b) ? 1 : 0; };
    // 1) 哪些列有很多格子色
    const rowN = new Array(H).fill(0);
    for (let y = 0; y < H; y++) { let n = 0; for (let x = 0; x < W; x++) if (tileAt(x, y)) n++; rowN[y] = n; }
    const bands = [];
    let b0 = -1;
    for (let y = 0; y <= H; y++) {
      const on = y < H && rowN[y] > W * 0.12;
      if (on && b0 < 0) b0 = y;
      if (!on && b0 >= 0) { if (y - b0 >= Math.max(6, H * 0.06)) bands.push([b0, y - 1]); b0 = -1; }
    }
    for (const [y0, y1] of bands) {
      const bh = y1 - y0 + 1;
      // 2) 這一帶裡每一欄有多少格子色 → 一段一段的格子（格子之間是深色的縫）
      const colN = new Array(W).fill(0), colY = new Array(W).fill(0);
      for (let x = 0; x < W; x++) for (let y = y0; y <= y1; y++) { const t = tileAt(x, y); if (t) { colN[x]++; if (t === 2) colY[x]++; } }
      const segs = [];
      let s0 = -1;
      for (let x = 0; x <= W; x++) {
        const on = x < W && colN[x] > bh * 0.15;
        if (on && s0 < 0) s0 = x;
        if (!on && s0 >= 0) { segs.push([s0, x - 1]); s0 = -1; }
      }
      let tiles = segs.filter(([a, c]) => c - a + 1 >= bh * 0.5 && c - a + 1 <= bh * 1.7).map(([a, c]) => {
        let yn = 0, n = 0; for (let x = a; x <= c; x++) { yn += colY[x]; n += colN[x]; }
        return { x0: a, x1: c, y0, y1, cx: (a + c) / 2, cy: (y0 + y1) / 2, cur: yn > n * 0.5, key: null };
      });
      if (tiles.length < 2) continue;
      // 大小要差不多、彼此靠在一起：留下含黃色那格的那一串
      const wMed = tiles.map(t => t.x1 - t.x0).sort((p, q) => p - q)[Math.floor(tiles.length / 2)];
      tiles = tiles.filter(t => Math.abs(t.x1 - t.x0 - wMed) <= wMed * 0.35);
      const chains = [];
      for (const t of tiles) { const c = chains[chains.length - 1]; if (c && t.x0 - c[c.length - 1].x1 <= wMed * 0.6) c.push(t); else chains.push([t]); }
      const chain = chains.find(c => c.length >= 2 && c.some(t => t.cur));
      if (!chain) continue;
      for (const t of chain) t.key = glyphKey(t);
      return { tiles: chain, start: chain.findIndex(t => t.cur) };
    }
    return null;

    // 格子裡的深色圖形：箭頭看「頭」在哪一邊（頭那一邊比較寬、中間是細細的桿子）；不像箭頭的回傳 null（多半是字母）
    function glyphKey(t) {
      const ix = Math.round((t.x1 - t.x0) * 0.1), iy = Math.round((t.y1 - t.y0) * 0.1);
      const X0 = t.x0 + ix, X1 = t.x1 - ix, Y0 = t.y0 + iy, Y1 = t.y1 - iy;
      const ink = (x, y) => { const [r, g, b] = px(x, y); return r + g + b < 225; };
      let L = 1e9, R = -1, T = 1e9, B = -1, n = 0;
      for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) if (ink(x, y)) { n++; if (x < L) L = x; if (x > R) R = x; if (y < T) T = y; if (y > B) B = y; }
      if (n < 12 || R - L < 4 || B - T < 4) return null;
      const bw = R - L + 1, bh = B - T + 1;
      // 某幾欄（或幾列）裡墨的範圍有多高（多寬）
      const vSpan = (xa, xb) => { let a = 1e9, c = -1; for (let x = Math.round(xa); x <= Math.round(xb); x++) for (let y = T; y <= B; y++) if (ink(x, y)) { if (y < a) a = y; if (y > c) c = y; } return c < 0 ? 0 : c - a + 1; };
      const hSpan = (ya, yb) => { let a = 1e9, c = -1; for (let y = Math.round(ya); y <= Math.round(yb); y++) for (let x = L; x <= R; x++) if (ink(x, y)) { if (x < a) a = x; if (x > c) c = x; } return c < 0 ? 0 : c - a + 1; };
      if (bw > bh * 1.3) {
        const l = vSpan(L, L + bw * 0.2), r = vSpan(R - bw * 0.2, R), m = vSpan(L + bw * 0.42, L + bw * 0.58);
        if (m > bh * 0.4) return null;                 // 中間不是細桿子：不是箭頭（例如 W）
        return r > l * 1.4 ? '→' : l > r * 1.4 ? '←' : null;
      }
      if (bh > bw * 1.3) {
        const tp = hSpan(T, T + bh * 0.2), bt = hSpan(B - bh * 0.2, B), m = hSpan(T + bh * 0.42, T + bh * 0.58);
        if (m > bw * 0.4) return null;
        return tp > bt * 1.4 ? '↑' : bt > tp * 1.4 ? '↓' : null;
      }
      return null;
    }
  }

  const api = { crop, toOcrImage, thumbHash, thumbDiff, segmentLines, bandImage, blankYellow, countSquares, isYellow, partyBars, qteTiles };
  root.HulinPre = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
