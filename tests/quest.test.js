// 離線測試：node tests/quest.test.js。委託拆階段、排多停靠點路線、認委託選項（用 extension/ 裡真的攻略和委託資料）。
const path = require('path');
const ext = path.join(__dirname, '..', 'extension');
const zlib = require('zlib'), fs = require('fs');
const db = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ext, 'data/guide.json.gz'))));
const G = require(path.join(ext, 'lib/guide.js')); G.load(db);
const R = require(path.join(ext, 'lib/route.js')); R.load(db, G);
const Q = require(path.join(ext, 'lib/quest.js'));
const ref = require(path.join(ext, 'data/ref.json'));
let ok = 0, bad = 0; const t = (name, c) => { if (c) ok++; else { bad++; console.log('FAIL', name); } };
const lab = id => (R.level(id) ? R.level(id).label : id);

t('載入委託', Q.load(ref.quests, R) === ref.quests.length);
const pink = Q.get('粉紅色的紙條');
t('粉紅紙條 4 個階段', pink && pink.stages.length === 4);
console.log('粉紅紙條：接取', pink.accept.levels, pink.accept.event, '| 階段', pink.stages.map(s => s.levels.join('/')), '| 交付', pink.deliver);
t('階段 1：37 或 30', pink.stages[0].levels.includes('level37') && pink.stages[0].levels.includes('level30'));
t('階段 2：154 或 154.1', pink.stages[1].levels.length === 2);
t('階段 3：11 或 Fun', pink.stages[2].levels.includes('level11') && pink.stages[2].levels.length === 2);
t('接取：Level 1 的粉紅色的紙團', pink.accept.levels[0] === 'level1' && pink.accept.event === '粉紅色的紙團');
t('交付：回去找紙條', pink.deliver.kind === 'return' && /回去找紙條/.test(pink.deliver.back));
const gauge = Q.get('還在跳的壓力表');
t('壓力表：做在 3、交在 2', gauge.stages[0].levels.join() === 'level3' && gauge.deliver.level === 'level2');
const cave = Q.get('紫色洞穴裡的紀錄');
console.log('紫色洞穴：', cave.stages.map(s => s.label + '=' + s.levels.join('/')), cave.deliver.level);
t('紫色洞穴執行：L64', cave.stages[cave.stages.length - 1].levels.join() === 'level64');
for (const q of Q.all()) { const miss = q.stages.filter(s => !s.levels.length); if (miss.length) console.log('沒有樓層的階段：', q.t, miss.map(s => s.label)); }

let ms = Date.now();
const p1 = Q.plan('level1', [{ t: '粉紅色的紙條', acc: false, done: [] }], R);
console.log(`\n粉紅紙條（從 L1、還沒接）${Date.now() - ms}ms 總花費 ${p1.total}`);
for (const s of p1.stops) console.log('  ', s.kind, lab(s.level), s.stage ? s.stage.label : '', 'cost', s.cost, s.noRoute ? '沒路' : '');
console.log('  ', p1.notes);
t('先接再做', p1.stops[0].kind === 'accept' && p1.stops[0].level === 'level1');
t('四個階段都排到', p1.stops.filter(s => s.kind === 'stage').length === 4);

ms = Date.now();
const p2 = Q.plan('level4', [{ t: '粉紅色的紙條', acc: true, done: [0] }, { t: '還在跳的壓力表', acc: true, done: [] }], R);
console.log(`\n粉紅紙條做完階段1＋壓力表（從 L4）${Date.now() - ms}ms 總花費 ${p2.total}`);
for (const s of p2.stops) console.log('  ', s.kind, s.t, lab(s.level), s.stage ? s.stage.label : '', 'cost', s.cost);
t('做完的階段不排', !p2.stops.some(s => s.t === '粉紅色的紙條' && s.stage && s.stage.i === 0));
const gi = p2.stops.findIndex(s => s.t === '還在跳的壓力表' && s.kind === 'stage'), di = p2.stops.findIndex(s => s.t === '還在跳的壓力表' && s.kind === 'deliver');
t('壓力表先做再交', gi >= 0 && di > gi);
t('從 L4 先做 L4 的階段（花費 0）', p2.stops[0].cost === 0 && p2.stops[0].level === 'level4');

// 認選項
const act = { '粉紅色的紙條': { acc: true, done: [0, 1, 2, 3] }, '還在跳的壓力表': { acc: true, done: [] } };
const a1 = Q.optionAct({ title: '回去找紙條（交付「粉紅色的紙條」）' }, { active: act });
t('交付：階段做完加分', a1 && a1.act === 'deliver' && a1.score > 0);
const a2 = Q.optionAct({ title: '回去找管線商人（交付「還在跳的壓力表」）' }, { active: act });
t('交付：還沒做完扣分', a2 && a2.act === 'wait' && a2.score < 0);
const a3 = Q.optionAct({ title: '撿起來讀', guide: { success: '全隊；得粉紅色的皺紙條；記下線索:粉紅色的皺紙條' } }, { active: {}, autoAccept: true, levelId: 'level1', evTitle: '粉紅色的紙團' });
t('接取：撿紙團', a3 && a3.act === 'accept' && a3.t === '粉紅色的紙條');
const a4 = Q.optionAct({ title: '不要撿' }, { active: {}, autoAccept: true, levelId: 'level1', evTitle: '粉紅色的紙團' });
t('不要撿不算接', !a4);
const a5 = Q.optionAct({ title: '撿起來讀' }, { active: {}, autoAccept: false, levelId: 'level1', evTitle: '粉紅色的紙團' });
t('沒開自動接就不接', !a5);
const a6 = Q.optionAct({ title: '小心地把它轉下來', guide: { success: '全隊；目標完成（推進委託）' } }, { active: act, levelId: 'level3', evTitle: '還在跳的壓力表' });
t('推進委託', a6 && a6.act === 'advance' && a6.t === '還在跳的壓力表' && a6.score >= 3);
const a7 = Q.optionAct({ title: '回去找紙條（交付「粉紅色的級條」）' }, { active: act });
t('OCR 讀錯一個字也認得', a7 && a7.act === 'deliver');

