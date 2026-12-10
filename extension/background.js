// 背景：只負責截圖（host_permissions 有 <all_urls>，不用再按圖示或 Alt+Q 授權；只有遊戲分頁的 content script 會要求截圖，而且只截它自己是使用中分頁的時候）。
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
// 所有截圖排隊，任何 1 秒內最多 2 次（偵測畫面用的 JPEG 和接著要辨識的 PNG 可以連著截，不用多等）；
// 還是撞到上限就等一下再試（最多 3 次）
const CAP_WINDOW = 1050;
let capChain = Promise.resolve(), capTimes = [0, 0];
const wait = ms => new Promise(r => setTimeout(r, ms));
// format：'jpeg'（只用來看畫面有沒有變，編碼／解碼快很多）或 'png'（要辨識文字、量顏色時用，沒有失真）
function queuedCapture(windowId, format) {
  const opts = format === 'jpeg' ? { format: 'jpeg', quality: 85 } : { format: 'png' };
  const run = async () => {
    for (let tries = 0; ; tries++) {
      const gap = capTimes[0] + CAP_WINDOW - Date.now();
      if (gap > 0) await wait(gap);
      capTimes = [capTimes[1], Date.now()];
      try { return await chrome.tabs.captureVisibleTab(windowId, opts); }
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
      const dataUrl = await queuedCapture(tab.windowId, msg.format);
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

// 重新載入小幫手（面板「重新載入小幫手」）：載入後把新版注入已經開著的遊戲分頁，不用重新整理遊戲
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'reloadExt') chrome.runtime.reload();
});
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const cs = chrome.runtime.getManifest().content_scripts[0];
    const tabs = await chrome.tabs.query({ url: cs.matches });
    for (const t of tabs) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => { window.__hulinReinject = true; } });
        await chrome.scripting.executeScript({ target: { tabId: t.id }, files: cs.js });
      } catch (e) {}
    }
  } catch (e) {}
});

// 📚 查詢頁（委託／結局／怪物前綴／弱點抗性／合成配方）
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== 'openRef') return;
  chrome.tabs.create({ url: chrome.runtime.getURL('ref.html') }).catch(() => {});
});
