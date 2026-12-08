// 實戰紀錄：你（或全自動）選了某個選項之後，實際發生的事跟攻略預期的不一樣（或攻略根本沒寫）就記下來。
// 下次同一層再看到同一個選項，後面會多一段「[實戰] 2/3 次 戰鬥「嗡嗡體」」。
// 存在本機（chrome.storage.local 的 hulinSeen）。純函式，擴充功能和 Node 測試共用。
(function (root) {
  'use strict';
  const need = (name, file) => root[name] || (typeof require !== 'undefined' ? require(file) : null);
  const G = () => need('HulinGuide', './guide.js');
  const MAX_KEYS = 400, MAX_OUTS = 6;
  const STATUSES = ['失溫', '作嘔', '受傷', '疲憊', '疑神疑鬼', '感染', '出血', '耳鳴', '咳嗽', '中毒', '凍傷', '骨折', '虛弱', '中暑'];

  const nk = s => { const g = G(); return g ? g.key(s) : String(s || '').replace(/\s+/g, ''); };
  // 相似度：二字組重疊和逐字編輯距離取大的（短句認錯一個字時，二字組會一次壞兩組）
  function lev(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[b.length];
  }
  const sim = (a, b) => { if (a === b) return 1; if (!a || !b) return 0; const g = G(); return Math.max(g ? g.dice(a, b) : 0, a.length <= 30 && b.length <= 30 ? 1 - lev(a, b) / Math.max(a.length, b.length) : 0); };
  const keyOf = (lv, title) => (lv || '?') + '|' + nk(title);

  // 攻略對這個選項的預期：o＝analyze() 的一個選項
  function predOf(o) {
    const g = o && o.guide;
    if (!g) return null;
    if (g.path) {
      const m = String(g.path.text || '').match(/通往(戰鬥|休息|商店|換樓層|事件)「([^」]+)」/);
      const sure = !!m && !/同樣的路線/.test(g.path.text);
      return { type: 'path', kind: g.path.kind || '', event: sure ? m[2] : '', fight: /戰鬥/.test(g.path.kind || '') };
    }
    if (g.success || g.failure) return { type: 'opt', success: g.success || '', failure: g.failure || '' };
    return null;
  }

  // 從劇情文字讀出「選了之後發生什麼」。lines＝最近的劇情（舊到新）；title＝選的選項；
  // ctx＝{ exitBefore, kindNow, enemy, levelBefore, levelNow }（levelBefore／levelNow 是樓層名稱）
  // 找不到「→ 你決定：「…」」那一行（畫面還沒更新、或隊伍選了別的）回傳 null
  function parseOutcome(lines, title, ctx) {
    ctx = ctx || {};
    const L = (lines || []).map(x => String(x || ''));
    const want = nk(title);
    let at = -1;
    for (let i = L.length - 1; i >= 0; i--) {
      const m = L[i].match(/決定\s*[:：]?\s*[「『]([^」』]*)/);
      if (!m) continue;
      const got = nk(m[1]);
      if (got.length >= 2 && (sim(got, want) >= 0.6 || want.includes(got) || got.includes(want))) at = i;
      break;      // 只看最後一次決定：不是這個選項就不算
    }
    if (at < 0) return null;
    const after = L.slice(at + 1).join('\n');
    const out = { ev: '', fight: false, enemy: '', eff: {}, got: [], st: [], to: '' };
    const t = after.match(/[【\[]([^】\]\n]{2,14})[】\]]/);
    if (t && !/^(同一個房間|戰鬥|系統)$/.test(t[1])) out.ev = t[1].trim();
    for (const m of after.matchAll(/得到\s*[「『]([^」』\n]{1,12})[」』]/g)) if (!out.got.includes(m[1])) out.got.push(m[1]);
    const NAME = { 體力: 'HP', HP: 'HP', 理智: '理智', 飢餓: '飢餓', 口渴: '口渴', 經驗: '經驗', 硬幣: '幣' };
    for (const m of after.matchAll(/(體力|HP|理智|飢餓|口渴|經驗|硬幣)\s*([+\-−＋－])\s*(\d+)/g)) {
      const k = NAME[m[1]], v = Number(m[3]) * (/[\-−－]/.test(m[2]) ? -1 : 1);
      out.eff[k] = (out.eff[k] || 0) + v;
    }
    const ex = [...after.matchAll(/出口[進推地]度\s*(\d+)\s*\/\s*(\d+)/g)].pop();
    if (ex && ctx.exitBefore != null && Number(ex[1]) !== ctx.exitBefore) out.eff.出口進度 = Number(ex[1]) - ctx.exitBefore;
    for (const s of STATUSES) if (new RegExp('[:：]\\s*' + s + '|陷入' + s + '|' + s + '了').test(after)) out.st.push(s);
    if (ctx.kindNow === 'combat' || /進入戰鬥|戰鬥開始/.test(after)) { out.fight = true; out.enemy = ctx.enemy || ''; }
    if (ctx.levelNow && ctx.levelBefore && ctx.levelNow !== ctx.levelBefore) out.to = ctx.levelNow;
    return out;
  }
  const isEmpty = o => !o || (!o.ev && !o.fight && !o.to && !o.got.length && !o.st.length && !Object.keys(o.eff).length);

  // 寫成一句（跟攻略的結果同一種寫法，之後可以用 guide.brief／guide.value）
  function textOf(o, forPath) {
    const p = [];
    if (o.fight) p.push('戰鬥' + (o.enemy ? `「${o.enemy}」` : ''));
    else if (o.ev && forPath) p.push(`事件「${o.ev}」`);
    if (o.to) p.push('前往 ' + o.to);
    for (const [k, v] of Object.entries(o.eff)) if (v) p.push(`${k}${v > 0 ? '+' : ''}${v}`);
    for (const s of o.st) p.push('加' + s);
    if (o.got.length) p.push('得' + o.got.join('＋'));
    return p.join('；');
  }

  // 跟攻略預期一不一樣：true＝一樣、false＝不一樣、null＝攻略沒寫（或只寫「不一定」）
  function expected(pred, o) {
    if (!pred) return null;
    if (pred.type === 'path') {
      if (o.fight) return pred.fight ? true : (pred.event ? false : null);
      if (!pred.event) return null;
      return o.ev ? sim(nk(pred.event), nk(o.ev)) >= 0.6 : null;
    }
    const sig = t => { const num = re => { let s = 0; for (const m of String(t || '').matchAll(re)) s += Number(m[1].replace('−', '-')); return s; };
      return { hp: num(/HP\s*([+\-−]\d+)/g), san: num(/理智\s*([+\-−]\d+)/g), fight: /戰鬥/.test(String(t || '')), go: /前往/.test(String(t || '')) }; };
    const a = { hp: o.eff.HP || 0, san: o.eff.理智 || 0, fight: !!o.fight, go: !!o.to };
    const same = e => e.hp === a.hp && e.san === a.san && e.fight === a.fight && (e.go === a.go || !a.go);
    if (same(sig(pred.success)) || (pred.failure && same(sig(pred.failure)))) return true;
    // 攻略寫「隨機」或沒有數字時，只要方向一致就算
    if (/隨機/.test(pred.success + pred.failure) && !a.fight) return true;
    return false;
  }

  // 記一筆。回傳 { text, unexpected } 或 null（沒記）
  function record(S, lv, title, pred, out) {
    if (isEmpty(out)) return null;
    const forPath = !pred || pred.type === 'path';
    const exp = expected(pred, out);
    const k = keyOf(lv, title);
    let rec = S[k];
    if (exp === true) { if (rec) { rec.n++; rec.ok = (rec.ok || 0) + 1; rec.t = Date.now(); } return null; }   // 照預期：只有已經有紀錄時才計數（算比例用）
    const text = textOf(out, forPath);
    if (!text) return null;
    if (!rec) rec = S[k] = { title: String(title).slice(0, 30), lv: lv || '', n: 0, ok: 0, outs: {}, t: 0, known: exp === false };
    rec.n++; rec.t = Date.now();
    rec.outs[text] = (rec.outs[text] || 0) + 1;
    const outs = Object.entries(rec.outs).sort((a, b) => b[1] - a[1]);
    if (outs.length > MAX_OUTS) rec.outs = Object.fromEntries(outs.slice(0, MAX_OUTS));
    const keys = Object.keys(S);
    if (keys.length > MAX_KEYS) for (const old of keys.sort((a, b) => S[a].t - S[b].t).slice(0, keys.length - MAX_KEYS)) delete S[old];
    return { text, unexpected: exp === false };
  }

  // 查這個選項有沒有紀錄（同一層；字認錯一兩個也算）
  function lookup(S, lv, title) {
    if (!S) return null;
    const k = keyOf(lv, title);
    if (S[k]) return S[k];
    const want = nk(title), pre = (lv || '?') + '|';
    if (want.length < 3) return null;
    let best = null, bs = 0;
    for (const key of Object.keys(S)) {
      if (!key.startsWith(pre)) continue;
      const s = sim(want, key.slice(pre.length));
      if (s > bs) { bs = s; best = S[key]; }
    }
    return bs >= 0.8 ? best : null;
  }

  // 顯示用：「2/3 次 戰鬥「嗡嗡體」；1/3 次 理智-2」＋對選項分數的影響
  function summarize(rec) {
    const g = G();
    const outs = Object.entries(rec.outs).sort((a, b) => b[1] - a[1]);
    const br = t => (g && g.brief ? g.brief(t) : t);
    const text = outs.slice(0, 2).map(([t, c]) => `${c}/${rec.n} 次 ` + br(t)).join('；') + (outs.length > 2 ? ` 等 ${outs.length} 種` : '');
    let score = 0;
    if (g && g.value) for (const [t, c] of outs) score += (c / rec.n) * Math.max(-1.5, Math.min(1.5, g.value(t.replace(/戰鬥「[^」]*」/, '戰鬥')) * 0.4));
    return { text, score: Math.round(score * 100) / 100 };
  }
  const count = S => Object.keys(S || {}).length;
  const recent = (S, n) => Object.values(S || {}).sort((a, b) => b.t - a.t).slice(0, n || 6);

  const api = { predOf, parseOutcome, expected, record, lookup, summarize, textOf, keyOf, count, recent, isEmpty };
  root.HulinSeen = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
