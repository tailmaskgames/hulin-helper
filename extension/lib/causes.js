// 失敗模式清單：常見的「出事原因」→ 當時做了什麼（或缺了什麼）→ 之後要調整什麼。
// 習慣學習（lib/learn.js）每一局結束時回頭看這一局的選擇紀錄：做過清單上的操作、最後又真的出事，就把那一項的權重調高。
//
// 來源：公開網路上找不到這款遊戲的討論串（社群討論在官方 Discord），所以清單是從玩家整理的攻略資料回推的：
//   ・293 層的樓層提示：229 層提到「狀態」、208 層「食水」、187 層「治療」、159 層「戰鬥」、142 層「理智」、92 層「可提前規劃撤退」、24 層「避免盲試」
//   ・事件選項的失敗結果：6,576 個扣體力、6,280 個扣理智、400 個變成戰鬥
//   ・失敗結果給的狀態：失溫 227、作嘔 148、受傷 104、疲憊 74、疑神疑鬼 67、感染 65、出血 65、中毒 38
// 要加新的模式：照下面的格式加一筆（test 回傳 0～1，代表「這一步有多像這種失誤」）。
(function (root) {
  'use strict';

  const low = (v, th) => v != null && v <= th;
  // 身上有沒有某類東西：true／false／null（沒讀過背包＝不知道，算一半）
  const lacks = h => (h === false ? 1 : h == null ? 0.5 : 0);

  // 狀態 → 能治它的物品（items.json 的 cures 代號）
  const STATUS_CURE = { 失溫: 'hypothermia', 作嘔: 'nausea', 受傷: 'injured', 疲憊: 'exhaustion', 疑神疑鬼: 'paranoia', 感染: 'infected', 出血: 'bleeding',
    中毒: 'poisoned', 凍傷: 'frostbite', 骨折: 'fractured', 被注視: 'watched', 虛弱: 'weakened', 中暑: 'heatstroke', 肺部發炎: 'lung_inflamed', 不屬於自己的記憶: 'foreign_memories' };

  // s＝一步選擇的紀錄（learn.js 的 makeStep）。ends＝這種失誤通常造成哪種結束
  const PATTERNS = [
    { id: 'thirst', name: '快渴了還沒帶水', ends: ['water', 'hp'], src: '208/293 層的提示提到食水',
      fix: '水類優先度↑；口渴時偏好商店',
      test: s => (low(s.v.water, 0.4) && !s.shop ? lacks(s.has.water) * (s.v.water <= 0.2 ? 1 : 0.6) : 0) },
    { id: 'hunger', name: '快餓了還沒帶食物', ends: ['food', 'hp'], src: '208/293 層的提示提到食水',
      fix: '食物優先度↑；飢餓時偏好商店',
      test: s => (low(s.v.food, 0.4) && !s.shop ? lacks(s.has.food) * (s.v.food <= 0.2 ? 1 : 0.6) : 0) },
    { id: 'san_gamble', name: '理智低還選會扣理智的', ends: ['san'], src: '6,280 個失敗結果會扣理智',
      fix: '理智低時，扣理智的選項多扣分',
      test: s => (low(s.v.san, 0.5) && s.dSan <= -0.5 ? Math.min(1, -s.dSan / 3) * (s.v.san <= 0.3 ? 1 : 0.7) : 0) },
    { id: 'san_empty', name: '理智低、沒有回理智的東西', ends: ['san'], src: '142/293 層的提示提到理智',
      fix: '杏仁水、鎮靜劑優先度↑',
      test: s => (low(s.v.san, 0.4) ? lacks(s.has.calm) : 0) },
    { id: 'hp_gamble', name: '體力低還選會扣體力的', ends: ['hp'], src: '6,576 個失敗結果會扣體力',
      fix: '體力低時，扣體力的選項多扣分',
      test: s => (low(s.v.hp, 0.5) && s.dHp <= -0.5 && !s.fight ? Math.min(1, -s.dHp / 3) * (s.v.hp <= 0.3 ? 1 : 0.7) : 0) },
    { id: 'hp_empty', name: '體力低、沒有回體力的東西', ends: ['hp'], src: '187/293 層的提示提到治療',
      fix: '繃帶、急救包優先度↑',
      test: s => (low(s.v.hp, 0.4) ? lacks(s.has.heal) : 0) },
    { id: 'hp_fight', name: '體力低還走戰鬥路線', ends: ['hp'], src: '159 層提到戰鬥，「不宜帶傷久留」',
      fix: '體力低時，戰鬥路線多扣分；護甲↑',
      test: s => (s.fight && low(s.v.hp, 0.6) ? (s.v.hp <= 0.35 ? 1 : 0.6) : 0) },
    { id: 'no_flee', name: '戰鬥中體力低還不逃', ends: ['hp'], src: '92 層寫「可提前規劃撤退」',
      fix: '提早逃跑（門檻往上調）；逃跑／先攻裝備↑',
      test: s => (s.kind === 'combat' && s.atk && s.hasFlee && low(s.v.hp, 0.45) ? (s.v.hp <= 0.3 ? 1 : 0.6) : 0) },
    { id: 'unarmed', name: '空手進戰鬥', ends: ['hp'], src: '武器會用壞，空手傷害只有 1',
      fix: '武器優先度↑；空手時戰鬥路線多扣分',
      test: s => ((s.fight || (s.kind === 'combat' && s.atk)) && s.has.weapon === false ? 1 : 0) },
    { id: 'low_odds', name: '硬賭低成功率的檢定', ends: ['hp', 'san'], src: '24 層寫「避免盲試」',
      fix: '成功率低、失敗會受傷的選項多扣分',
      test: s => (s.p != null && s.p < 0.4 && (s.fHp < 0 || s.fSan < 0 || s.fFight) ? (0.4 - s.p) / 0.4 * 0.6 + 0.4 : 0) },
    { id: 'danger', name: '進了危險層或小數點層', ends: ['hp', 'san', 'water', 'food', 'other'], src: '危險度「高」126 層、「極高」3 層',
      fix: '通往危險層的選項多扣分',
      test: s => (/極高|极高/.test(s.danger || '') ? 1 : s.dec ? 0.6 : /^高/.test(s.danger || '') ? 0.4 : 0) },
    { id: 'status', name: '會中狀態、身上沒有藥', ends: ['hp', 'san', 'other'], src: '229/293 層的提示提到狀態',
      fix: '能治那些狀態的藥優先度↑',
      test: s => (s.stNo && s.stNo.length ? Math.min(1, 0.5 + s.stNo.length * 0.25) : 0) },
    { id: 'skip_rest', name: '狀態差、有休息卻不選', ends: ['hp', 'san'], src: '8 層寫「缺少常規休息卡」（能休息的機會不多）',
      fix: '體力或理智低時，休息選項加分',
      test: s => (s.hasRest && !s.rest && (low(s.v.hp, 0.4) || low(s.v.san, 0.4)) ? 0.8 : 0) },
    { id: 'kb', name: '選了知識庫警告的選項', ends: ['hp', 'san', 'other'], src: '實戰知識庫的負面規則',
      fix: '知識庫警告的扣分加重',
      test: s => (s.kb < 0 ? Math.min(1, -s.kb / 2) : 0) },
    { id: 'tape', name: '武器壞了、沒有膠帶', ends: ['hp'], src: '近戰武器有耐久，膠帶可以修',
      fix: '膠帶、耐用武器優先度↑',
      test: s => (s.evt === 'broke' ? lacks(s.has.tape) + 0.3 : 0) },
  ];
  // 結束時才看得出來的（不是哪一步的選擇）：e＝{ dead, cause, has, coins }
  const END_PATTERNS = [
    { id: 'hoard', name: '倒下時回復品還沒用', ends: ['hp', 'san', 'water', 'food'], src: '結束時背包還有對應的回復品',
      fix: '提早用（全自動的使用門檻往上調）',
      test: e => (e.dead && ((e.cause === 'hp' && e.has.heal) || (e.cause === 'san' && e.has.calm) || (e.cause === 'water' && e.has.water) || (e.cause === 'food' && e.has.food)) ? 1 : 0) },
    { id: 'rich', name: '倒下時硬幣還很多', ends: ['hp', 'san', 'water', 'food'], src: '結束時還有 8 枚以上硬幣',
      fix: '商店多買一點（消耗品優先度↑）',
      test: e => (e.dead && e.coins != null && e.coins >= 8 ? Math.min(1, e.coins / 16) : 0) },
  ];

  const api = { PATTERNS, END_PATTERNS, STATUS_CURE, lacks };
  root.HulinCauses = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
