// OCR 擷取範圍（以遊戲畫布的比例表示，0~1）。
// main：左側劇情面板下半部＋選項框（不同視窗比例下選項框位置會變，所以範圍放大，再用標題列切開）
// header：左上角的 Level 名稱
// party：右上角的隊伍卡（找「（你）」那一行，自動認出角色名稱）
// sheet：按 B 打開的「背包與裝備」視窗左半邊（角色資料＋屬性）
(function (root) {
  'use strict';
  const DEFAULT = {
    main: { x0: 0.005, y0: 0.42, x1: 0.645, y1: 0.995 },
    header: { x0: 0.0, y0: 0.0, x1: 0.32, y1: 0.07 },
    party: { x0: 0.655, y0: 0.045, x1: 1.0, y1: 0.2 },
    sheet: { x0: 0.075, y0: 0.18, x1: 0.385, y1: 0.86 },
  };
  const api = { DEFAULT };
  root.HulinRegions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
