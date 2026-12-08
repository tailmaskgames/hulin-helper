// 離線測試：node tests/learn.test.js（不用瀏覽器）。用 extension/ 裡真的攻略資料和程式。
const path = require('path');
const ext = path.join(__dirname, '..', 'extension');
const zlib = require('zlib'), fs = require('fs');
const db = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ext, 'data/guide.json.gz'))));
globalThis.HulinKB = require(path.join(ext, 'lib/kb.js'));
const G = require(path.join(ext, 'lib/guide.js')); G.load(db);
const R = require(path.join(ext, 'lib/route.js')); R.load(db, G);
const Cz = require(path.join(ext, 'lib/causes.js'));
const L = require(path.join(ext, 'lib/learn.js'));
const P = require(path.join(ext, 'lib/prefs.js'));
const Shop = require(path.join(ext, 'lib/shop.js')); Shop.load(JSON.parse(fs.readFileSync(path.join(ext, 'data/items.json'))));
const A = require(path.join(ext, 'lib/advisor.js'));
let ok = 0, bad = 0; const t = (name, c) => { if (c) ok++; else { bad++; console.log('FAIL', name); } };
const w = (M, id) => (M.pat[id] ? +M.pat[id].w.toFixed(3) : 0);
const base = { kind: 'choice', p: null, dHp: 0, dSan: 0, dFood: 0, dWater: 0, fHp: 0, fSan: 0, fFight: false, fight: false, rest: false, shop: false, atk: false, flee: false, kb: 0, danger: '', dec: false, stNo: [], hasRest: false, hasFlee: false };
const step = (o, v, has) => Object.assign({}, base, o, { v: Object.assign({ hp: 0.9, san: 0.9, food: 0.8, water: 0.8 }, v), has: Object.assign({ water: true, food: true, heal: true, calm: true, weapon: true, tape: true }, has), title: o.title || 'x' });
const filler = n => Array.from({ length: n }, () => step({}));
const mult = (M, id) => L.itemMult(M, id, Shop.item(id), {}).k;

