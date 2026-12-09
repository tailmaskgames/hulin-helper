// 玩家 wiki 的樓層資料（data/wiki.json，由 tools/build_wiki.py 從 Hulin Backrooms RPG Wiki 轉出來，CC-BY-SA）：
// 每一層的提醒、樓層筆記、出口表。用來補攻略資料庫後面樓層比較少的部分：
//   ・面板顯示這一層的筆記和出口
//   ・選項文字對得上 wiki 引用的選項／出口觸發條件時，在選項後面標「[wiki] …」
//   ・出口表加進路線速查的樓層圖
// 純函式，擴充功能和 Node 測試共用。
(function (root) {
  'use strict';
  const need = (name, file) => root[name] || (typeof require !== 'undefined' ? require(file) : null);
  const G = () => need('HulinGuide', './guide.js');
  let DB = null;

  const nk = s => { const g = G(); return g ? g.key(s) : String(s || '').replace(/[^㐀-鿿A-Za-z0-9]/g, ''); };
  function lev(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[b.length];
  }
  // 選項文字 a 跟 wiki 引用的句子 b 像不像（都先去掉標點）：一樣、互相包含、或只差一兩個字
  function like(a, b) {
    if (a.length < 2 || b.length < 2) return 0;
    if (a === b) return 1;
    if (b.length >= 3 && a.includes(b)) return 0.9;
    if (a.length >= 4 && b.includes(a)) return 0.85;
    if (a.length > 30 || b.length > 30) return 0;
    return 1 - lev(a, b) / Math.max(a.length, b.length);
  }

  function load(db) { DB = db && db.levels ? db : null; return DB ? Object.keys(DB.levels).length : 0; }
  // 怪物前綴的精確效果（Discord「實體前綴紀錄」）併進前綴清單（[{ t, eff, tip }]）：戰鬥時顯示實測的數值
  function mergeAffixes(list) {
    if (!DB || !Array.isArray(DB.affixes) || !Array.isArray(list)) return 0;
    const by = new Map(list.map(x => [x.t, x]));
    let n = 0;
    for (const w of DB.affixes) { const x = by.get(w.t); if (x) { x.eff = w.eff; x.tip = w.eff; } else { list.push({ t: w.t, eff: w.eff, tip: w.eff }); n++; } }
    return n;
  }
  // 把 wiki 的怪物資料併進查詢頁的怪物清單（[{ t, wr }]）：原本沒有的加進去；有的補上出沒樓層、掉落物，抗性弱點原本沒寫才補
  function mergeEnemies(list) {
    if (!DB || !Array.isArray(DB.enemies) || !Array.isArray(list)) return 0;
    const by = new Map(list.map(e => [e.t, e]));
    let n = 0;
    for (const w of DB.enemies) {
      const e = by.get(w.t);
      if (e) { if (w.lv && !e.lv) e.lv = w.lv; if (w.drop && !e.drop) e.drop = w.drop; if (w.wr && (!e.wr || /未知/.test(e.wr))) e.wr = w.wr; }
      else { list.push(Object.assign({ wiki: 1 }, w)); n++; }
    }
    return n;
  }
  // 「Level 79 · 郊外的弦音」「Level 0「大廳」」「79」→ 那一層的資料
  function level(label) {
    if (!DB) return null;
    const m = String(label || '').match(/(?:Level\s*)?([0-9]+(?:\s*[.。]\s*[0-9]+)?|[!！]|Fun)/i);
    if (!m) return null;
    const k = m[1].replace(/\s/g, '').replace('。', '.').replace('！', '!').toLowerCase();
    const e = DB.levels[k];
    return e ? Object.assign({ key: k }, e) : null;
  }
  const lvShort = (to, name) => String(to).replace(/^level\s*/i, 'L') + (name ? ' ' + name : '');
  const WARN = /不要|別|千萬|禁止|陷阱|致死|死亡|危險|扣|小心|會被|強制/;
  const GOOD = /回復|恢復|回理智|回體力|獲得|可以找到|可獲得|拿到|安全|獎勵/;

  // 這個選項 wiki 有沒有提到：回傳 [{ kind:'exit'|'note', text, to, toName, score }]（最像的在前）
  function optionHints(label, title) {
    const e = level(label);
    const a = nk(title);
    if (!DB || a.length < 2) return [];
    const out = [];
    for (const x of (e && e.exits) || []) for (const w of x.ways) {
      // 出口的觸發條件：有引號的看引號裡的字；沒有的（「向下的防火門」「紅門、暗門」）整句或用頓號切開來比
      const plain = w.t.replace(/[（(].*$/, '');
      const cands = (w.q || []).concat([plain], plain.split(/[、，,／\/]|->|→|事件選擇|選擇/));
      let s = 0;
      for (const c of cands) { const b = nk(c); if (b.length >= 3 || (b.length === 2 && b === a)) s = Math.max(s, like(a, b)); }
      if (s >= 0.75) out.push({ kind: 'exit', s, to: x.to, toName: x.name, text: `→${lvShort(x.to, x.name)}`, brief: `→${lvShort(x.to, x.name)}`, way: w.t, score: 0 });
    }
    for (const n of (e && e.notes) || []) {
      if (n.h || !n.q || !n.q.length) continue;
      let s = 0, hit = '';
      for (const c of n.q) {
        const b = nk(c);
        // 兩個字的引用（「營地」「雪堆」）是關鍵字：選項裡有這兩個字就算
        const v = b.length === 2 ? (a.includes(b) ? 0.78 : 0) : like(a, b);
        if (v > s) { s = v; hit = c; }
      }
      if (s >= 0.75) out.push({ kind: 'note', s, text: n.t, brief: briefOf(n.t, hit), score: WARN.test(n.t) ? -1 : GOOD.test(n.t) ? 0.5 : 0 });
    }
    // 隨機事件（Discord「手繪地圖」）：事件／門的名字出現在選項裡 → 通往哪一層、危險幾顆星、建議
    const lvKey = e ? e.key : ((String(label || '').match(/([0-9]+(?:\.[0-9]+)?)/) || [])[1] || '');
    for (const ev of DB.events || []) {
      let s = 0;
      for (const nm of ev.names) s = Math.max(s, like(a, nk(nm)));
      const here = /全樓層/.test(ev.area) || ev.area.split(/[、，,]/).map(x => x.replace(/[^0-9.]/g, '')).includes(lvKey);
      if (s < (here ? 0.75 : 0.95)) continue;      // 不是記錄到的樓層：名字要幾乎一樣才算
      const st = String(ev.star || '?'), hi = Math.max(...st.split('/').map(x => (x === '?' ? 3 : Number(x))));
      const stars = st === '?' ? '危險度不明' : st.includes('/') ? `★${st.replace('/', '～')}` : Number(st) ? '★'.repeat(Number(st)) : '安全';
      const score = (/不要碰|別進|別碰|別去|最好別進|能別進就別進/.test(ev.advice) ? -2 : /不建議|可免則免|迴避|沒事別碰|沒事不用進/.test(ev.advice) ? -1 : /見門就進|可秒進|可以進|建議進|救你一命/.test(ev.advice) ? 0.8 : 0) - (hi >= 4 ? 0.5 : 0);
      out.push({ kind: 'event', s: s + 0.05, to: 'Level ' + (ev.to === 'fun' ? 'Fun' : ev.to), toName: ev.toName, score,
        brief: `→L${ev.to === 'fun' ? 'Fun' : ev.to} ${ev.toName} ${stars}｜${ev.advice}`,
        text: `→Level ${ev.to} ${ev.toName}（${stars}）：${ev.traits}。建議：${ev.advice}${ev.note ? '。' + ev.note : ''}` });
    }
    // 同一個目的地只留最像的；出口只留跟最像的那個差不多像的（「向下的防火門」不要連「向上的防火門」也算）
    out.sort((p, q) => q.s - p.s);
    const bestExit = Math.max(0, ...out.filter(h => h.kind === 'exit').map(h => h.s));
    const seen = new Set();
    const evTo = new Set(out.filter(h => h.kind === 'event').map(h => h.to.toLowerCase().replace(/\s/g, '')));
    return out.filter(h => {
      if (h.kind === 'exit' && (h.s < bestExit - 0.08 || evTo.has(h.to.toLowerCase().replace(/\s/g, '')))) return false;   // 手繪地圖已經寫了同一個去向（資訊比較多）
      const k = h.kind + (h.to || h.text); if (seen.has(k)) return false; seen.add(k); return true;
    });
  }

  // 筆記的短版（標在選項後面用）：只留提到這個選項的那一句，把選項本身的字和「選擇／事件」拿掉
  function briefOf(text, phrase) {
    const segs = String(text).split(/[。；;]|(?<=[^0-9]),\s(?=["「])/).map(x => x.trim()).filter(Boolean);
    let seg = segs.find(x => phrase && x.includes(phrase)) || segs[0] || String(text);
    if (phrase && phrase.length >= 4) seg = seg.split(phrase).join('');
    seg = seg.replace(/[「」"“”【】]/g, '').replace(/^[\s，,：:、]*(的選項|選項|事件選擇|事件|選擇往|選擇|並選擇|中選擇)?[\s，,：:、]*/, '').replace(/\s+/g, ' ').trim();
    if (seg.length < 2) seg = String(text);
    return seg.length > 40 ? seg.slice(0, 39) + '…' : seg;
  }

  // 出口表 → 路線速查用的邊：[{ from, to, way }]（from／to 是 wiki 的層號，例如 '79'、'0.5'、'!'）
  function edges() {
    const out = [];
    if (!DB) return out;
    for (const [k, e] of Object.entries(DB.levels)) for (const x of e.exits || []) {
      const m = String(x.to).match(/level\s*([0-9]+(?:\.[0-9]+)?|!|fun)/i);
      if (!m) continue;
      for (const w of x.ways) out.push({ from: k, to: m[1].toLowerCase(), way: w.t, maybe: /概率|機率|隨機|可能/.test(w.t), check: /檢定|判定/.test(w.t) });
    }
    return out;
  }

  // 物資多不多（手繪地圖的描述＋樓層筆記）：1＝補給層、0.5＝有一些補給、-0.3＝幾乎沒有；不知道回傳 null
  let SUP = null;
  function supplyOf(label) {
    if (!DB) return null;
    if (!SUP) {
      SUP = {};
      const put = (k, v) => { if (SUP[k] == null || v > SUP[k]) SUP[k] = v; };
      for (const ev of DB.events || []) {
        const t = ev.traits || '';
        put(String(ev.to), /補給層|大量補給/.test(t) ? 1 : /半補給|有補給|存在補給/.test(t) ? 0.5 : /幾乎無補給|無補給|極少補給/.test(t) ? -0.3 : 0);
      }
      for (const [k, e] of Object.entries(DB.levels)) {
        const t = (e.notes || []).map(n => n.t).join('；') + (e.advice || []).join('；');
        if (/補給層|補給充足|物資豐富|大量物資|很多物資/.test(t)) put(k, 1);
        else if (/補給|物資|撿到|搜刮/.test(t)) put(k, 0.3);
      }
    }
    const m = String(label || '').match(/(?:Level\s*)?([0-9]+(?:\.[0-9]+)?|!|fun)/i);
    const v = m ? SUP[m[1].toLowerCase()] : null;
    return v == null ? null : v;
  }
  const api = { load, level, optionHints, edges, mergeEnemies, mergeAffixes, supplyOf, lvShort, like, briefOf, get ready() { return !!DB; }, get source() { return DB ? DB.source : ''; } };
  root.HulinWiki = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
