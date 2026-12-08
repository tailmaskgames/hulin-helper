// 離線測試：node tests/wiki.test.js。玩家 wiki 的樓層資料：查樓層、選項對得上的說明、出口加進路線圖。
const path = require('path'), zlib = require('zlib'), fs = require('fs');
const ext = path.join(__dirname, '..', 'extension');
const db = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ext, 'data/guide.json.gz'))));
globalThis.HulinKB = require(path.join(ext, 'lib/kb.js'));
const G = require(path.join(ext, 'lib/guide.js')); G.load(db); globalThis.HulinGuide = G;
const R = require(path.join(ext, 'lib/route.js')); R.load(db, G); globalThis.HulinRoute = R;
const W = require(path.join(ext, 'lib/wiki.js')); globalThis.HulinWiki = W;
require(path.join(ext, 'lib/causes.js')); require(path.join(ext, 'lib/learn.js')); require(path.join(ext, 'lib/seen.js')); require(path.join(ext, 'lib/prefs.js'));
const A = require(path.join(ext, 'lib/advisor.js'));
let ok = 0, bad = 0; const t = (name, c) => { if (c) ok++; else { bad++; console.log('FAIL', name); } };

const n = W.load(JSON.parse(fs.readFileSync(path.join(ext, 'data/wiki.json'))));
console.log('wiki 樓層數', n, '|', W.source);
t('loaded', n > 250);
t('level by label', W.level('Level 79 · 郊外的弦音').name === '郊外的弦音' && W.level('Level 0「大廳」').exits.length > 20 && W.level('Level 0.5').key === '0.5');
t('unknown level', W.level('Level 99999') === null && W.level('') === null);

// 選項對得上出口的觸發條件
let h = W.optionHints('Level 2', '向下的防火門');
console.log('Level 2「向下的防火門」→', h.map(x => x.brief));
t('exit by plain way (and not the look-alike 向上的防火門)', h.length === 1 && h[0].kind === 'exit' && /L3/.test(h[0].brief));
h = W.optionHints('Level 79', '暗門'); t('short way', h[0] && /L6/.test(h[0].brief));
h = W.optionHints('Level 0', '盯著跟牆壁一樣大的鏡了');    // OCR 認錯一個字
t('ocr typo', h[0] && /L0\.5/.test(h[0].brief));
// 選項對得上筆記裡引用的字
h = W.optionHints('Level 2', '往有很小很小的叫聲走');
console.log('Level 2「往有很小很小的叫聲走」→', h.map(x => x.brief));
t('note hint', h[0] && h[0].kind === 'note' && /貓/.test(h[0].brief) && h[0].brief.length <= 40);
h = W.optionHints('Level 161', '往營地走'); console.log('Level 161「往營地走」→', h.map(x => [x.brief, x.score]));
t('warning note is negative', h[0] && h[0].score < 0);
t('no false hit', W.optionHints('Level 2', '坐下來休息一下').length === 0);
// Discord 補充的層
t('dc level', W.level('Level 349') && W.level('Level 349').dc === 1 && W.optionHints('Level 349', '從邊緣跳下去')[0]);

// 接到選項分析
const mk = lines => lines.map((text, i) => ({ text, h: 30, x: 40, y: 500 + i * 30, xl: 30, xr: 400, yt: 490 + i * 30, yb: 510 + i * 30 }));
let res = A.analyze(mk(['要走哪條路？', '往有很小很小的叫聲走', '向下的防火門', '鍍鉻的門']), [{ text: 'Level 2「管道夢境」', h: 30 }], { stats: {}, learned: {}, badLevels: ['發電站'], avoidDecimal: true });
for (const o of res.options) console.log('  ', o.title, '→', o.hits.filter(x => x.wiki).map(x => `[wiki] ${x.note}`).join('　') || '(無)', o.avoid ? '🚫' + o.avoid : '');
t('analyze: note hit', res.options[0].hits.some(x => x.wiki && /貓/.test(x.note)));
t('analyze: guide already knows the exit → no duplicate wiki tag, avoid list still applies', !res.options[1].hits.some(x => x.wiki) && res.options[1].avoid && res.avoidWarn.length === 1);
t('analyze: exit to level', res.options[2].hits.some(x => x.wiki && /L400/.test(x.note)));
// 目標房間：wiki 的出口也會標 🎯
R.addWiki(W.edges(), {});
res = A.analyze(mk(['要走哪條路？', '往有很小很小的叫聲走', '鍍鉻的門']), [{ text: 'Level 2「管道夢境」', h: 30 }], { stats: {}, learned: {}, badLevels: [], routeNext: { target: R.level(R.idOf('Level 400')), levels: {}, evs: {} } });
t('analyze: wiki exit reaches route target', res.options[1].route === 'target');