const a8 = Q.optionAct({ title: '看看他賣什麼' }, { active: {}, autoAccept: true, levelId: 'level1', evTitle: '流浪商人', story: '流浪商人揹著一大包東西' });
t('商人「看看他賣什麼」不算接委託', !a8);
const a9 = Q.optionAct({ title: '答應幫他送信' }, { active: {}, autoAccept: true, levelId: 'level3', evTitle: '流浪商人', story: '流浪商人揹著一大包東西' });
t('商人「答應幫他送信」算接委託', a9 && a9.act === 'accept' && a9.t === '流浪商人的信');
const p3 = Q.plan('level1', [{ t: '沿著鐵軌去的人', acc: false, done: [] }], R);
t('還沒接、又不知道去哪接：不排路線', p3.stops.length === 0 && p3.notes.length === 1);
t('接取站在前、階段站記得要先接', p1.stops[1].deps.includes(0) && !p1.stops[0].deps.length);
const a10 = Q.optionAct({ title: '繞過去看看' }, { active: act, levelId: 'level3', evTitle: '還在跳的壓力表' });
t('只是事件對上：加分但不算做完', a10 && a10.act === 'hint' && a10.score > 0);
const bag = Q.readBag(['屬性', '力量 3', '委託', '粉紅色的紙條', '讓我泡在發光的粉紅色水裡 ✔', '搭一班很久的車', '還在跳的壓力表']);
console.log('背包讀到：', JSON.stringify(bag));
t('背包認出兩個委託', bag.length === 2);
t('背包認出打勾的階段', bag[0].done.includes(0) && !bag[0].done.includes(1));

// 實際背包畫面（2026-12 截圖）：委託標題 → 星等＋名稱 → 目標說明 → 投票放棄按鈕 → 屬性
const shot = ['等級 3 經驗 7/30', '攻擊 右手 1d6+8 鈍擊', '委託', '★☆☆☆☆ 補給站的杏仁水', '把一箱杏仁水，送到 Level 2 四處遊走的管線商人那裡',
  '投票放棄「補給站的杏仁水」（答應了的事沒做完，會有點過意不去）', '屬性', '力量 6+1=7', '特殊能力', '廚師'];
const b1 = Q.readBag(shot);
t('截圖：認出補給站的杏仁水', b1.length === 1 && b1[0].t === '補給站的杏仁水' && b1[0].done.length === 0);
// 名稱整行讀壞：靠「投票放棄「…」」那行認
const b2 = Q.readBag(['委託', '★☆☆☆☆ 補紹站白勺杏亡水', '把一箱杏仁水，送到 Level 2 四處遊走的管線商人那裡', '投票放棄「補給站的杏仁水」', '屬性']);
t('名稱讀壞：靠投票放棄那行認', b2.length === 1 && b2[0].t === '補給站的杏仁水');
// 名稱和按鈕都讀壞：靠目標說明（折成兩行）認
const b3 = Q.readBag(['委託', '★☆☆ 口口口', '到 Level 3 拆一個還會動的壓力表，', '帶回 Level 2 給管線商人', '屬性']);
t('名稱讀壞：靠兩行目標說明認', b3.length === 1 && b3[0].t === '還在跳的壓力表');
// 屬性區以後的字不算（能力說明剛好提到委託名也不會被認）
const b4 = Q.readBag(['委託', '★☆☆☆☆ 補給站的杏仁水', '屬性', '特殊能力', '流浪商人的信']);
t('屬性以下不讀', b4.length === 1);
// 多階段委託：「按下列階段目標完成」不算做完
const b5 = Q.readBag(['委託', '★★★★☆ 粉紅色的紙條', '按下列階段目標完成，再核對交付。', '屬性']);
t('通用說明不算目標完成', b5.length === 1 && b5[0].done.length === 0);
const b6 = Q.readBag(['委託', '★☆☆☆☆ 還在跳的壓力表', '目標完成，回去交付', '屬性']);
t('「目標完成」＝階段全做完', b6.length === 1 && b6[0].done.length === Q.get('還在跳的壓力表').stages.length);

// 接進選項加減分（lib/prefs.js 的 ⑧）
const P = require(path.join(ext, 'lib/prefs.js'));
const res = { kind: 'choice', story: ['地上有一團皺巴巴的粉紅色紙。'], guide: { event: { title: '粉紅色的紙團' }, level: { id: 'level1', label: 'Level 1 · 停車區' } },
  options: [{ title: '撿起來讀', score: 0, hits: [], guide: { success: '全隊；得粉紅色的皺紙條；記下線索:粉紅色的皺紙條' } }, { title: '不要撿', score: 0, hits: [], guide: { success: '沒事（直接繼續）' } }] };
P.adjust(res, { questCtx: { active: {}, autoAccept: true, levelId: 'level1' } });
console.log('加減分：', res.options.map(o => `${o.title} ${o.score} ${o.hits.map(h => h.note).join('/')}`));
t('prefs：撿紙團加分、記下委託', res.options[0].score > res.options[1].score && res.options[0].quest && res.options[0].quest.act === 'accept');

console.log(`quest: ${ok} ok, ${bad} fail`);
process.exitCode = bad ? 1 : 0;
