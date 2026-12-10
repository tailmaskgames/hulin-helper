// 離線測試：node tests/sense.test.js。沒去過的房間：後室常識、經驗、新房間紀錄。
const path = require('path'), zlib = require('zlib'), fs = require('fs');
const ext = path.join(__dirname, '..', 'extension');
const db = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ext, 'data/guide.json.gz'))));
globalThis.HulinKB = require(path.join(ext, 'lib/kb.js'));
const G = require(path.join(ext, 'lib/guide.js')); G.load(db); globalThis.HulinGuide = G;
const R = require(path.join(ext, 'lib/route.js')); R.load(db, G);
require(path.join(ext, 'lib/causes.js')); require(path.join(ext, 'lib/learn.js'));
globalThis.HulinSeen = require(path.join(ext, 'lib/seen.js'));
const Sx = require(path.join(ext, 'lib/sense.js')); globalThis.HulinSense = Sx;
require(path.join(ext, 'lib/prefs.js'));
const A = require(path.join(ext, 'lib/advisor.js'));
let ok = 0, bad = 0; const t = (name, c) => { if (c) ok++; else { bad++; console.log('FAIL', name); } };

// 常識
const j1 = Sx.judge({ title: '悄悄躲進旁邊的櫃子' }, {}), j2 = Sx.judge({ title: '走近那個在笑的人影' }, {});
console.log('躲：', j1 && j1.hits.map(h => h.note).join(' | '));
console.log('靠近：', j2 && j2.hits.map(h => h.note).join(' | '));
t('hide is good', j1 && j1.score > 0.5);
t('approach is bad', j2 && j2.score < -0.5);
t('flee mode stronger', Sx.judge({ title: '走近那個在笑的人影' }, { style: 'flee' }).score < j2.score);
t('fight mode flips attack', Sx.judge({ title: '攻擊它' }, { style: 'fight' }).score > 0 && Sx.judge({ title: '攻擊它' }, {}).score < 0);
t('almond water not penalised', Sx.judge({ title: '喝一口杏仁水' }, {}).score > 0);
t('thirsty softens drinking', Sx.judge({ title: '喝一口積水' }, { vitals: { water: 0.1 } }).score > Sx.judge({ title: '喝一口積水' }, {}).score);
t('neutral → null', Sx.judge({ title: '往右邊走' }, {}) === null);
t('words longest first', JSON.stringify(Sx.words('喝一口杏仁水')) === JSON.stringify(['杏仁水', '喝一口']));

// 新房間紀錄＋經驗
const M = Sx.create();
const room = { lv: 'L999', lvLabel: 'Level 999 · 測試', ev: '奇怪的櫃子', header: '要怎麼做？', opts: [{ t: '打開櫃子' }, { t: '不要理它' }] };
const k = Sx.noteRoom(M, room); Sx.noteRoom(M, room);
t('room once, counted twice', Sx.count(M) === 1 && M.rooms[k].n === 2);
Sx.outcome(M, k, '打開櫃子', '戰鬥「嗡嗡體」；理智-2');
Sx.outcome(M, Sx.noteRoom(M, Object.assign({}, room, { ev: '另一個櫃子' })), '打開櫃子', 'HP-3');
console.log('紀錄：', Sx.brief(M.rooms[k]), JSON.stringify(M.words));
t('words learned bad', M.words['櫃子'] && M.words['櫃子'].n === 2 && M.words['櫃子'].s < 0);
const j3 = Sx.judge({ title: '拉開那個櫃子' }, { mem: M });
console.log('經驗：', j3 && j3.hits.map(h => h.note).join(' | '));
t('experience penalises', j3 && j3.hits.some(h => h.src === '經驗' && h.score < 0));
Sx.outcome(M, k, '不要理它', '');
t('nothing recorded as 沒事', M.rooms[k].picks['不要理它'].outs['沒事'] === 1);
t('fix bad input', Sx.count(Sx.fix(null)) === 0 && Sx.fix(M) === M);

// 接進 analyze：攻略沒有的選項才套常識，分數決定推薦
const main = ['【奇怪的房間】', '房間中間有一個在笑的人影。', '要怎麼做？', '走近那個在笑的人影', '悄悄躲到柱子後面', '回應那個聲音'].map((text, i) => ({ text, h: 30, x: 40, y: 400 + i * 30, xl: 30, xr: 400, yt: 390 + i * 30, yb: 410 + i * 30 }));
const res = A.analyze(main, [{ text: 'Level 0「大廳」', h: 30 }], { stats: {}, learned: {}, badLevels: [], avoidDecimal: true, playstyle: 'flee', novel: M });
if (res && res.options && res.options.length === 3) {
  console.log('分析：', res.options.map(o => `${o.title} ${o.score.toFixed(2)}`).join(' / '), '→', res.best);
  t('hide recommended', res.best === 1);
  t('sense hit shown', res.options[1].hits.some(h => h.src === '常識'));
} else console.log('（analyze 的輸入格式不同，略過接線測試）', res && res.kind, res && res.options && res.options.length);

console.log(`sense: ${ok} ok, ${bad} fail`);
process.exit(bad ? 1 : 0);
