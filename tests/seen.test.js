// 離線測試：node tests/seen.test.js。實戰紀錄：讀結果、比對攻略預期、記錄、下次顯示。
const path = require('path'), zlib = require('zlib'), fs = require('fs');
const ext = path.join(__dirname, '..', 'extension');
const db = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ext, 'data/guide.json.gz'))));
globalThis.HulinKB = require(path.join(ext, 'lib/kb.js'));
const G = require(path.join(ext, 'lib/guide.js')); G.load(db); globalThis.HulinGuide = G;
const R = require(path.join(ext, 'lib/route.js')); R.load(db, G);
require(path.join(ext, 'lib/causes.js')); require(path.join(ext, 'lib/learn.js'));
const Sn = require(path.join(ext, 'lib/seen.js')); globalThis.HulinSeen = Sn;
require(path.join(ext, 'lib/prefs.js'));
const A = require(path.join(ext, 'lib/advisor.js'));
let ok = 0, bad = 0; const t = (name, c) => { if (c) ok++; else { bad++; console.log('FAIL', name); } };

// 讀結果：真的遊戲紀錄的樣子（含 OCR 常見的小錯）
const story = ['出口進度 1/15', '一間空曠得過分的大房間，地毯上有一格一格的凹痕。', '→ 你決定：「推開一扇貼著告示的門」', '【海水的味道】', '這一段的地毯濕得特別厲害，而且——是鹹的。',
  '→你決定：「把纜繩帶走」', '纜繩泡過水，重得要命，可是很結實。', '浣全法克：得到「繩子」', '浣全法克：理智 -2', '出口進度 2/15'];
let o = Sn.parseOutcome(story, '把纜繩帶走', { exitBefore: 1 });
console.log('讀結果：', Sn.textOf(o, false)); t('parse effects', o.got[0] === '繩子' && o.eff.理智 === -2 && o.eff.出口進度 === 1 && !o.fight);
o = Sn.parseOutcome(story.slice(0, 5), '推開一扇貼著告示的門', {}); t('parse event title', o.ev === '海水的味道' && Sn.textOf(o, true) === '事件「海水的味道」');
t('other option → null', Sn.parseOutcome(story, '往右邊的走廊走', {}) === null);
t('ocr typo still matches', Sn.parseOutcome(story, '把纜繩帝走', { exitBefore: 1 }) !== null);
o = Sn.parseOutcome(['→ 你決定：「循著水聲走」', '嗡嗡聲突然變大。'], '循著水聲走', { kindNow: 'combat', enemy: '嗡嗡體' });
t('combat', o.fight && Sn.textOf(o, true) === '戰鬥「嗡嗡體」');
o = Sn.parseOutcome(['→ 隊伍決定：「走上樓梯」', '你們走了很久。'], '走上樓梯', { levelBefore: 'Level 0 · 大廳', levelNow: 'Level 1 · 停車區' });
t('level change', Sn.textOf(o, false) === '前往 Level 1 · 停車區');

// 比對預期
t('path: predicted event matches', Sn.expected({ type: 'path', event: '海水的味道', fight: false }, { ev: '海水的味道', eff: {}, got: [], st: [] }) === true);
t('path: different event', Sn.expected({ type: 'path', event: '再一次', fight: false }, { ev: '海水的味道', eff: {}, got: [], st: [] }) === false);
t('path: shared route = unknown', Sn.expected({ type: 'path', event: '', fight: false }, { ev: '海水的味道', eff: {}, got: [], st: [] }) === null);
t('path: unexpected fight', Sn.expected({ type: 'path', event: '再一次', fight: false }, { fight: true, eff: {}, got: [], st: [] }) === false);
t('opt: success matches', Sn.expected({ type: 'opt', success: '全隊；HP+2；理智+2', failure: '' }, { eff: { HP: 2, 理智: 2 }, got: [], st: [] }) === true);
t('opt: failure matches', Sn.expected({ type: 'opt', success: '全隊；HP+3；理智+1', failure: '全隊；HP+1' }, { eff: { HP: 1 }, got: [], st: [] }) === true);
t('opt: unexpected', Sn.expected({ type: 'opt', success: '全隊；HP+2；理智+2', failure: '' }, { eff: { 理智: -2 }, got: [], st: [] }) === false);

// 記錄與顯示：「坐下來」攻略說 HP+2 理智+2，實際 3 次裡 2 次嗡嗡聲回來 理智-2
const S = {}, pred = { type: 'opt', success: '全隊；HP+2；理智+2', failure: '' }, title = '坐下來，脫掉濕鞋子晾一晾';
const mk = eff => ({ ev: '', fight: false, enemy: '', eff, got: [], st: [], to: '' });
t('expected → nothing recorded', Sn.record(S, 'level0', title, pred, mk({ HP: 2, 理智: 2 })) === null && Sn.count(S) === 0);
const r1 = Sn.record(S, 'level0', title, pred, mk({ 理智: -2 })); t('unexpected recorded', r1 && r1.unexpected && Sn.count(S) === 1);
Sn.record(S, 'level0', title, pred, mk({ HP: 2, 理智: 2 })); Sn.record(S, 'level0', title, pred, mk({ 理智: -2 }));
const rec = Sn.lookup(S, 'level0', '坐下來，脫掉濕鞋了晾一晾');   // OCR 認錯一個字
const sm = rec && Sn.summarize(rec);
console.log('顯示：[實戰]', sm && sm.text, '｜分數', sm && sm.score);
t('lookup fuzzy + ratio', rec && rec.n === 3 && sm.text === '2/3 次 理智-2' && sm.score < 0);
t('other level not matched', Sn.lookup(S, 'level1', title) === null);
t('empty outcome ignored', Sn.record(S, 'level0', 'x選項', null, mk({})) === null);
// 攻略沒寫的共用路線：記下實際遇到的事件
const S2 = {}; Sn.record(S2, 'level0', '往右邊的走廊走', { type: 'path', event: '', fight: false }, { ev: '海水的味道', fight: false, eff: {}, got: [], st: [], to: '' });
Sn.record(S2, 'level0', '往右邊的走廊走', { type: 'path', event: '', fight: false }, { ev: '', fight: true, enemy: '嗡嗡體', eff: {}, got: [], st: [], to: '' });
console.log('顯示：[實戰]', Sn.summarize(Sn.lookup(S2, 'level0', '往右邊的走廊走')).text);
t('path outcomes', /1\/2 次 (事件「海水的味道」|戰鬥「嗡嗡體」)；1\/2 次/.test(Sn.summarize(Sn.lookup(S2, 'level0', '往右邊的走廊走')).text));

// 接到選項分析：同一層同一個選項會多一條 [實戰]
const main = ['要怎麼做？', '坐下來，脫掉濕鞋子晾一晾', '睡一下'].map((text, i) => ({ text, h: 30, x: 40, y: 500 + i * 30, xl: 30, xr: 400, yt: 490 + i * 30, yb: 510 + i * 30 }));
const res = A.analyze(main, [{ text: 'Level 0「大廳」', h: 30 }], { stats: {}, learned: {}, badLevels: [], seen: S });
const h = res.options[0].hits.find(x => x.seen);
console.log('選項分析：', res.options[0].title, '→', h && `[${h.src}] ${h.note}`);
t('analyze shows seen hit', h && h.src === '實戰' && /2\/3 次 理智-2/.test(h.note) && !res.options[1].hits.some(x => x.seen));
t('predOf', (Sn.predOf(res.options[0]) || {}).type === 'opt');
console.log(`\n${ok} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