// 路線圖：wiki 才有的層可以當目標
const id = R.idOf('Level 483.5'); const lv = R.level(id);
console.log('wiki 才有的層：', id, lv && lv.label);
t('wiki-only level in graph', lv && /483\.5/.test(lv.label));
const rt = R.route(R.idOf('Level 483'), id, { mode: 'fast' }) || R.route('level0', id, { mode: 'fast' });
console.log('到 Level 483.5：', rt && rt.steps.map(s => R.level(s.to).label + '（' + R.describe(s.edge).how + '）').join(' → '));
t('route to wiki-only level', !!rt && rt.steps.length >= 1);
t('find wiki-only level', R.findLevels('483.5').some(l => l.id === id));
const r2 = R.route('level2', R.idOf('Level 400'), { mode: 'fast' });
console.log('Level 2 → 400：', r2 && r2.steps.map(s => R.describe(s.edge).how).join(' → '));
t('wiki edge used', r2 && r2.hops === 1);
// 手繪地圖：隨機事件通往哪一層、危險度、建議
h = W.optionHints('Level 0', '查看山的海報');
console.log('「查看山的海報」→', h.map(x => [x.kind, x.brief, x.score]));
t('event hint: dangerous', h[0] && h[0].kind === 'event' && /L161/.test(h[0].brief) && /不要碰/.test(h[0].brief) && h[0].score <= -2 && !h.some(x => x.kind === 'exit' && /161/.test(x.to)));
h = W.optionHints('Level 7', '推開那扇藍色的門'); console.log('「推開那扇藍色的門」→', h.map(x => [x.brief, x.score]));
t('event hint: safe (all levels)', h[0] && /L499/.test(h[0].brief) && h[0].score > 0);
t('event restricted to its levels', W.optionHints('Level 300', '看看那塊黃銅的牆壁').length === 0 && W.optionHints('Level 3', '黃銅的牆').length === 1);
res = A.analyze(mk(['要走哪條路？', '查看山的海報', '往右邊的走廊走']), [{ text: 'Level 0「大廳」', h: 30 }], { stats: {}, learned: {}, badLevels: [] });
const eh = res.options[0].hits.find(x => x.wiki);
console.log('選項分析：', res.options[0].title, '→', eh && `[${eh.src}] ${eh.note}`, '| 分數', res.options.map(o => +o.score.toFixed(1)), '| 推薦', res.best);
t('analyze: event hint lowers the option', eh && eh.src === '地圖' && res.best === 1);
// 前綴的精確效果、怪物掉落
const aff = [{ t: '強壯的', eff: '更耐打，下手也更重', tip: '舊的說明' }]; W.mergeAffixes(aff);
t('affix exact effect', aff[0].tip === '體力 +20%、傷害 +2' && aff.some(x => x.t === '黏人的'));
const en = [{ t: '竊皮者', wr: '弱點：火焰、斬擊；抗性：鈍擊' }]; const added = W.mergeEnemies(en);
t('enemy drops merged', en[0].drop && /菜刀/.test(en[0].drop) && en[0].wr === '弱點：火焰、斬擊；抗性：鈍擊' && added > 50);
console.log(`\n${ok} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
