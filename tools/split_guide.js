// 把攻略資料（extension/data/guide.json.gz）拆成省記憶體模式用的小檔：
//   data/guide/common.json.gz：樓層表、提示句、敵人、各層通用事件（整份的約 1/3）
//   data/guide/routes.json.gz：先算好的樓層圖（路線速查用，不用再載整份攻略來算）
//   data/guide/lv/<樓層>.json.gz：每一層自己的事件，進到那一層才載
// 事件都帶著原本的全域編號，比對結果、路線圖、提示句引用的編號跟整份載入時一樣。
// 用法：node tools/split_guide.js（guide.json.gz 更新後要重跑）
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const ext = path.join(__dirname, '..', 'extension');
const out = path.join(ext, 'data', 'guide');
const db = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ext, 'data', 'guide.json.gz'))));
globalThis.HulinKB = require(path.join(ext, 'lib', 'kb.js'));
const G = require(path.join(ext, 'lib', 'guide.js')); G.load(db);
const R = require(path.join(ext, 'lib', 'route.js')); R.load(db, G);
const gz = (file, obj) => fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify(obj)), { level: 9 }));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'lv'), { recursive: true });
const common = [], per = {};
db.ev.forEach((e, i) => { if (e[0] === 'Common') common.push([i, e]); else (per[e[0]] = per[e[0]] || []).push([i, e]); });
// 提示句只對到一個事件時，先記下那個事件的名稱（那個事件可能還沒載入）
const hints = db.hints.map(h => (h[2].length === 1 && db.ev[h[2][0]] ? h.concat([db.ev[h[2][0]][2]]) : h));
gz(path.join(out, 'common.json.gz'), { source: db.source, levels: db.levels, hints, enemies: db.enemies, ev: common });
gz(path.join(out, 'routes.json.gz'), R.dump());
for (const [id, pairs] of Object.entries(per)) gz(path.join(out, 'lv', id.replace(/[^\w.-]/g, '_') + '.json.gz'), pairs);
const size = f => fs.statSync(path.join(out, f)).size;
const lvSize = Object.keys(per).reduce((a, id) => a + size(path.join('lv', id.replace(/[^\w.-]/g, '_') + '.json.gz')), 0);
console.log(`common ${common.length} 個事件 ${size('common.json.gz') >> 10} KB｜routes ${size('routes.json.gz') >> 10} KB｜${Object.keys(per).length} 層 ${lvSize >> 10} KB`);
