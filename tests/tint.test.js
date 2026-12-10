// 離線測試：node tests/tint.test.js。畫面上有彩色光暈＋雜訊顆粒時，字的範圍不能被拉到光暈那邊。
const P = require('../extension/lib/preprocess.js');
let ok = 0, bad = 0; const t = (name, c, info) => { if (c) ok++; else { bad++; console.log('FAIL', name, info || ''); } };
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
function make(W, H, opts) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    let r = 40, g = 36, b = 30;                                   // 深色框
    if (x > W * opts.boxEnd) { r = 150; g = 60; b = 55; }          // 右邊：紅色光暈
    const n = (rnd() - 0.5) * opts.noise;                          // 顆粒
    d[p] = r + n; d[p + 1] = g + n; d[p + 2] = b + n; d[p + 3] = 255;
  }
  // 幾段「字」：亮的方塊筆畫（每段 = 一行裡的一串字）
  for (const [x0, x1] of opts.text) for (let y = opts.ty; y < opts.ty + 18; y++) for (let x = x0; x < x1; x++) {
    if ((x % 6) < 2 || (y - opts.ty) % 7 < 2) { const p = (y * W + x) * 4; d[p] = d[p + 1] = d[p + 2] = 235; }
  }
  return { data: d, width: W, height: H };
}
const img = make(900, 200, { boxEnd: 0.6, noise: 70, ty: 90, text: [[40, 200], [300, 500]] });
const o = P.toOcrImage(img, { targetWidth: 900 });
const bands = P.segmentLines(o);
console.log(bands.map(b => `${b.y0}-${b.y1} x${b.x0}-${b.x1}`).join(' / '));
const line = bands.find(b => b.y0 <= 100 && b.y1 >= 100);
t('text line found', !!line);
t('line does not extend into the glow', line && line.x1 < 560, line && line.x1);
t('no extra lines from grain', bands.length === 1, bands.length);
// 一般深色框（沒有光暈）：比較暗的說明字（灰金色）還是要算字
const img2 = make(900, 200, { boxEnd: 2, noise: 10, ty: 90, text: [] });
for (let y = 90; y < 108; y++) for (let x = 40; x < 300; x++) if ((x % 6) < 2 || (y - 90) % 7 < 2) { const p = (y * 900 + x) * 4; img2.data[p] = 150; img2.data[p + 1] = 135; img2.data[p + 2] = 100; }
const b2 = P.segmentLines(P.toOcrImage(img2, { targetWidth: 900 }));
t('dim detail text kept', b2.length === 1 && b2[0].x1 > 280, JSON.stringify(b2));
console.log(`tint: ${ok} ok, ${bad} fail`);
process.exit(bad ? 1 : 0);
