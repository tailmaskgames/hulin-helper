// 離線測試：node tests/route.test.js（不用瀏覽器）。用 extension/ 裡真的攻略資料和程式。
const path = require('path');
const ext = path.join(__dirname, '..', 'extension');
const zlib = require('zlib'), fs = require('fs');
const db = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ext, 'data/guide.json.gz'))));
const G = require(path.join(ext, 'lib/guide.js')); G.load(db);
const R = require(path.join(ext, 'lib/route.js'));
let t = Date.now(); console.log(R.load(db, G), Date.now() - t, 'ms');
const show = (a, b, mode, o) => { t = Date.now(); const r = R.route(a, b, Object.assign({ mode }, o)); const ms = Date.now() - t;
  if (!r) return console.log(a, '→', b, mode, 'no route');
  console.log(`\n${R.level(a).label} → ${R.level(b).label} [${mode}] ${r.hops} 次換層 cost ${r.cost} (${ms}ms)`);
  for (const s of r.steps) { const d = R.describe(s.edge); console.log('  →', R.level(s.to).label, '|', d.how, '|', d.bits.join('；'), '| alts', s.alts.length); } };
console.log(R.findLevels('37').map(l => l.label), R.findLevels('停車').map(l => l.label), R.findLevels('0.5').map(l => l.label), R.findLevels('樞紐').map(l => l.label));
show('level0', 'level37', 'fast'); show('level0', 'level37', 'safe');
show('level0', 'level4', 'fast'); show('level0', 'level4', 'safe', { avoid: ['管道夢境'] });
show('level0', 'level11', 'fast'); show('level5', 'level0', 'safe');
console.log(R.entrances('level4').slice(0, 5).map(x => `${x.level.label}（${x.count} 種）：${R.describe(x.best).how}`));
const all = Object.keys(db.levels); let reach = 0; t = Date.now(); for (const id of all) if (R.route('level0', id, { mode: 'fast' })) reach++; console.log('reachable from level0', reach, '/', all.length, Date.now() - t, 'ms');
console.log(R.nextHops('level0', 'level4', {}));
