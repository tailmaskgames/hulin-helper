// 離線測試：node tests/combat.test.js。戰鬥選單選項太多、「逃跑」被擠到下面時要往下捲。
const path = require('path');
const ext = path.join(__dirname, '..', 'extension');
globalThis.HulinKB = require(path.join(ext, 'lib/kb.js'));
const A = require(path.join(ext, 'lib/advisor.js'));
let ok = 0, bad = 0; const t = (name, c) => { if (c) ok++; else { bad++; console.log('FAIL', name); } };
const L = arr => arr.map((text, i) => ({ text, h: 30, x: 300, y: 400 + i * 40, xl: 40, xr: 1400, yt: 385 + i * 40, yb: 415 + i * 40 }));
const menu = ['【戰鬥】嗡嗡體', '輪到你了！選擇行動', '攻擊 右手：拳頭，傷害 1d2 鈍擊（力量）', '技能 撤退路線、緊急處置', '防禦／閃躲 防禦：傷害減半、防禦 +2｜閃躲：防禦 +5',
  '切換武器 背包裡沒有其他武器', '用機關：弄響車子的警報器 擲感知，難度 12；一場一次', '使用物品 背包裡有 4 個消耗品'];
const base = { stats: {}, learned: {}, badLevels: [], playstyle: 'flee', usedSkills: { 撤退路線: 1 }, skillMenuShut: true, vitals: { hp: 0.3, san: 0.8 } };
let r = A.analyze(L(menu), [{ text: 'Level 1「停車區」', h: 30 }], base);
console.log(r.kind, '→', r.combat && r.combat.steps && r.combat.steps[0], '| needScroll', r.combat && r.combat.needScroll);
t('combat detected', r.kind === 'combat');
t('asks to scroll', r.combat && r.combat.needScroll === true && r.best < 0);
r = A.analyze(L(menu), [{ text: 'Level 1「停車區」', h: 30 }], Object.assign({}, base, { fleeScrolled: true }));
t('after scrolling once, no loop', !(r.combat && r.combat.needScroll));
r = A.analyze(L(menu.concat(['逃跑 擲敏捷，難度 12'])), [{ text: 'Level 1「停車區」', h: 30 }], base);
console.log('看得到逃跑：', r.options[r.best] && r.options[r.best].title);
t('flee visible → pick flee', r.options[r.best] && /逃跑/.test(r.options[r.best].title));
r = A.analyze(L(menu), [{ text: 'Level 1「停車區」', h: 30 }], Object.assign({}, base, { usedSkills: {}, skillMenuShut: false }));
console.log('技能還沒用：', r.options[r.best] && r.options[r.best].title, '|', r.combat.steps[0]);
t('escape skill first via menu', r.options[r.best] && /^技能/.test(r.options[r.best].title));
r = A.analyze(L(['【戰鬥】嗡嗡體', '輪到你了！選擇行動', '撤退路線（方向感） 指出退路：自己和願意跟著走的隊友，敏捷 +5 嘗試逃離戰鬥（每場一次）', '緊急處置（急救訓練） 替狀況最差的隊友回復 4＋智力÷2 體力', '← 返回']), [{ text: 'Level 1「停車區」', h: 30 }], Object.assign({}, base, { usedSkills: {}, skillMenuShut: false }));
t('submenu picks retreat', r.options[r.best] && /撤退路線/.test(r.options[r.best].title));
console.log(`combat: ${ok} ok, ${bad} fail`);
process.exit(bad ? 1 : 0);
