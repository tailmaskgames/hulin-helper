// 解析 OCR 文字 → 判斷畫面類型 → 算檢定成功率 → 套用知識庫給建議。
// 純函式（不碰 DOM），擴充功能和 Node 測試共用。
(function (root) {
  'use strict';
  const KB = root.HulinKB || (typeof require !== 'undefined' ? require('./kb.js') : null);
  if (!root.HulinGuide && typeof require !== 'undefined') { try { root.HulinGuide = require('./guide.js'); } catch (e) { /* 沒有資料庫也能用 */ } }

  const STATS = ['力量', '敏捷', '體質', '感知', '智力', '魅力'];
  const CJK = '\\u3400-\\u9fff\\uf900-\\ufaff';

  // ---------- 文字清理 ----------
  function normalize(s) {
    if (!s) return '';
    return s
      .replace(new RegExp(`(?<=[${CJK}，。、！？：；「」（）])[ \\t]+(?=[${CJK}，。、！？：；「」（）])`, 'g'), '')
      .replace(new RegExp(`(?<=[${CJK}])[ \\t]+(?=\\d)|(?<=\\d)[ \\t]+(?=[${CJK}])`, 'g'), ' ')
      .replace(/[擱攔欄]/g, '擲')
      .replace(/[雖難][㐀-鿿](?=\s*\d)/g, '難度')
      .replace(/加成\s*[4t十]\s*(\d)(?!\d)/g, '加成 +$1')
      .replace(/出口[㐀-鿿]度\s*(\d{1,2})\s*[\/7／]\s*(\d{2})/g, '出口進度 $1/$2')
      .replace(/對土|對上/g, '對上')
      .replace(/[（(〔［]/g, '（').replace(/[）)〕］]/g, '）')
      .replace(/[：:]/g, '：').replace(/[，,]/g, '，')
      .replace(/[？?]/g, '？').replace(/[！!]/g, '！')
      .replace(/[＋+]/g, '+').replace(/[／/]/g, '/')
      .replace(/[｜|]/g, '｜');
  }

  function cleanLine(line) {
    // 選項開頭的「★」常被認成一個字＋空白（例如「女 看著它…」），在合併空白之前先換回來
    line = String(line || '').replace(/^\s*[㐀-鿿★☆]\s+(?=[㐀-鿿]{2})/, '★');
    // 去掉右側按鈕、頭像造成的雜訊：3 個以上空白後面只剩 1~3 個字
    let parts = line.split(/\s{3,}/);
    if (parts.length > 1) {
      parts = parts.filter((p, i) => i === 0 || p.replace(/[^㐀-鿿\w]/g, '').length > 3);
    }
    let s = normalize(parts.join(' ').trim());
    s = s.replace(/^[-—_~、.,'"|｜「」\s]+(?=[^」]*$|[^「」]*「)/, '').replace(/^[-—_~、.,'"|｜\s]+/, '').replace(/[|｜.\s]+$/, '');
    s = s.replace(/（按右鍵可以取消）/, '').replace(/跟隨多數\s*：?\s*[開關]?/, '').trim();
    return s;
  }

  // 輸入可以是整段文字，或逐行 OCR 的 [{text, h}]（h＝行高，用來分辨小字說明列）
  function lineObjs(input) {
    const raw = Array.isArray(input)
      ? input.map(o => ({ t: o.text, h: o.h || 0, x: o.x, y: o.y, xl: o.xl, xr: o.xr, yt: o.yt, yb: o.yb }))
      : String(input || '').split(/\n+/).map(t => ({ t, h: 0 }));
    // hdr：原文有「跟隨多數」＝選項框的標題列（清理時會把那幾個字拿掉，所以先記下來）
    return raw.map(o => ({ t: cleanLine(o.t), h: o.h, x: o.x, y: o.y, xl: o.xl, xr: o.xr, yt: o.yt, yb: o.yb, hdr: /[跟隨]{1,2}多數|隨多數/.test(o.t || '') })).filter(o => {
      const cjk = (o.t.match(/[㐀-鿿]/g) || []).length;
      return cjk >= 2 || /\d/.test(o.t) && o.t.length >= 3;
    });
  }
  function lines(input) { return lineObjs(input).map(o => o.t); }
  function textOf(input) { return Array.isArray(input) ? input.map(o => o.text).join('\n') : String(input || ''); }

  // ---------- 模糊比對 ----------
  function lev(a, b) {
    const m = a.length, n = b.length; const d = Array.from({ length: m + 1 }, (_, i) => [i]);
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    return d[m][n];
  }
  // 關鍵字 3 字以上允許錯 1 字（OCR 常認錯一個字）
  function fuzzyHas(text, kw) {
    if (!kw) return false;
    if (text.includes(kw)) return true;
    if (kw.length < 3) return false;
    const L = kw.length;
    for (let i = 0; i + L <= text.length; i++) {
      if (lev(text.substr(i, L), kw) <= 1) return true;
    }
    return false;
  }

  function findStat(s) {
    let best = null, bestPos = Infinity;
    for (const st of STATS) {
      const p = s.indexOf(st);
      if (p >= 0 && p < bestPos) { best = st; bestPos = p; }
    }
    if (best) return best;
    // 模糊：兩個字錯一個，而且只能對到唯一一個屬性
    const hits = new Set();
    for (let i = 0; i + 2 <= s.length; i++) {
      const w = s.substr(i, 2);
      if (!/^[㐀-鿿]{2}$/.test(w)) continue;
      for (const st of STATS) if (lev(w, st) === 1 && (w[1] === st[1] && w[1] !== '力' || w[0] === st[0])) hits.add(st);
      if (hits.size) break;
    }
    return hits.size === 1 ? [...hits][0] : null;
  }

  // ---------- 機率 ----------
  // 規則：d20 + 加值 ≥ 難度 就成功（遊戲紀錄裡 5+5=10 對難度 10 算「過了」）
  function chance(mod, dc) {
    const need = dc - mod;
    const p = Math.min(1, Math.max(0, (21 - need) / 20));
    return { p, need: Math.max(1, Math.min(21, need)) };
  }

  // ---------- 畫面解析 ----------
  // 選項框的標題列（不含問號的幾種）
  // 「輪到你了！選擇行動」在暗的畫面常讀成「輸到你了！過擇行動」
  // 選項框標題列的右邊固定有「跟隨多數：開／關」，標題本身沒有問號（例如「選一個去做」）時靠它認
  const HEADER_NOQ = /(選擇行動|擇行動|[輪輸]到你了|看完之後|按「繼續|繼續探索|買好了|選一個人|跟隨多數|隨多數[:：])/;

  function classify(h) {
    if (/選擇行動|擇行動|[輪輸翰揄]到你了|到你了[!！]|行動$|行動\s*跟/.test(h)) return 'combat';
    if (/選一個人|由誰|誰來|投.選/.test(h)) return 'vote';
    if (/看完之後|之後按|按「?繼|繼續」/.test(h) && !/繼續探索/.test(h)) return 'continue';
    if (/繼續探索|買好了/.test(h)) return 'shop';
    return 'choice';
  }

  // 投票列的特殊門檻：「★魅力 4+」「★智力 1 以下」（★ 常被讀成 * 或 ☆，或整個漏掉）
  const VOTE_REQ = /^[★☆*＊]?\s*(力量|敏捷|體質|感知|智力|魅力)\s*\d+\s*([+＋]|以上|以下)/;
  const isCheckLine = l => /d\s*2\s*0/i.test(l) || /^★\s*[㐀-鿿]{2}\s*\d+\s*(以下|以上)/.test(l) ||
    /^[㐀-鿿]{2}\s*(檢定\s*)?(難度|\d)/.test(l) && !!findStat(l.slice(0, 3));

  function median(a) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

  // 有問號的行要像選項框標題：短、不是劇情裡的對話或「你們在 Level ？？？「？？？」」這種斷線重連的回顧
  // （以前把回顧那行當標題，底下的劇情被當成選項點下去）
  const isHeaderQ = l => /[？?]/.test(l) && !/Level\s*[？?]|[？?]{2,}|^[「『“"]|[：:]\s*[「『“"]/.test(l) && l.replace(/\s+/g, '').length <= 22;
  function parseScreen(mainInput, headerInput) {
    const objs = lineObjs(mainInput);
    const ls = objs.map(o => o.t);
    // 標題列＝最後一個含問號、或含固定字樣的行（選項都在它下面）
    let hi = -1;
    for (let i = ls.length - 1; i >= 0; i--) {
      // 「跟隨多數：關」常讀成「跟陋多款」「跟朋多散」，問號也常變成「？?」：看到這種尾巴就算標題列
      if (isHeaderQ(ls[i]) || HEADER_NOQ.test(ls[i]) || /多數|跟.{0,2}多[數款散敷]\s*[:：]/.test(ls[i]) || objs[i].hdr) { hi = i; break; }
    }
    let forced = null;
    if (hi < 0) {
      // 備援：戰鬥選單第一列（攻擊）有「1d6」「耐久」，它的上一行就是標題
      const ai = ls.findIndex(l => /\dd\d|耐久/.test(l) && !/擲出/.test(l));
      if (ai > 0) { hi = ai - 1; forced = 'combat'; }
    }
    const story = hi >= 0 ? ls.slice(0, hi) : ls;
    const header = hi >= 0 ? ls[hi] : '';
    const optObjs = hi >= 0 ? objs.slice(hi + 1) : [];
    const optLines = optObjs.map(o => o.t);
    let kind = forced || (hi >= 0 ? classify(header) : 'unknown');
    // 標題讀歪了（「翰到你了!姻押行動」）但底下第一列是武器攻擊（1d6、耐久）：還是戰鬥選單
    if (kind === 'choice' && objs.slice(hi + 1, hi + 3).some(o => /\dd\d|耐久/.test(o.t) && !/擲出/.test(o.t))) kind = 'combat';

    // 字高：說明列的字比劇情、選項標題小一號
    // 參考字高＝選項各行高度的第 75 百分位（選項標題的大小）
    const oh = optObjs.map(o => o.h).filter(Boolean).sort((a, b) => a - b);
    const refH = oh.length >= 2 ? oh[Math.floor((oh.length - 1) * 0.75)] : 0;
    const isSmall = o => refH > 0 && o.h > 0 && o.h < refH * 0.86;

    const options = [];
    if (kind === 'vote') {
      // 每一位玩家＝名字一行＋下面一行說明：一般檢定是「擲 d20+N 對上難度 M」，
      // 特殊選項是「★魅力 4+」這種門檻（只列出符合的人，不用擲）。名字看不清楚就用編號
      const voteLine = l => /d\s*2\s*0/i.test(l) || VOTE_REQ.test(l);
      optLines.forEach((l, i) => {
        if (!voteLine(l)) return;
        const prev = i > 0 && !voteLine(optLines[i - 1]) ? optLines[i - 1] : '';
        const at = prev ? optObjs[i - 1] : optObjs[i];
        options.push({ title: prev || `玩家 ${options.length + 1}`, detail: l, x: at.x, y: at.y, xl: at.xl, xr: at.xr, yt: at.yt, yb: at.yb });
      });
      // 都認不出說明列：大字的每一行當一位玩家，緊接在下面的小字當說明
      if (!options.length) for (const o of optObjs) {
        const last = options[options.length - 1];
        if (isSmall(o) && last && !last.detail) { last.detail = o.t; continue; }
        if (/跟隨多數|按右鍵|取消/.test(o.t)) continue;
        options.push({ title: o.t, detail: '', x: o.x, y: o.y, xl: o.xl, xr: o.xr, yt: o.yt, yb: o.yb });
      }
    } else {
      // 小字列／「屬性 難度 13」「★智力 1 以下」這類說明列併到上一個選項；上一個已經有說明就另起一個
      for (const o of optObjs) {
        let l = o.t;
        const last = options[options.length - 1];
        const detail = isSmall(o) || isCheckLine(l) || /^(需要|消耗|通往)/.test(l);
        if (detail && last && !last.detail) { last.detail = l; continue; }
        if (detail && isCheckLine(l)) { options.push({ title: '（看不清楚的選項）', detail: l, x: o.x, y: o.y, xl: o.xl, xr: o.xr, yt: o.yt, yb: o.yb }); continue; }
        if (detail && last) { last.detail += ' ' + l; continue; }
        let star = false;
        if (/^★/.test(l)) { l = l.replace(/^★\s*/, ''); star = true; }
        options.push({ title: l, detail: '', star, x: o.x, y: o.y, xl: o.xl, xr: o.xr, yt: o.yt, yb: o.yb });
      }
    }

    const head = normalize(textOf(headerInput)).replace(/\s+/g, ' ');
    const ho = hi >= 0 ? objs[hi] : null;
    return { kind, header, options, story, levelText: head, headAt: ho && ho.y != null ? { x: ho.x, y: ho.y, xl: ho.xl, yt: ho.yt, yb: ho.yb } : null };
  }

  // ---------- 檢定 ----------
  function parseCheck(text, settings) {
    const stats = (settings && settings.stats) || {};
    const learned = (settings && settings.learned) || {};
    const statMod = st => (st in learned ? learned[st] : manualStat(stats, st));
    let m;
    // 1) 投票列：智力 2｜擲 d20+2 對上難度 13（加值直接寫在畫面上）
    if ((m = text.match(/d\s*2\s*0\s*([+-]\s*\d+)?[^\d]{0,8}?難度\s*(\d+)/i))) {
      const mod = m[1] ? Number(m[1].replace(/\s/g, '')) : 0;
      return { stat: findStat(text), mod, dc: Number(m[2]), source: '畫面', ...chance(mod, Number(m[2])) };
    }
    // 2) 需求：★智力 1 以下、★魅力 4+（投票列只列出符合門檻的人，所以一定成功）
    if ((m = text.match(/[★☆*＊]?\s*(力量|敏捷|體質|感知|智力|魅力)\s*(\d+)\s*([+＋]|以下|以上)/)) && (/[★☆*＊]/.test(text) || /[+＋]/.test(m[3]))) {
      return { stat: findStat(m[1]) || m[1], req: `${m[2]}${/[+＋]/.test(m[3]) ? ' 以上' : ' ' + m[3]}`, special: true, p: 1 };
    }
    // 3) 屬性（檢定）難度 N（，你的加成 +K）
    if ((m = text.match(/難度\s*(\d+)/))) {
      const dc = Number(m[1]);
      const stat = findStat(text.slice(0, m.index + 2)) || findStat(text);
      const bonus = (text.match(/加成\s*([+-]\s*\d+)/) || [])[1];
      const b = bonus ? Number(bonus.replace(/\s/g, '')) : 0;
      const base = stat ? statMod(stat) : null;
      // 不知道加值時先當 +0 算，面板會註明
      if (base == null) return { stat, mod: b, dc, bonus: b, assumed: true, source: '加值未知，先當 +0', ...chance(b, dc) };
      const mod = base + b;
      return { stat, mod, dc, bonus: b, source: stat in learned ? '自動學到' : '手動設定', ...chance(mod, dc) };
    }
    return null;
  }

  // 背包視窗左邊的屬性區：「力量 ■■□□□ 2」「智力 ■■■□□ 2 +1=3」
  // 輸入 [{text, squares}]（squares＝那一列的實心黃方塊數，等於最終數值）
  // 六項屬性的順序固定，所以找到區塊開頭後依序對應六列；名稱認錯也沒關係
  function parseSheet(input) {
    const rows = (Array.isArray(input) ? input : String(input || '').split('\n').map(t => ({ text: t })))
      .map(o => ({ t: cleanLine(o.text), sq: o.squares || 0 }))
      .filter(o => o.t.length);
    if (!rows.length) return null;
    // 名稱前面常黏著框線的雜字（「時|為量」「加。敏捷」），所以在每列前 6 個字裡找屬性名稱
    const statAt = r => { for (let k = 0; k + 2 <= Math.min(6, r.t.length); k++) { const s = findStat(r.t.slice(k, k + 2)); if (s) return s; } return null; };
    // 區塊開頭：先用認得出來的屬性名稱投票（第 i 列是「敏捷」→ 開頭在 i-1）
    let start = -1;
    {
      const votes = {};
      rows.forEach((r, i) => { const s = statAt(r); if (s) { const st = i - STATS.indexOf(s); if (st >= 0) votes[st] = (votes[st] || 0) + 1; } });
      let best = 0;
      for (const [st, n] of Object.entries(votes)) if (n > best || (n === best && Number(st) < start)) { best = n; start = Number(st); }
      if (best < 2) start = -1;
    }
    // 投票不夠：「屬性」標題的下一列；沒認到標題就找「先攻／攻擊／防禦」那幾列之後；再不行就找「力量」
    if (start < 0) for (let i = rows.length - 1; i >= 0; i--) if (/^屬性.{0,2}$/.test(rows[i].t)) { start = i + 1; break; }
    if (start < 0) {
      let a = -1;
      rows.forEach((r, i) => { if (/先攻|逃跑|防禦|攻擊/.test(r.t) && i < rows.length - 6) a = i; });
      if (a >= 0) {
        // 「屬性」標題是黃字，方塊塗掉時也一起被塗掉，只剩一點雜訊：跳過沒有數字的列
        start = a + 1;
        while (start < rows.length && !/\d/.test(rows[start].t) && findStat(rows[start].t.slice(0, 3)) !== '力量') start++;
      }
    }
    if (start < 0) start = rows.findIndex(r => findStat(r.t.slice(0, 3)) === '力量');
    if (start < 0 || start + 6 > rows.length) return null;
    const six = rows.slice(start, start + 6);
    // 確認真的是屬性區：至少兩列的名稱對得上順序
    const named = six.filter((r, i) => findStat(r.t.slice(0, 3)) === STATS[i] || statAt(r) === STATS[i]).length;
    if (named < 2) return null;
    const anySq = six.some(r => r.sq > 0); // 有數到方塊＝顏色判斷可用
    const out = {};
    six.forEach((r, i) => {
      const rest = r.t.slice(2);
      let m = rest.match(/=\s*(-?\d{1,2})(?!\d)/);
      if (!m) { const all = [...rest.matchAll(/(?<![\d+])(-?\d{1,2})(?!\d)/g)]; m = all.length ? all[all.length - 1] : null; }
      const num = m ? Number(m[1]) : null;
      let v;
      if (r.sq >= 1 && r.sq <= 5) v = r.sq;
      else if (r.sq >= 6) v = num != null && num >= 6 ? num : r.sq;
      else if (anySq) v = num != null && num < 0 ? num : 0;
      else v = num;
      if (v != null && v >= -5 && v <= 20) out[STATS[i]] = v;
    });
    return Object.keys(out).length >= 5 ? out : null;
  }

  // 手動填的屬性：空白＝未知；六項全是 0 多半是從沒填過，也當未知
  function manualStat(stats, st) {
    const v = stats[st];
    if (v === '' || v == null || isNaN(Number(v))) return null;
    if (STATS.every(k => !Number(stats[k]))) return null;
    return Number(v);
  }

  // 隊伍卡「浣全法克 Lv2★（你） 街頭格鬥」→ 浣全法克
  function detectName(partyInput) {
    // 用 OCR 原文（保留空白）：頭像常被認成一兩個雜字，靠空白才切得開
    const raw = Array.isArray(partyInput) ? partyInput.map(o => o.text) : String(partyInput || '').split('\n');
    for (const l of raw) {
      const i = l.search(/[（(][^）)]{0,2}你/);
      if (i < 0) continue;
      // 「Lv1」常被認成「Lv1」「1v1」「1,1」，名字本身也可能有數字（流浪者126）
      const before = l.slice(0, i).replace(/[★☆*\s,，.。:：;；、!！|]+$/, '').replace(/\s*[LlI1|][vVy,.，。]\s*\d{1,2}[A-Za-z★☆*|!]{0,2}\s*$/, '').replace(/[★☆*\s]+$/, '');
      const toks = before.split(/[\s、，,。：:;；!！|]+/).map(t => t.replace(/[^㐀-鿿A-Za-z0-9_]/g, ''))
        .map(t => { const c = t.replace(/[LlI1|][vVy]\d{1,2}[A-Za-z]{0,2}$/, ''); return c.length >= 2 ? c : t; }).filter(t => t.length >= 2);
      // 純數字的多半是「Lv」的誤讀殘渣，優先取有文字的那段
      // 「Lv1」的 L 不見了只剩「v1」：沒有中文、又只有兩三個字的是等級碎片，不是名字
      const named = toks.filter(t => /[^0-9]/.test(t) && !(/^[A-Za-z]{1,2}\d{1,2}$/.test(t)));
      if (named.length) return named[named.length - 1].slice(-12);
      if (toks.length) return toks[toks.length - 1].slice(-12);
    }
    return null;
  }

  // 名字比對：OCR 可能把名字認錯一個字
  function sameName(text, name) {
    if (!name) return false;
    const head = text.replace(/^\s+/, '').slice(0, name.length);
    if (head === name) return true;
    return name.length >= 3 && lev(head, name) <= 1;
  }

  // 從紀錄學自己的加值：
  // 「（智力 難度11）浣全法克 擲出 15+0=15」「（攻擊 防禦12）浣全法克 揮拳打向 獵犬：擲出 8+11=19」
  const LOG_RE = new RegExp('(' + STATS.join('|') + '|攻擊)\\s*(?:檢定\\s*)?(?:難度|防禦)\\s*\\d+\\s*）?\\s*(.{0,40}?)擲出\\s*\\d+\\s*([+-])\\s*(\\d+)\\s*=', 'g');
  function learnFromLog(text, name) {
    const out = {};
    if (!name) return out;
    for (const m of String(text).matchAll(LOG_RE)) {
      if (!sameName(m[2], name)) continue;
      out[m[1]] = (m[3] === '-' ? -1 : 1) * Number(m[4]);
    }
    return out;
  }

  // 開場劇情的角色介紹「流浪者126（自訂・機械維修）：力2 敏2 體2 感2 智3 魅2 | 體力 16」→ 六項屬性
  // OCR 常把數字前後的字認錯，所以只要「力 敏 體 感 智 魅」六個字依序出現、後面各接一個數字就算
  const INTRO_RE = /力\s*[:：]?\s*([+-]?\d{1,2})\s*敏\s*[:：]?\s*([+-]?\d{1,2})\s*體\s*[:：]?\s*([+-]?\d{1,2})\s*感\s*[:：]?\s*([+-]?\d{1,2})\s*智\s*[:：]?\s*([+-]?\d{1,2})\s*魅\s*[:：]?\s*([+-]?\d{1,2})/;
  function parseIntroStats(input, name) {
    if (!name) return null;
    const raw = Array.isArray(input) ? input.map(o => (o && o.text) || String(o)) : String(input || '').split('\n');
    for (const l of raw) {
      // 只修「屬性字＋看起來像數字的英文字母」：力O → 力0、智l → 智1
      const t = l.replace(/([力敏體感智魅]\s*[:：]?\s*[+-]?)[Oo]/g, '$10').replace(/([力敏體感智魅]\s*[:：]?\s*[+-]?)[lI]/g, '$11');
      const m = t.match(INTRO_RE);
      if (!m) continue;
      const head = t.slice(0, m.index);
      // 隊友的介紹也長這樣：名字要對得上（允許認錯一個字）
      if (!sameName(head.replace(/^[^㐀-鿿A-Za-z0-9_]+/, ''), name) && !head.includes(name)) continue;
      const out = {};
      STATS.forEach((k, i) => { out[k] = Number(m[i + 1]); });
      if (Object.values(out).every(v => v >= -3 && v <= 10)) return out;
    }
    return null;
  }

  function customRules(settings) {
    const out = [];
    const txt = (settings && settings.customRules) || '';
    for (const raw of txt.split('\n')) {
      const p = raw.split('|').map(s => s.trim());
      if (p.length < 2 || !p[0]) continue;
      out.push({ k: p[0].split(/[,，]/).map(s => s.trim()).filter(Boolean), score: Number(p[1]) || 0, note: p[2] || p[0], src: '自訂' });
    }
    return out;
  }

  function ruleHits(text, rules) {
    const hits = [];
    for (const r of rules) {
      if (r.k.some(k => fuzzyHas(text, k)) && (!r.need || r.need.some(n => text.includes(n)))) hits.push(r);
    }
    return hits;
  }

  function pct(p) { return Math.round(p * 100) + '%'; }

  // ---------- 主分析 ----------
  function analyze(mainText, headerText, settings) {
    settings = settings || {};
    const scr = parseScreen(mainText, headerText);
    // 「（只有你察覺到）那面玻璃牆特別大…　說出來」：感知高才看得到的提示列，夾在選項框裡，不是選項（點了只是說給隊友聽）
    const SENSE_ROW = /^[（(]?\s*只有你[察查]?[覺觉]?到|^[（(]\s*只有你/;
    const senseRows = scr.options.filter(o => SENSE_ROW.test(o.title));
    if (senseRows.length) { scr.options = scr.options.filter(o => !SENSE_ROW.test(o.title)); scr.story = scr.story.concat(senseRows.map(o => o.title + (o.detail ? ' ' + o.detail : ''))); }
    // 戰鬥裡按「技能」會跳出技能清單（最後一列「返回」）：標題列不一定寫「選擇行動」，也要當戰鬥處理
    if (scr.kind !== 'combat' && scr.options.some(o => BACK_RE.test(o.title.trim())) &&
        (settings.prevKind === 'combat' || scr.options.some(o => SKILL_MARK.test(o.title + ' ' + o.detail) || SKILL_NAMES.test(o.title)))) scr.kind = 'combat';
    const storyText = scr.story.join('\n');
    const allText = storyText + '\n' + scr.options.map(o => o.title + ' ' + o.detail).join('\n');
    const res = { kind: scr.kind, header: scr.header, options: [], story: scr.story, notes: [], level: null, combat: null, learned: {}, best: -1 };

    // 層級
    const lvText = scr.levelText || '';
    res.levelText = lvText;
    for (const lv of KB.levels) if (lv.k.some(k => lvText.includes(k))) { res.level = lv; break; }
    const ex = [...allText.matchAll(/出口進度\s*(\d+)\s*\/\s*(\d+)/g)].pop();
    if (ex) res.exit = { cur: Number(ex[1]), max: Number(ex[2]) };

    // 從紀錄學習自己的屬性加值
    Object.assign(res.learned, learnFromLog(allText, settings.charName));
    const st2 = Object.assign({}, settings, { learned: Object.assign({}, settings.learned || {}, res.learned) });

    // 劇情提醒
    for (const r of KB.storyRules) if (r.k.some(k => fuzzyHas(storyText, k))) res.notes.push(r.note);
    const dest = [...allText.matchAll(/通往\s*(Level\s*[\d.]+\s*[「『]?[^」』\s，。]*[」』]?)/gi)].map(m => m[1]);
    if (dest.length) res.notes.push('百科提示：通往 ' + [...new Set(dest)].join('、'));

    const rules = KB.optionRules.concat(customRules(settings));

    if (scr.kind === 'vote') {
      // 誰來做檢定：每一列是一個玩家
      scr.options.forEach((o, i) => {
        const chk = parseCheck(o.title + ' ' + o.detail, st2);
        if ((sameName(o.title, settings.charName) || /（你）/.test(o.title)) && chk && chk.stat && chk.mod != null) res.learned[chk.stat] = chk.mod;
        // 自己符合門檻時稍微優先投自己（其他人可能已經投了，同分時照順序投第一個）
        const me = sameName(o.title, settings.charName) || /（你）/.test(o.title);
        res.options.push({ title: o.title, detail: o.detail, check: chk, hits: [], score: (chk && chk.p != null ? chk.p : 0) + (me && chk && chk.special ? 0.01 : 0) });
      });
      res.summary = scr.options.length ? '投給成功率最高的人' : '投票畫面：讀不到玩家列';
    } else if (scr.kind === 'combat') {
      res.combat = analyzeCombat(scr, storyText, st2);
      const kinds = classifyCombat(scr.options, st2);
      scr.options.forEach((o, i) => res.options.push({ title: o.title, detail: o.detail, check: kinds[i].check || null, hits: [], score: 0, ctype: kinds[i].type, skill: kinds[i].skill || null }));
      const c = res.combat;
      const iAtk = kinds.findIndex(k => k.type === 'attack');
      const iRun = kinds.findIndex(k => k.type === 'flee');
      if (c.hit && iAtk >= 0) res.options[iAtk].check = c.hit;
      if (c.flee && iRun >= 0) res.options[iRun].check = c.flee;
      // 判斷順序：① 要不要逃（和成功率）→ ② 要不要放戰鬥技能 → ③ 攻擊
      const d = combatDecide(c, kinds, res.options, st2);
      c.steps = d.steps;
      res.summary = d.summary || c.advice;
      if (d.pick >= 0) res.best = d.pick;
      if (d.scroll) c.needScroll = true;
    } else if (scr.kind === 'continue') {
      res.summary = '只能按「繼續」';
    } else if (scr.kind === 'shop') {
      res.summary = '商店：長木棍 2 硬幣很划算；杏仁水回理智；遠程武器要有箭且吃感知';
      scr.options.forEach(o => res.options.push({ title: o.title, detail: o.detail, check: null, hits: [], score: 0 }));
    } else {
      // 本機攻略資料庫：認出目前事件，取得每個選項的檢定與成功／失敗結果
      const G = root.HulinGuide;
      const gm = G && G.ready ? G.match({ options: scr.options, story: scr.story, levelText: scr.levelText }) : null;
      if (gm) res.guide = gm;
      const dOpts = { avoidDecimal: settings.avoidDecimal, badLevels: settings.badLevels };
      const modOf = st => { const v = st in st2.learned ? st2.learned[st] : manualStat(st2.stats || {}, st); return v == null ? 0 : Number(v); };
      scr.options.forEach((o, i) => {
        const text = o.title + ' ' + o.detail;
        let chk = parseCheck(text, st2);
        const hits = ruleHits(o.title, rules);
        if (o.star) hits.push({ score: 0.3, note: '★ 特殊選項，通常較有利', src: '特殊' });
        let score = hits.reduce((s, h) => s + h.score, 0);
        const go = gm && gm.options[i];
        let guide = null;
        if (go && go.guide) {
          const g = go.guide;
          const gc = G.guideCheck(g.check, modOf);
          // 畫面上看得到的檢定比較準（含裝備加成）；看不到時用攻略記載的屬性與難度
          if (!chk && gc.dc != null) chk = { stat: gc.stat, mod: gc.mod, dc: gc.dc, source: '攻略記載' + (gc.each ? '，每個人都要過' : '') + (gc.duo ? '，雙人' : ''), ...chance(gc.mod, gc.dc), p: gc.p };
          const p = chk && chk.p != null ? chk.p : gc.p != null ? gc.p : 0.5;
          const vs = G.value(g.success), vf = G.value(g.failure);
          const ev = p * vs + (1 - p) * (g.failure ? vf : 0);
          guide = Object.assign({}, g, { ev, p });
          score += 3.2 * Math.tanh(ev / 4);            // 壓縮但保留大小順序（兩個都很好時仍分得出高下）
          if (/前往/.test(g.success)) score += 0.2;            // 換樓層：本身不加不減，稍微偏好（通常也推進）
          // 會被送去哪一層：小數點層、危險層、避開名單上的層 → 扣分
          const ds = G.destScore && G.destScore(g.success, dOpts), df = G.destScore && G.destScore(g.failure, dOpts);
          if (ds || df) {
            const dv = (ds ? p * ds.v : 0) + (df ? (1 - p) * df.v : 0);
            score += dv;
            const bads = [].concat(ds ? ds.list : [], df ? df.list : []).filter(x => x.why.length);
            if (bads.length) hits.push({ score: dv, note: '🚪 ' + [...new Set(bads.map(x => `${G.lvShort(x.label)}（${x.why.join('、')}）`))].join('、'), src: '樓層', dest: true, strong: bads.some(x => x.why.some(w => /避開清單|小數點層|極高|极高/.test(w))) });
          }
        } else if (go && go.path) {
          guide = { path: go.path };
          const dp = G.destScore && G.destScore(go.path.text, dOpts);
          if (dp) {
            score += dp.v;
            const bads = dp.list.filter(x => x.why.length);
            if (bads.length) hits.push({ score: dp.v, note: '🚪 ' + [...new Set(bads.map(x => `${G.lvShort(x.label)}（${x.why.join('、')}）`))].join('、'), src: '樓層', dest: true, strong: bads.some(x => x.why.some(w => /避開清單|小數點層|極高|极高/.test(w))) });
          }
          const k = go.path.kind;
          if (/戰鬥/.test(k)) score -= 0.8;
          if (/出口|換樓層/.test(k)) score += 0.3;
          if (/休息/.test(k)) score += 0.2;
          if (go.path.ev != null && !/同樣的路線/.test(go.path.text)) {
            const b = G.bestOption(go.path.ev, modOf);
            if (b) { guide.next = b; score += Math.max(-3, Math.min(3, b.ev)) * 0.4; }
          }
          if (chk && chk.p != null) score += (chk.p - 0.5) * 3;
        } else {
          if (chk && chk.p != null) score += (chk.p - 0.5) * 3;
          // 沒有攻略資料：選項文字本身寫了「通往 Level X」
          const dr = G && G.ready && G.destScore ? G.destScore(text, dOpts) : null;
          if (dr) {
            score += dr.v;
            const bads = dr.list.filter(x => x.why.length);
            if (bads.length) hits.push({ score: dr.v, note: '🚪 ' + [...new Set(bads.map(x => `${G.lvShort(x.label)}（${x.why.join('、')}）`))].join('、'), src: '樓層', dest: true, strong: bads.some(x => x.why.some(w => /避開清單|小數點層|極高|极高/.test(w))) });
          }
        }
        if (chk && chk.special) score += 0.5;
        res.options.push({ title: o.title, detail: o.detail, check: chk, hits, score, guide });
      });
    }

    // 不是選項畫面也顯示攻略的樓層資訊
    const GG = root.HulinGuide;
    if (!res.guide && GG && GG.ready) res.guide = { level: GG.levelInfo(GG.levelId(scr.levelText)), event: null, options: [], hints: [] };

    // 個人化：避開清單、目標房間、習慣學習（lib/prefs.js）
    if (root.HulinPrefs) { try { root.HulinPrefs.adjust(res, settings); } catch (e) { if (root.console) root.console.warn('[後室小幫手] prefs', e); } }

    // 每個選項在畫面上的位置（自動點選用）；rows＝選項框裡的每一列（含「繼續」）
    res.options.forEach((o, i) => { const so = scr.options[i]; if (so && so.y != null) { o.x = so.x; o.y = so.y; o.xl = so.xl; o.xr = so.xr; o.yt = so.yt; o.yb = so.yb; } });
    res.rows = scr.options;
    res.headAt = scr.headAt;
    res.tie = false;
    // 灰掉的選項（「——已經做過了」「——錢不夠」…）點了沒反應：永遠不選（以前會一直點它卡住）
    const GREY = /已經?做過|錢不夠|硬幣不夠|[—―－-]{2}\s*(?:不夠|需要|沒有|缺少?|條件|無法|不能)/;
    res.options.forEach(o => { if (GREY.test(o.title + ' ' + (o.detail || ''))) { o.done = true; o.score = -99; } });
    if (res.best >= 0 && res.options[res.best] && res.options[res.best].done) res.best = -1;
    if (res.best < 0 && res.options.length > 1 && scr.kind !== 'continue' && scr.kind !== 'shop') {
      let bi = 0;
      res.options.forEach((o, i) => { if (o.score > res.options[bi].score) bi = i; });
      const top = res.options[bi].score;
      const tie = res.options.filter(o => Math.abs(o.score - top) < 0.05).length > 1;
      if (!tie || scr.kind === 'vote') res.best = bi;
      res.top = bi; res.tie = tie;
      if (!res.summary) res.summary = tie ? '沒有明確情報，各選項差不多，憑直覺選' : `建議：${res.options[bi].title}`;
    }
    return res;
  }

  // 戰鬥選單的列：標題常被認錯，所以也看內容線索
  function combatRow(opts, which) {
    const t = o => o.title + ' ' + o.detail;
    if (which === 'attack') {
      let i = opts.findIndex(o => /^攻擊/.test(o.title));
      if (i < 0) i = opts.findIndex(o => /\dd\d|傷[害書]|耐久/.test(t(o)) && !/防禦|閃躲|減半/.test(t(o)));
      return i;
    }
    let i = opts.findIndex(o => /^逃跑/.test(o.title));
    if (i < 0) i = opts.findIndex(o => /加成|脫離|離戰鬥|逃/.test(t(o)));
    return i;
  }

  // 戰鬥選單每一列是什麼：attack 攻擊／flee 逃跑／defend 防禦／item 道具／skill 戰鬥技能／noise 戰鬥紀錄（OCR 混進來的）
  const CB_NOISE = /擲出|造成\s*\d|命中[！!]|大成功|大失敗|未命中|沒打中|\d+\s*[+＋]\s*\d+\s*[=＝]|[→➜]|剩\s*\d+\s*\/\s*\d+/;
  const NUM_ZH = { 一: 1, 兩: 2, 二: 2, 三: 3 };
  const SKILL_MARK = /每[戰场場]\s*[一兩二三\d]\s*次|一場一次|技能|剩\s*\d\s*次|特質/;
  const SKILL_NAMES = /撤退路線|爆氣|分你一半|天暮祝[禱祷]|以靜制動|壓制打擊|電擊陷阱/;
  const BACK_RE = /^[←<]?\s*(返回|取消|上一[步頁]|回上一?[頁層步])\s*([（(].{0,8})?$/;
  const SKILL_MENU = /^(戰鬥|使用|特殊)?技能(選單|列表)?\s*[›>▶]?$/;
  function classifyCombat(opts, settings) {
    // 技能清單（有「返回」列）：其他列全都是技能；不要把技能說明裡的「傷害」誤認成攻擊
    const sub = opts.some(o => BACK_RE.test(o.title.trim()));
    const iAtk = sub ? -1 : combatRow(opts, 'attack'), iRun = sub ? -1 : combatRow(opts, 'flee');
    return opts.map((o, i) => {
      const t = o.title + ' ' + (o.detail || '');
      if (CB_NOISE.test(o.title)) return { type: 'noise' };
      if (BACK_RE.test(o.title.trim())) return { type: 'back' };
      // 主選單上的「技能」鍵（點了才會列出技能）
      // 「技能　撤退路線、緊急處置」這種（後面列出有哪些技能，OCR 常把整列黏成一行）也是：點了才進技能清單，不是直接放技能
      if (!sub && (SKILL_MENU.test(o.title.trim()) && !SKILL_NAMES.test(o.title) || /^(戰鬥|特殊)?技能(?!清單)/.test(o.title.trim())))
        return { type: 'skillmenu', escape: /逃|撤退|脫離|離開戰鬥/.test(t) };
      if (i === iAtk) return { type: 'attack' };
      if (i === iRun) return { type: 'flee' };
      if (/^防[禦禁御]|^防守|^閃[躲避]|^格擋/.test(o.title)) return { type: 'defend' };
      if (/^(使用)?道具|^物品|^用道具|^背包/.test(o.title)) return { type: 'item' };
      if (/^(繼續|看完)/.test(o.title)) return { type: 'other' };
      // 看起來像戰鬥技能才算（角色特質給的，通常寫「每戰一次／兩次」「剩 N 次」）；其他不認得的列不碰
      if (!sub && !(SKILL_MARK.test(t) || SKILL_NAMES.test(o.title))) return { type: 'other' };
      const kind = /逃|撤退|脫離|離開戰鬥|跑/.test(t) ? 'escape'
        : /體力\s*[+＋]|HP\s*[+＋]|治療|回復|恢復|理智\s*[+＋]|祝禱|祝祷/.test(t) ? 'heal'
        : /防禦\s*[+＋]|擋[掉下]|護盾|減傷|格擋|必先開槍/.test(t) ? 'defend'
        : 'attack';
      const lm = t.match(/每[戰场場]\s*([一兩二三\d])\s*次/) || (/一場一次/.test(t) ? [0, '一'] : null);
      const limit = lm ? (NUM_ZH[lm[1]] || Number(lm[1]) || 1) : 1;
      const left = (t.match(/剩\s*(\d)\s*次/) || [])[1];
      const out = /(剩|還有)\s*0\s*次|已經?用[過完]|用完|冷卻|無法使用/.test(t) || left === '0';
      const sk = { kind, limit, left: left != null ? Number(left) : null, out, key: o.title.replace(/[^㐀-鿿A-Za-z]/g, '').slice(0, 8) };
      const chk = parseCheck(t, settings);
      return { type: 'skill', skill: sk, check: chk && chk.p != null ? chk : null };
    });
  }

  function combatDecide(c, kinds, options, settings) {
    const vit = settings.vitals || null;
    const hpF = vit && vit.hp != null ? vit.hp : null;
    // 玩法模式（settings.playstyle）：flee＝逃跑避戰（一開打就先用逃脫技能、再逃跑）、fight＝戰鬥（不輕易逃，體力很低才逃）、balance＝均衡
    const style = settings.playstyle || 'balance';
    // 體力低於多少就逃：預設 35%；習慣學習發現你常因「不逃」出事時會往上調（settings.fleeAt）；戰鬥模式只在 15% 以下才逃
    const fleeAt = style === 'fight' ? 0.15 : settings.fleeAt != null ? settings.fleeAt : 0.35;
    const used = settings.usedSkills || {};
    const hitP = c.hit ? c.hit.p : null;
    const steps = [];
    const idx = t => kinds.findIndex(k => k.type === t);
    const skills = kinds.map((k, i) => ({ k, i })).filter(x => x.k.type === 'skill');
    const ready = skills.filter(x => !x.k.skill.out && (used[x.k.skill.key] || 0) < (x.k.skill.left != null ? Math.min(x.k.skill.left + (used[x.k.skill.key] || 0), x.k.skill.limit) : x.k.skill.limit));
    const name = i => options[i].title.replace(/[（(].*$/, '').trim().slice(0, 10);
    // 弱點／抗性：攻擊技能打弱點的排前面、打抗性的排後面
    const ELEM = { 火焰: /火|燃|焰|燒/, 電擊: /電|雷/, 冰凍: /冰|凍|寒/, 腐蝕: /腐蝕|酸/, 鈍擊: /鈍|砸|敲|錘|棍/, 斬擊: /斬|砍|劈|刀|劍/, 穿刺: /刺|射|穿|槍|箭/ };
    const elemOf = i => Object.keys(ELEM).filter(k => ELEM[k].test(options[i].title + ' ' + (options[i].detail || '')));
    const wScore = i => { const es = elemOf(i); return es.some(e => (c.weak || []).includes(e)) ? 1 : es.some(e => (c.resist || []).includes(e)) ? -1 : 0; };
    ready.sort((a, b) => (a.k.skill.kind === 'attack' && b.k.skill.kind === 'attack' ? wScore(b.i) - wScore(a.i) : 0));
    const wNote = i => wScore(i) > 0 ? '，打弱點' : wScore(i) < 0 ? '，對方抗這個' : '';

    // 技能清單（點了「技能」之後）：挑一個能用的放；都不能用就按「返回」（之後這場不再開技能清單）
    const iBack = idx('back');
    if (iBack >= 0) {
      const pickOf = k => ready.find(x => x.k.skill.kind === k);
      let pk = null, why2 = '';
      // 逃跑避戰、或體力已經低到該逃：逃脫技能優先（逃掉就不用再挨打），其次才是回血
      if (((hpF != null && hpF <= fleeAt) || style === 'flee') && pickOf('escape')) { pk = pickOf('escape'); why2 = style === 'flee' ? '逃跑避戰模式，用逃脫技能' : `HP 只剩約 ${pct(hpF)}，用逃脫技能`; }
      else if (hpF != null && hpF <= 0.6 && pickOf('heal')) { pk = pickOf('heal'); why2 = `回復技能，HP 約 ${pct(hpF)}`; }
      else if (pickOf('attack')) { pk = pickOf('attack'); why2 = '攻擊技能' + wNote(pk.i); }
      else if (pickOf('defend')) { pk = pickOf('defend'); why2 = '防禦技能'; }
      if (pk) { steps.push(`② 技能清單：用「${name(pk.i)}」（${why2}）`); return { pick: pk.i, steps, summary: `放技能「${name(pk.i)}」` }; }
      steps.push('② 技能清單：沒有現在值得用的技能 → 返回，這場改用攻擊');
      return { pick: iBack, steps, summary: '返回（技能先不用）' };
    }

    // ① 要不要逃
    const why = [];
    if (style === 'flee') why.push('逃跑避戰模式');
    if (hpF != null && hpF <= fleeAt) why.push(`HP 只剩約 ${pct(hpF)}`);
    if (style !== 'fight' && hitP != null && hitP < 0.35) why.push(`命中只有 ${pct(hitP)}`);
    if (c.fleeHint) why.push(c.fleeHint);
    const iRun = idx('flee');
    const fleeP = c.flee ? c.flee.p : null;
    const esc = ready.filter(x => x.k.skill.kind === 'escape').map(x => {
      // 逃脫技能（例如「撤退路線：敏捷 +5」）：有寫檢定就照算，沒寫就用一般逃跑 +5（約 +25%）估
      const p = x.k.check ? x.k.check.p : fleeP != null ? Math.min(0.95, fleeP + (/[+＋]\s*5/.test(options[x.i].title + options[x.i].detail) ? 0.25 : 0.15)) : null;
      return { i: x.i, p, skill: true };
    });
    const runs = esc.concat(iRun >= 0 ? [{ i: iRun, p: fleeP, skill: false }] : []).sort((a, b) => (b.p == null ? 0.5 : b.p) - (a.p == null ? 0.5 : a.p));
    // 命中不高、逃跑很穩：也逃（舊規則）
    const easyRun = style !== 'fight' && hitP != null && hitP < 0.55 && runs.length && runs[0].p != null && runs[0].p >= 0.65;
    // 逃跑避戰：逃脫技能（例如「撤退路線」）優先，再來才是一般逃跑；成功率低也照逃
    if (style === 'flee' && runs.length) runs.sort((a, b) => (b.skill - a.skill) || ((b.p == null ? 0.5 : b.p) - (a.p == null ? 0.5 : a.p)));
    // 要逃：逃脫技能還沒用過、技能清單裡有（「技能　撤退路線、…」）→ 先打開技能清單用它
    const iMenu = idx('skillmenu');
    const escUsed = Object.keys(used).some(k => /逃|撤退|脫離|離開/.test(k));
    if (why.length && !esc.length && iMenu >= 0 && kinds[iMenu].escape && !escUsed && !settings.skillMenuShut) {
      steps.push(`① 逃跑：要逃（${why.join('、')}）→ 先打開技能清單，用逃脫技能`);
      return { pick: iMenu, steps, summary: '打開技能清單用逃脫技能' };
    }
    // 逃脫技能用過了（失敗）或沒有、畫面上又沒有「逃跑」那一列（選項太多，被擠到選項框下面）：往下捲到底再讀一次
    if (why.length && !runs.length && iRun < 0 && !settings.fleeScrolled) {
      steps.push(`① 逃跑：要逃（${why.join('、')}），但「逃跑」不在畫面上 → 選項框往下捲找`);
      return { pick: -1, scroll: true, steps, summary: '「逃跑」在選項框下面：往下捲' };
    }
    if ((why.length || easyRun) && runs.length) {
      const r = runs[0];
      if (style === 'flee' || r.p == null || r.p >= 0.45) {
        steps.push(`① 逃跑：要逃（${why.join('、') || `命中 ${pct(hitP)}，逃跑比較穩`}）→ ${r.skill ? `用技能「${name(r.i)}」` : '逃跑'}${r.p != null ? `，成功率約 ${pct(r.p)}` : ''}`);
        return { pick: r.i, steps, summary: `逃：${r.skill ? '技能「' + name(r.i) + '」' : '逃跑'}${r.p != null ? '（約 ' + pct(r.p) + '）' : ''}` };
      }
      steps.push(`① 逃跑：情況不好（${why.join('、')}），但逃跑成功率只有 ${pct(r.p)}，先不逃`);
    } else {
      steps.push(`① 逃跑：不用逃${hpF != null ? `（HP 約 ${pct(hpF)}` : '（'}${hitP != null ? `、命中 ${pct(hitP)}` : ''}）${fleeP != null ? `；逃跑成功率 ${pct(fleeP)}` : ''}`);
    }

    // ② 要不要放戰鬥技能
    if (skills.length || (idx('skillmenu') >= 0 && !settings.skillMenuShut)) {
      const heal = ready.find(x => x.k.skill.kind === 'heal');
      const atk = ready.find(x => x.k.skill.kind === 'attack');
      const def = ready.find(x => x.k.skill.kind === 'defend');
      let pick = null, reason = '';
      if (heal && hpF != null && hpF <= 0.6) { pick = heal; reason = `回復技能，HP 約 ${pct(hpF)}`; }
      else if (atk) { pick = atk; reason = '攻擊技能，這場還沒用完' + wNote(atk.i); }
      else if (def && ((hitP != null && hitP < 0.45) || (hpF != null && hpF <= 0.5))) { pick = def; reason = '防禦技能，現在打不太到／血不多'; }
      if (!pick && !settings.skillMenuShut && idx('skillmenu') >= 0 && !skills.length) {
        pick = { i: idx('skillmenu') }; reason = '打開技能清單看看能用什麼';
      }
      if (pick) {
        steps.push(`② 技能：用「${name(pick.i)}」（${reason}）`);
        return { pick: pick.i, steps, summary: kinds[pick.i].type === 'skillmenu' ? '打開技能清單' : `放技能「${name(pick.i)}」` };
      }
      steps.push(ready.length ? `② 技能：先留著（${ready.map(x => name(x.i)).join('、')}）` : '② 技能：這場用完了');
    } else steps.push(idx('skillmenu') >= 0 ? '② 技能：這場技能清單已看過，不再打開' : '② 技能：沒有戰鬥技能');

    // ③ 攻擊
    const iAtk = idx('attack');
    if (iAtk >= 0) {
      if (style !== 'fight' && hitP != null && hitP < 0.35 && idx('defend') >= 0) { steps.push(`③ 命中只有 ${pct(hitP)}：先防禦`); return { pick: idx('defend'), steps, summary: '先防禦' }; }
      steps.push(`③ 攻擊${hitP != null ? `（命中 ${pct(hitP)}）` : ''}`);
      return { pick: iAtk, steps, summary: `攻擊${hitP != null ? '（命中 ' + pct(hitP) + '）' : ''}` };
    }
    return { pick: -1, steps };
  }

  function analyzeCombat(scr, storyText, settings) {
    const c = { enemy: null, tips: [], hit: null, flee: null, advice: '', advicePick: null, warn: [] };
    // 敵人：最後一次出現的【戰鬥】名稱，或知識庫裡的實體
    const em = [...storyText.matchAll(/戰鬥[】\]」]?\s*([㐀-鿿]{2,6})/g)].pop();
    let entity = null, lastPos = -1;
    for (const e of KB.entities) for (const k of e.k) {
      const p = storyText.lastIndexOf(k);
      if (p > lastPos) { lastPos = p; entity = e; }
    }
    c.enemy = entity ? entity.name : (em ? em[1] : null);
    if (entity) c.tips = entity.tips.slice();
    const G = root.HulinGuide;
    if (G && G.ready) {
      // 攻略資料庫的敵人弱點／戰術（名字用模糊比對）
      const names = [c.enemy, ...[...storyText.matchAll(/([㐀-鿿]{2,8})(?=[^㐀-鿿]{0,3}(HP|耐久|血))/g)].map(m => m[1])].filter(Boolean);
      for (const n of names) {
        const en = G.enemy(n);
        if (en) { if (!c.enemy) c.enemy = en.name; for (const t of en.notes.slice(0, 3)) c.tips.push('📖 ' + en.name + '：' + t); break; }
      }
    }
    // 查詢頁資料（data/ref.json）：怪物前綴詞條、弱點／抗性
    const R = root.HulinRef;
    if (R) {
      const tail = storyText.slice(-900);
      let best = null, bp = -1;
      for (const e of R.enemies || []) { const p = tail.lastIndexOf(e.t); if (p >= 0 && (p > bp || (p === bp && e.t.length > best.t.length))) { bp = p; best = e; } }
      if (best) {
        if (!entity) c.enemy = best.t;
        const wr = best.wr || '';
        const w = (wr.match(/弱點：([^；]+)/) || [])[1], r = (wr.match(/抗性：([^；]+)/) || [])[1];
        c.weak = w ? w.split(/[、，,\s]+/).filter(x => x && !/無/.test(x)) : [];
        c.resist = r ? r.split(/[、，,\s]+/).filter(x => x && !/無/.test(x)) : [];
        if (best.wr && !c.tips.some(t => t.includes(best.wr))) c.tips.push(`⚔ ${best.t}：${best.wr}`);
        if (best.drop) { c.drop = best.drop; c.tips.push(`🎁 掉落：${best.drop}`); }
      }
      for (const a of R.affixes || []) {
        const p = tail.lastIndexOf(a.t);
        if (p >= 0 && /[㐀-鿿]/.test(tail[p + a.t.length] || '')) { c.tips.push(`🏷 「${a.t}」：${a.tip || a.eff}`); (c.affix = c.affix || []).push(a.t); }
      }
    }

    const atkRow = scr.options[combatRow(scr.options, 'attack')];
    const runRow = scr.options[combatRow(scr.options, 'flee')];
    // 敵人防禦與自己的攻擊加值，從戰鬥紀錄抓：「（攻擊 防禦10）… 擲出 19+0=19」
    const defs = [...storyText.matchAll(/攻擊\s*防禦\s*(\d+)/g)];
    const rolls = [...storyText.matchAll(/攻擊\s*防禦\s*(\d+)[^擲]{0,80}擲出\s*\d+\s*\+\s*(-?\d+)\s*=/g)];
    const def = defs.length ? Number(defs.pop()[1]) : null;
    let atkMod = rolls.length ? Number(rolls.pop()[2]) : null;
    if (atkMod == null && settings.learned && '攻擊' in settings.learned) atkMod = settings.learned['攻擊'];
    if (atkMod == null && atkRow) {
      const st = findStat((atkRow.title + atkRow.detail).match(/（([^）]*)）/)?.[1] || '') || '力量';
      const v = settings.learned && st in settings.learned ? settings.learned[st] : manualStat(settings.stats || {}, st);
      if (v != null) atkMod = Number(v);
    }
    if (def != null && atkMod != null) c.hit = { stat: '命中', mod: atkMod, dc: def, source: '紀錄', ...chance(atkMod, def) };
    if (runRow) {
      const chk = parseCheck(runRow.title + ' ' + runRow.detail, settings);
      if (chk && chk.p != null) c.flee = chk;
    }
    const dur = atkRow && (atkRow.title + atkRow.detail).match(/耐久\s*(\d+)\s*\/\s*(\d+)/);
    if (dur && Number(dur[1]) <= 2) c.warn.push(`武器耐久只剩 ${dur[1]}/${dur[2]}，快壞了`);

    const hp = c.hit ? c.hit.p : null, fp = c.flee ? c.flee.p : null;
    if (hp != null && fp != null) {
      if (hp >= 0.55) { c.advice = `攻擊（命中 ${pct(hp)}）`; c.advicePick = 'attack'; }
      else if (fp >= 0.65) { c.advice = `命中只有 ${pct(hp)}，逃跑成功率 ${pct(fp)} 比較穩`; c.advicePick = 'flee'; }
      else { c.advice = `命中 ${pct(hp)}、逃跑 ${pct(fp)}，都不高；先防禦或用道具`; }
    } else if (fp != null) {
      c.advice = `逃跑成功率 ${pct(fp)}` + (fp >= 0.7 ? '，打不贏就逃' : '');
      if (fp >= 0.7 && entity && /嗡嗡體/.test(entity.name)) c.advicePick = 'flee';
    } else {
      c.advice = '還沒有足夠的戰鬥紀錄可以算命中率（打一下之後再分析）';
    }
    if (entity && /嗡嗡體/.test(entity.name)) c.fleeHint = '嗡嗡體打不太動、只會掉理智';
    return c;
  }

  const api = { classifyCombat, combatDecide, analyze, parseScreen, parseCheck, chance, normalize, lines, fuzzyHas, findStat, detectName, learnFromLog, parseSheet, parseIntroStats, STATS };
  root.HulinAdvisor = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
