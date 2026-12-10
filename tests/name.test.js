// 離線測試：node tests/name.test.js。隊伍卡「（你）」前面的角色名字。
const A = require('../extension/lib/advisor.js');
let ok = 0, bad = 0; const t = (name, c, info) => { if (c) ok++; else { bad++; console.log('FAIL', name, info || ''); } };
const cases = [
  ['浣全法克 v1（你)熬夜的高中生', '浣全法克'],   // 「Lv1」的 L 不見了
  ['浣全法克 Lv1（你）', '浣全法克'],
  ['浣全法克Lv2（你）', '浣全法克'],
  ['流浪者126（你）', '流浪者126'],             // 名字本身有數字
];
for (const [s, want] of cases) { const got = A.detectName([{ text: s }]); t(s, got === want, got); }
console.log(`name: ${ok} ok, ${bad} fail`);
process.exit(bad ? 1 : 0);
