// 離線測試：node tests/inv.test.js。背包畫面的裝備欄解析。
const path = require('path'), fs = require('fs');
const ext = path.join(__dirname, '..', 'extension');
const Shop = require(path.join(ext, 'lib/shop.js')); Shop.load(JSON.parse(fs.readFileSync(path.join(ext, 'data/items.json'))));
let ok = 0, bad = 0; const t = (name, c, info) => { if (c) ok++; else { bad++; console.log('FAIL', name, info || ''); } };
// 「[背包] 破舊的小背包」左邊被切掉，讀成「包]破舊的小背包」：是裝備欄，不是背包裡的東西
const inv = Shop.parseInventory(['背包 4/11 格 硬幣 0', '[右手] 空手（拳頭 傷害 1）', '[左手] 空手', '[頭部] —', '[身體] —', '? [腳部] 運動鞋', '先攻 +2、逃跑 +2',
  '? [飾品] 沒訊號的手機', '更容易察覺線索', '[飾品] —', '? 包]破舊的小背包', '背包 +2 格', '[手套] —', '繃帶 消耗品']);
t('bag slot read', inv.equip['背包'] && /背包/.test((Shop.item(inv.equip['背包']) || {}).n || ''), JSON.stringify(inv.equip));
t('backpack not counted as bag item', !Object.keys(inv.bag).some(id => /背包/.test((Shop.item(id) || {}).n || '')), JSON.stringify(inv.bag));
t('bandage still in bag', Object.keys(inv.bag).some(id => (Shop.item(id) || {}).n === '繃帶'), JSON.stringify(inv.bag));
t('gloves row after bag', '手套' in inv.equip, JSON.stringify(inv.equip));
t('count read', inv.used === 4 && inv.cap === 11);
// 裝備欄的「[背包]」沒讀到、只剩名字「登山背包」：名字以「背包」結尾，不能當成「名稱＋類型」的背包物品
const inv2 = Shop.parseInventory(['背包 6/13 格', '? [右手] 長木棍', '登山背包', '+5 格', '毛線帽 頭部', '繃帶 消耗品']);
t('name ending in 背包 not a bag item', !Object.keys(inv2.bag).some(id => /登山背包/.test((Shop.item(id) || {}).n || '')), JSON.stringify(inv2.bag));
t('typed row still counted', Object.keys(inv2.bag).some(id => (Shop.item(id) || {}).n === '毛線帽'), JSON.stringify(inv2.bag));
console.log(`inv: ${ok} ok, ${bad} fail`);
process.exit(bad ? 1 : 0);
