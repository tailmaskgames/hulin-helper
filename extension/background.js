// 背景：只負責截圖（需要使用者按過擴充功能圖示或 Alt+Q 授權 activeTab）。
// OCR 在遊戲分頁自己的 content script 裡做：背景／offscreen 程序在 Windows 11 會被降成效率模式，慢十幾倍。
'use strict';

// 點工具列圖示：顯示／隱藏面板（同時授權這個分頁截圖）
chrome.action.onClicked.addListener(tab => {
  if (tab && tab.id != null) chrome.tabs.sendMessage(tab.id, { type: 'toggle' }).catch(() => {});
});

// Alt+Q：立即分析（同時授權）
chrome.commands.onCommand.addListener((cmd, tab) => {
  if (cmd === 'analyze-now' && tab && tab.id != null) {
    chrome.tabs.sendMessage(tab.id, { type: 'analyze-now' }).catch(() => {});
  }
});

// Chrome 限制 captureVisibleTab 每秒最多 2 次（MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND）：
// 所有截圖排隊、兩次之間至少隔 550 毫秒；還是撞到上限就等一下再試（最多 3 次）
const CAP_GAP = 550;
let capChain = Promise.resolve(), lastCapAt = 0;
const wait = ms => new Promise(r => setTimeout(r, ms));
function queuedCapture(windowId) {
  const run = async () => {
    for (let tries = 0; ; tries++) {
      const gap = lastCapAt + CAP_GAP - Date.now();
      if (gap > 0) await wait(gap);
      lastCapAt = Date.now();
      try { return await chrome.tabs.captureVisibleTab(windowId, { format: 'png' }); }
      catch (e) {
        if (tries < 3 && /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(String((e && e.message) || e))) { await wait(600); continue; }
        throw e;
      }
    }
  };
  const p = capChain.then(run, run);
  capChain = p.catch(() => {});
  return p;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== 'capture' || !sender.tab) return;
  (async () => {
    try {
      const tab = sender.tab;
      // 只截遊戲分頁本身：使用者切到別的分頁時不截
      const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
      if (!active || active.id !== tab.id) return sendResponse({ skipped: true, reason: 'not-active' });
      const dataUrl = await queuedCapture(tab.windowId);
      sendResponse({ dataUrl });
    } catch (e) {
      const m = String((e && e.message) || e);
      sendResponse({ error: m, needGrant: /activeTab|all_urls|permission/i.test(m) });
    }
  })();
  return true;
});

// 桌面通知（危險暫停、一局結束）：點通知就切回遊戲分頁
const notifTabs = {};
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type !== 'notify' || !sender.tab) return;
  const id = 'hulin-' + Date.now();
  notifTabs[id] = { tabId: sender.tab.id, windowId: sender.tab.windowId };
  chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon128.png', title: String(msg.title || '後室小幫手'), message: String(msg.message || ''), priority: 2 }).catch(() => {});
});
chrome.notifications.onClicked.addListener(id => {
  const t = notifTabs[id];
  if (!t) return;
  chrome.tabs.update(t.tabId, { active: true }).catch(() => {});
  chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
  chrome.notifications.clear(id).catch(() => {});
  delete notifTabs[id];
});

// 📚 查詢頁（委託／結局／怪物前綴／弱點抗性／合成配方）
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== 'openRef') return;
  chrome.tabs.create({ url: chrome.runtime.getURL('ref.html') }).catch(() => {});
});