// A：體力低還走戰鬥路線，最後被打倒 → 權重慢慢升
let M = L.create(); const seqA = [];
for (let i = 0; i < 8; i++) { const steps = L.pushStep(filler(6), step({ fight: true, title: '硬闖過去' }, { hp: 0.3 })); L.pushStep(steps, step({ kind: 'combat', atk: true, hasFlee: true, title: '攻擊' }, { hp: 0.2 })); L.runEnd(M, { dead: true, cause: 'hp', left: {} }, steps); seqA.push(w(M, 'hp_fight')); }
console.log('A 體力低還走戰鬥路線 ×8 局都倒下：', seqA.join(' → '), '｜不逃', w(M, 'no_flee'), '｜逃跑門檻', L.fleeAt(M));
t('A rises slowly', seqA[0] > 0.05 && seqA[0] < 0.2 && seqA[7] > 0.6 && seqA[7] < 0.9 && seqA.every((x, i) => !i || x > seqA[i - 1]));
t('A unrelated stays 0', w(M, 'thirst') === 0 && w(M, 'san_gamble') === 0);
t('A flee threshold moved', L.fleeAt(M) > 0.4 && L.fleeAt(M) <= 0.6);
t('A last.top lists blamed steps', M.last.top.length >= 1 && M.last.top[0].ids.length && /攻擊|硬闖/.test(M.last.top[0].title));
const fFight = Object.assign({}, base, { fight: true });
const lowHp = L.optionAdjust(M, fFight, { vitals: { hp: 0.4 }, has: {} }), hiHp = L.optionAdjust(M, fFight, { vitals: { hp: 0.95 }, has: {} });
console.log('  戰鬥路線扣分：體力 40%', lowHp && lowHp.adj, lowHp && lowHp.why, '｜體力 95%', hiHp && hiHp.adj);
t('A penalty depends on current hp', lowHp.adj < -0.6 && (!hiHp || hiHp.adj > lowHp.adj / 2));
const armor = Object.entries(JSON.parse(fs.readFileSync(path.join(ext, 'data/items.json'))).items).find(([, x]) => x.armor && x.slot > 3);
console.log('  商店：', armor[1].n, mult(M, armor[0]), '繃帶', mult(M, 'bandage'), '瓶裝水', mult(M, 'bottled_water'));
t('A items', mult(M, armor[0]) > 1.1 && mult(M, 'bandage') > 1.05 && mult(M, 'bottled_water') === 1);
// B：之後同樣的操作但都沒事 → 慢慢退
const seqB = [];
for (let i = 0; i < 8; i++) { const steps = L.pushStep(filler(6), step({ fight: true }, { hp: 0.5 })); steps.push(step({}, { hp: 0.5 })); L.runEnd(M, { dead: false, left: {} }, steps); seqB.push(w(M, 'hp_fight')); }
console.log('B 之後 8 局做了都沒事：', seqB.join(' → '));
t('B decays', seqB[7] < seqA[7] * 0.75 && seqB.every((x, i) => !i || x < seqB[i - 1]));
// C：快渴了沒帶水，口渴結束
M = L.create(); const seqC = [];
for (let i = 0; i < 6; i++) { const steps = filler(4); for (const wv of [0.35, 0.2, 0.1]) L.pushStep(steps, step({ title: '繼續往前' }, { water: wv }, { water: false })); L.runEnd(M, { dead: true, cause: 'water', left: {} }, steps); seqC.push([w(M, 'thirst'), mult(M, 'bottled_water')].join('/')); }
console.log('C 快渴了沒帶水 ×6：權重/瓶裝水倍率', seqC.join(' → '), '｜杏仁水', mult(M, 'almond_water'));
t('C water up', mult(M, 'bottled_water') > 1.2 && mult(M, 'almond_water') > 1.2 && mult(M, 'bandage') === 1);
const shopOpt = L.optionAdjust(M, Object.assign({}, base, { shop: true }), { vitals: { water: 0.3 }, has: { water: false } });
t('C shop path preferred when thirsty', shopOpt && shopOpt.adj > 0.3);
// D：同樣的失誤，但結束原因不相干 → 只算三成
let M1 = L.create(), M2 = L.create(); const sD = () => { const s = filler(5); L.pushStep(s, step({ dSan: -3 }, { san: 0.3 })); return s; };
L.runEnd(M1, { dead: true, cause: 'san', left: {} }, sD()); L.runEnd(M2, { dead: true, cause: 'water', left: {} }, sD());
console.log('D 理智低還扣理智：理智歸零', w(M1, 'san_gamble'), '｜其實是口渴', w(M2, 'san_gamble'));
t('D cause match matters', w(M1, 'san_gamble') > w(M2, 'san_gamble') * 2.5);
// E：改上一局的結束原因 → 權重重算
L.fixLast(M2, 'san'); t('E fixLast re-judges', Math.abs(w(M2, 'san_gamble') - w(M1, 'san_gamble')) < 0.005 && M2.deaths.san === 1 && M2.deaths.water === 0);
L.fixLast(M2, null); t('E fixLast alive', w(M2, 'san_gamble') === 0 && M2.alive === 1);
// F：越早的選擇責任越小；有壞結果（掉血）的那一步責任比較大
let Ma = L.create(), Mb = L.create();
let s1 = [step({ p: 0.2, fHp: -3 })].concat(filler(14)); let s2 = filler(14).concat([step({ p: 0.2, fHp: -3 })]);
L.runEnd(Ma, { dead: true, cause: 'hp' }, s1); L.runEnd(Mb, { dead: true, cause: 'hp' }, s2);
console.log('F 硬賭低成功率：15 步前', w(Ma, 'low_odds'), '｜最後一步', w(Mb, 'low_odds'));
t('F recency', w(Mb, 'low_odds') > w(Ma, 'low_odds') * 3);
let st = []; L.pushStep(st, step({ p: 0.2, fHp: -3 }, { hp: 0.9 })); L.pushStep(st, step({}, { hp: 0.5 })); t('F hurt marked', st[0].hurt && st[0].hurt.hp === 0.4);
let Mh = L.create(); L.runEnd(Mh, { dead: false }, st.concat(filler(3))); t('F hurt counts a little even if survived', w(Mh, 'low_odds') > 0 && w(Mh, 'low_odds') < 0.06);
// G：結束時才看得出來的
let Mg = L.create(); L.runEnd(Mg, { dead: true, cause: 'hp', has: { heal: true }, coins: 12 }, filler(3));
console.log('G 倒下時還有回復品、12 硬幣：', w(Mg, 'hoard'), w(Mg, 'rich'), '提早用 +', L.useBoost(Mg), '%');
t('G end patterns', w(Mg, 'hoard') > 0.1 && w(Mg, 'rich') > 0.1 && L.useBoost(Mg) >= 3);
// H：狀態沒藥
let Mst = L.create(); for (let i = 0; i < 5; i++) L.runEnd(Mst, { dead: true, cause: 'hp' }, filler(3).concat([step({ stNo: ['出血'] })]));
console.log('H 常中「出血」沒藥：繃帶', mult(Mst, 'bandage'), L.itemMult(Mst, 'bandage', Shop.item('bandage')).why, '｜胃藥', mult(Mst, 'stomach_meds'));
t('H cure items', mult(Mst, 'bandage') > 1.15 && mult(Mst, 'bandage') > mult(Mst, 'stomach_meds') + 0.2);
// I：真的畫面 → 特徵
const main = ['走哪條路？', '一直走，走進水泥的那一邊', '找找看有沒有那間橘色燈光的小房間', '盯著牆角那面跟牆一樣大的鏡子'].map((text, i) => ({ text, h: 30, x: 40, y: 500 + i * 30, xl: 30, xr: 400, yt: 490 + i * 30, yb: 510 + i * 30 }));
const res = A.analyze(main, [{ text: 'Level 0「大廳」', h: 30 }], { stats: {}, learned: {}, badLevels: [], avoidDecimal: true, learn: M, vitals: { hp: 0.5, san: 0.5, water: 0.3 }, has: L.haves({ equip: { 右手: null }, bag: {} }, Shop.item) });
const sp = L.makeStep(res, 2, { vitals: { hp: 0.5, san: 0.5, water: 0.3 }, has: L.haves({ equip: { 右手: null }, bag: {} }, Shop.item) });
console.log('I 記錄一步：', JSON.stringify({ title: sp.title, pk: sp.pk, dec: sp.dec, danger: sp.danger, best: sp.best, v: sp.v, has: sp.has }), '命中', L.matches(sp).map(x => x.p.id + ':' + x.st.toFixed(2)).join(' '));
t('I real step features', sp.dec === true && sp.has.water === false && L.matches(sp).some(x => x.p.id === 'thirst') && L.matches(sp).some(x => x.p.id === 'danger'));
t('I patterns list', L.patterns(M).length === Cz.PATTERNS.length + Cz.END_PATTERNS.length && L.patterns(M)[0].id === 'thirst');
// 舊資料（v1）讀進來不會壞
t('migrate v1', L.fix({ v: 1, n: 3, deaths: { hp: 1 }, items: {}, on: true }).pat && L.itemMult(L.fix({ v: 1 }), 'bandage', Shop.item('bandage')).k === 1);
// J：沒有選擇紀錄時的底線（最近常因什麼結束、武器常不常壞）
let Mj = L.create(); const seqJ = []; for (let i = 0; i < 8; i++) { L.runEnd(Mj, { dead: true, cause: 'san' }, []); seqJ.push(mult(Mj, 'almond_water')); }
console.log('J 連續 8 局理智歸零（沒有選擇紀錄）：杏仁水', seqJ.join(' → '));
t('J base rate slow', seqJ[0] === 1 && seqJ[7] > 1.15 && seqJ[7] < 1.4 && mult(Mj, 'bottled_water') === 1);
let Mk = L.create(); const seqK = []; for (let i = 0; i < 8; i++) { L.weaponBroke(Mk); L.runEnd(Mk, { dead: false }, []); seqK.push(mult(Mk, 'duct_tape')); }
console.log('K 每局壞一把武器：膠帶', seqK.join(' → '));
t('K tape rises with breaks', seqK[7] > 1.1 && seqK[7] <= 1.35);
let Mu = L.create(); const seqU = []; for (let i = 0; i < 8; i++) { L.bought(Mu, 'duct_tape', 1); L.runEnd(Mu, { dead: false, left: { duct_tape: 1 } }, []); seqU.push(mult(Mu, 'duct_tape')); }
console.log('U 每局買膠帶都沒用：', seqU.join(' → '));
t('U unused goes down slowly', seqU[0] === 1 && seqU[7] < 0.75 && seqU[7] >= 0.5);
// 避開清單＋目標房間：用攻略裡真的事件「褪色的壁紙」（Level 0 轉層）
const main2 = ['走哪條路？', '一直走，走進水泥的那一邊', '找找看有沒有那間橘色燈光的小房間', '盯著牆角那面跟牆一樣大的鏡子'].map((text, i) => ({ text, h: 30, x: 40, y: 500 + i * 30, xl: 30, xr: 400, yt: 490 + i * 30, yb: 510 + i * 30 }));
const head = [{ text: 'Level 0「大廳」', h: 30 }];
const S0 = { stats: {}, learned: {}, badLevels: [], avoidDecimal: true };
let r = A.analyze(main2, head, S0);
console.log('kind', r.kind, 'event', r.guide && r.guide.event && r.guide.event.title, 'opts', r.options.map(o => [o.title.slice(0, 8), +o.score.toFixed(2), o.pkind]));
t('event recognised', r.guide && r.guide.event && /褪色/.test(r.guide.event.title));
r = A.analyze(main2, head, Object.assign({}, S0, { badLevels: ['鏡子', '管道夢境'] }));
console.log('避開', JSON.stringify(r.avoidWarn));
t('avoid keyword hit', r.avoidWarn.some(w => /鏡子/.test(w.why)) && r.options[2].avoid);
t('avoid level hit', r.avoidWarn.some(w => /管道夢境/.test(w.why)));
r = A.analyze(main2, head, Object.assign({}, S0, { badLevels: ['0.5'] }));
t('avoid by level number', r.avoidWarn.some(w => /混沌結構/.test(w.why)));
const nx = R.nextHops('level0', 'level3', {});
console.log('next hops to Level 3', nx.levels, 'hops', nx.hops);
r = A.analyze(main2, head, Object.assign({}, S0, { routeNext: nx }));
console.log('目標', r.routeHit, r.options.map(o => [o.title.slice(0, 6), o.route, +o.score.toFixed(2)]), 'best', r.best);
t('route hit', r.routeHit.length > 0);
r = A.analyze(main2, head, Object.assign({}, S0, { routeNext: R.nextHops('level0', 'level0_5', {}) }));
t('direct target', r.options[2].route === 'target' && r.best === 2);
console.log(`\n${ok} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
