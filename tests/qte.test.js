// 離線測試：node tests/qte.test.js。QTE「照順序按！」：從畫面像素找出那一排方格和箭頭（照實際截圖的版面畫的）。
const path = require('path');
const P = require(path.join(__dirname, '..', 'extension', 'lib', 'preprocess.js'));
let ok = 0, bad = 0; const t = (name, c) => { if (c) ok++; else { bad++; console.log('FAIL', name); } };

function scene(keys, opts) {
  opts = opts || {};
  const W = 1120, H = 560, d = new Uint8ClampedArray(W * H * 4);
  const fill = (x0, y0, x1, y1, c) => { x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1); for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) { const i = (y * W + x) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; } };
  fill(0, 0, W, H, [36, 28, 15]);
  fill(980, 0, 1025, H, [178, 160, 92]);           // 旁邊露出來的黃色牆
  fill(420, 30, 700, 80, [214, 72, 52]);            // 「照順序按！」紅字（當成一塊）
  fill(330, 110, 790, 140, [236, 226, 206]);        // 副標白字
  fill(150, 420, 560, 432, [214, 98, 80]); fill(560, 420, 960, 432, [96, 92, 88]);   // 倒數條
  const tw = opts.tw || 120, gap = 10, n = keys.length, x0 = Math.round(W / 2 - (n * tw + (n - 1) * gap) / 2), y0 = 240;
  const ink = [40, 30, 12];
  keys.forEach((k, i) => {
    const x = x0 + i * (tw + gap), cx = x + tw / 2, cy = y0 + tw / 2;
    fill(x, y0, x + tw, y0 + tw, i === (opts.cur || 0) ? [247, 214, 90] : [140, 122, 78]);
    const s = tw / 120;
    const tri = (dir) => { for (let a = 0; a <= 26 * s; a++) { const half = Math.round(a * 0.95); if (dir === '↑') fill(cx - half, cy - 45 * s + a, cx + half + 1, cy - 45 * s + a + 1, ink); if (dir === '↓') fill(cx - half, cy + 45 * s - a, cx + half + 1, cy + 45 * s - a + 1, ink); if (dir === '←') fill(cx - 45 * s + a, cy - half, cx - 45 * s + a + 1, cy + half + 1, ink); if (dir === '→') fill(cx + 45 * s - a, cy - half, cx + 45 * s - a + 1, cy + half + 1, ink); } };
    if (k === '↑') { fill(cx - 5 * s, cy - 30 * s, cx + 5 * s, cy + 45 * s, ink); tri('↑'); }
    if (k === '↓') { fill(cx - 5 * s, cy - 45 * s, cx + 5 * s, cy + 30 * s, ink); tri('↓'); }
    if (k === '→') { fill(cx - 45 * s, cy - 5 * s, cx + 30 * s, cy + 5 * s, ink); tri('→'); }
    if (k === '←') { fill(cx - 30 * s, cy - 5 * s, cx + 45 * s, cy + 5 * s, ink); tri('←'); }
    if (k === 'W') { for (let j = 0; j < 4; j++) for (let a = 0; a < 70 * s; a++) { const xx = cx - 40 * s + j * 20 * s + (j % 2 ? -a * 0.28 : a * 0.28); fill(xx - 5 * s, cy - 35 * s + a, xx + 5 * s, cy - 34 * s + a, ink); } }
    if (k === 'A') { fill(cx - 30 * s, cy - 35 * s, cx + 30 * s, cy + 35 * s, ink); fill(cx - 20 * s, cy - 25 * s, cx + 20 * s, cy + 25 * s, [140, 122, 78]); }
  });
  return { data: d, width: W, height: H };
}
const keysOf = r => r && r.tiles.slice(r.start).map(x => x.key || '?').join('');

let r = P.qteTiles(scene(['↑', '→', '↑', '→']));
console.log('截圖那一組：', keysOf(r), r && r.tiles.length, '格，從第', r && r.start + 1, '格開始');
t('screenshot set', keysOf(r) === '↑→↑→');
r = P.qteTiles(scene(['↓', '←', '↑']));                t('3 tiles', keysOf(r) === '↓←↑');
r = P.qteTiles(scene(['←', '↓', '→', '↑', '↓', '←', '→'], { tw: 100 }));  t('7 tiles', keysOf(r) === '←↓→↑↓←→');
console.log('7 格：', keysOf(r));
r = P.qteTiles(scene(['↑', '→', '↓', '←'], { cur: 2 })); t('start from yellow', r && r.start === 2 && keysOf(r) === '↓←');
r = P.qteTiles(scene(['W', '↑', 'A', '→']));
console.log('字母混箭頭：', keysOf(r));
t('letters left for OCR', keysOf(r) === '?↑?→');
t('nothing on plain screen', P.qteTiles((() => { const s = scene([]); return s; })()) === null);
// 沒有黃色那格（例如已經按完）：不算
const s0 = scene(['↑', '→']); for (let i = 0; i < s0.data.length; i += 4) if (s0.data[i] === 247) { s0.data[i] = 140; s0.data[i + 1] = 122; s0.data[i + 2] = 78; }
t('no current tile → null', P.qteTiles(s0) === null);

console.log(`qte: ${ok} ok, ${bad} fail`);
process.exit(bad ? 1 : 0);
