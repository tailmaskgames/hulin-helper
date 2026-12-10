// 委託（任務）：把查詢頁資料（data/ref.json 的 quests）拆成「接取 → 各階段 → 交付」，
// 再依目前所在的樓層，排出把手上委託全部做完的最短路線（每個階段可以任選其中一層、階段不限順序）。
// 也負責認畫面上的委託選項（接委託、推進委託、「回去找○○（交付「委託」）」）。
// 純函式（不碰 DOM），擴充功能和 Node 測試共用；路線花費用 lib/route.js 的樓層圖。
(function (root) {
  'use strict';

  let LIST = [];        // 拆好的委託
  let BY_T = {};        // 委託名稱 → 拆好的委託

  const squash = s => String(s || '').replace(/[\s　「」『』"'“”‘’（）()。，、,.：:！!？?]/g, '');
  // 兩段字的相似度（最長共同子序列 ÷ 比較長的那段），OCR 讀錯一兩個字也認得；
  // 除以比較長的那段：短短一個「信」「水」不會因為剛好是名稱的一部分就算像
  function sim(a, b) {
    a = squash(a); b = squash(b);
    if (!a || !b) return 0;
    if (a === b) return 1;
    const n = a.length, m = b.length;
    let prev = new Array(m + 1).fill(0);
    for (let i = 1; i <= n; i++) {
      const cur = [0];
      for (let j = 1; j <= m; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
      prev = cur;
    }
    return prev[m] / Math.max(n, m);
  }
  // 一行字裡有沒有這個名稱（名稱比較短，看那一行裡最像的一段：長度跟名稱差不多的每一段都比比看）
  function contains(line, name) {
    const l = squash(line), t = squash(name);
    if (!l || !t) return 0;
    if (l.includes(t)) return 1;
    if (l.length <= t.length + 1) return sim(l, t);
    let best = 0;
    for (let w = Math.max(1, t.length - 1); w <= t.length + 1; w++)
      for (let i = 0; i + w <= l.length; i++) best = Math.max(best, sim(l.slice(i, i + w), t));
    return best;
  }

  // 「Level 37 或 Level 30」「L8」「Level Fun」「Level 154.1」→ 樓層 id（照出現順序，不重複）
  function levelsIn(text, R) {
    const out = [];
    const re = /Level\s*([0-9]+(?:[._][0-9]+)?|Fun|[!！])|(?:^|[^A-Za-z])L\s?([0-9]+(?:\.[0-9]+)?)(?![0-9])/gi;
    for (const m of String(text || '').matchAll(re)) {
      const n = (m[1] || m[2] || '').replace('_', '.');
      const id = R && R.idOf ? R.idOf('Level ' + n) : 'level' + n.replace('.', '_');
      if (id && !out.includes(id)) out.push(id);
    }
    return out;
  }

  // 一個執行階段要去哪幾層：「到 Level 3 拆…，帶回 Level 2」只算 Level 3；「（Level 37 或 Level 30）」兩層任選一層
  function stageLevels(text, R) {
    const t = String(text || '');
    const cut = t.search(/[，,；;][^，,；;]{0,12}?(?:帶回|再回|回\s*(?:Level|L\s?\d)|交給|告訴)/);
    const head = cut > 0 ? t.slice(0, cut) : t;
    let lv = levelsIn(head, R);
    if (!lv.length) lv = levelsIn(t, R).slice(0, 1);
    // 沒有寫「或」：好幾層時是「從 A 鑽進 B」這種，只算最後到的那一層
    if (lv.length > 1 && !/或/.test(head)) lv = lv.slice(-1);
    return lv;
  }

  function parse(q, R) {
    const flow = Array.isArray(q.flow) ? q.flow : [];
    const acc = flow.find(f => /接取/.test(f.l)) || { t: '' };
    const del = flow.find(f => /交付|結束/.test(f.l)) || { t: '' };
    const evName = t => ((String(t).match(/相關事件為「([^」]+)」/) || String(t).match(/「([^」]+)」/) || [])[1] || '');
    const accept = { text: acc.t, levels: levelsIn(acc.t, R), event: (String(acc.t).match(/「([^」]+)」/) || [])[1] || '' };
    const stages = flow.filter(f => f !== acc && f !== del).map((f, i) => ({ i, label: f.l, text: f.t, levels: stageLevels(f.t, R), event: evName(f.t) }));
    let deliver;
    if (/在執行事件中完成/.test(del.t)) deliver = { kind: 'event' };
    else {
      const lv = levelsIn(String(del.t).split(/。/)[0], R);
      deliver = { kind: lv.length ? 'level' : 'return', level: lv[0] || null };
    }
    deliver.back = (String(del.t).match(/「(回去找[^（「」(]+)/) || [])[1] || '';
    deliver.text = del.t;
    return { t: q.t, giver: q.from || '', stars: Number(q.stars) || 0, accept, stages, deliver, goal: (q.goal || []).join('；') };
  }

  function load(quests, R) {
    LIST = (quests || []).map(q => parse(q, R));
    BY_T = {};
    for (const q of LIST) BY_T[q.t] = q;
    return LIST.length;
  }
  const all = () => LIST.slice();
  const get = t => BY_T[t] || null;
  // OCR 讀到的名稱 → 最像的委託（像度 ≥ 0.75 才算）
  function find(text, min) {
    let best = null, bs = 0;
    for (const q of LIST) { const s = contains(text, q.t); if (s > bs) { bs = s; best = q; } }
    return bs >= (min || 0.75) ? best : null;
  }

  // ---------- 排路線 ----------
  // items：[{ t, acc（接了沒）, done:[做完的階段 i] }]；回傳 { stops:[{ kind, t, stage, level, cost }], total, notes }
  // 階段不限順序、每個階段從它的幾層裡挑一層；同一層的停靠點一起做。路線花費用 R.dists（mode 'quest'）
  function plan(from, items, R, opts) {
    const o = Object.assign({ mode: 'quest' }, opts || {});
    const notes = [], stops = [];
    for (const it of items || []) {
      const q = get(it.t);
      if (!q) continue;
      const done = new Set(it.done || []);
      const mine = [];
      if (!it.acc) {
        // 還沒接、又不知道去哪裡接：先不排（沒接就去做階段只是白跑）
        if (!q.accept.levels.length) { notes.push(`「${q.t}」：委託人「${q.giver}」不一定在哪一層，遇到再接（接了才排路線）`); continue; }
        mine.push({ kind: 'accept', t: q.t, levels: q.accept.levels, need: [] });
      }
      const acceptIdx = mine.length ? 0 : -1;
      const stageIdx = [];
      for (const st of q.stages) {
        if (done.has(st.i)) continue;
        if (!st.levels.length) { notes.push(`「${q.t}」${st.label}：攻略沒寫在哪一層`); continue; }
        stageIdx.push(mine.length);
        mine.push({ kind: 'stage', t: q.t, stage: st, levels: st.levels, need: acceptIdx >= 0 ? [acceptIdx] : [] });
      }
      if (q.deliver.kind === 'level' && q.deliver.level) mine.push({ kind: 'deliver', t: q.t, levels: [q.deliver.level], need: stageIdx.concat(acceptIdx >= 0 ? [acceptIdx] : []), back: q.deliver.back });
      else if (q.deliver.kind === 'return' && q.stages.every(st => done.has(st.i))) notes.push(`「${q.t}」：階段都做完了，遇到「${q.deliver.back || '回去找委託人'}」的選項就選它交付`);
      // need 換成全域編號
      const base = stops.length;
      for (const s of mine) { s.need = s.need.map(k => k + base); stops.push(s); }
    }
    if (!stops.length) return { stops: [], total: 0, notes };
    const D = {};
    const dist = (a, b) => {
      if (a === b) return 0;
      if (!D[a]) D[a] = R.dists(a, o);
      const v = D[a][b];
      return v == null ? 50 : v;     // 攻略裡找不到路：當作很遠（照樣排，標「沒路」）
    };
    const N = stops.length;
    let best = { cost: Infinity, seq: null };
    // 停靠點不多（≤ 9）就全部試過（分支界限）；太多就每次挑最近的
    if (N <= 9) {
      const used = new Array(N).fill(false), seq = [];
      const dfs = (cur, cost) => {
        if (cost >= best.cost) return;
        if (seq.length === N) { best = { cost, seq: seq.slice() }; return; }
        for (let k = 0; k < N; k++) {
          if (used[k] || stops[k].need.some(n => !used[n])) continue;
          // 同一個停靠點的幾層：先試近的
          const lvs = stops[k].levels.map(l => ({ l, d: dist(cur, l) })).sort((a, b) => a.d - b.d);
          for (const x of lvs) {
            used[k] = true; seq.push({ k, l: x.l, d: x.d });
            dfs(x.l, cost + x.d);
            seq.pop(); used[k] = false;
          }
        }
      };
      dfs(from, 0);
    } else {
      let cur = from, cost = 0; const used = new Array(N).fill(false), seq = [];
      for (let n = 0; n < N; n++) {
        let pick = null;
        for (let k = 0; k < N; k++) {
          if (used[k] || stops[k].need.some(x => !used[x])) continue;
          for (const l of stops[k].levels) { const d = dist(cur, l); if (!pick || d < pick.d) pick = { k, l, d }; }
        }
        if (!pick) break;
        used[pick.k] = true; seq.push(pick); cost += pick.d; cur = pick.l;
      }
      best = { cost, seq };
    }
    // deps：這一站要先做完哪幾站（輸出順序的編號）
    const pos = {};
    (best.seq || []).forEach((x, i) => { pos[x.k] = i; });
    const out = (best.seq || []).map(x => {
      const s = stops[x.k];
      return { kind: s.kind, t: s.t, stage: s.stage || null, level: x.l, alts: s.levels.filter(l => l !== x.l), cost: Math.round(x.d * 10) / 10, noRoute: x.d >= 50, back: s.back || '', deps: s.need.map(n => pos[n]).filter(n => n != null) };
    });
    return { stops: out, total: Math.round(best.cost * 10) / 10, notes };
  }

  // ---------- 認選項 ----------
  const RETREAT = /^(不要|不撿|不接|拒絕|算了|離開|走開|轉身|無視|當作沒看到|先不)/;
  const TAKE = /接|答應|幫|好[，,啊吧]|收下|撿起|讀|看看|聽聽|問問|願意|沒問題|交給我|包在/;
  // 選項跟委託的關係：o＝選項（title、guide）；ctx：{ active:{ 名稱:{ acc, done:[] } }, autoAccept, levelId, evTitle, story }
  // 回傳 { act:'accept'|'advance'|'deliver'|'wait', t, stage, score, note } 或 null
  function optionAct(o, ctx) {
    const c = ctx || {}, act = c.active || {};
    const title = String(o.title || ''), g = o.guide || {}, succ = String(g.success || '') + ' ' + String(g.failure || '');
    // ① 「回去找○○（交付「委託」）」
    const bm = title.match(/回去找.{0,12}?[（(]?\s*交付\s*[「『]?([^」』）)]+)/) || (/交付/.test(title) && title.match(/[「『]([^」』]+)[」』]/));
    if (bm) {
      const q = find(bm[1], 0.7);
      if (q && act[q.t]) {
        const left = q.stages.filter(st => !(act[q.t].done || []).includes(st.i));
        if (!left.length || !act[q.t].acc) return { act: 'deliver', t: q.t, score: 4, note: `📦 交付委託「${q.t}」` };
        return { act: 'wait', t: q.t, score: -2, note: `📦 委託「${q.t}」還有 ${left.length} 個階段沒做，先別回去` };
      }
      if (q) return { act: 'deliver', t: q.t, score: 1.5, note: `📦 交付委託「${q.t}」` };
    }
    const ev = String(c.evTitle || ''), story = String(c.story || '');
    // ② 推進委託：攻略寫「目標完成／推進委託」，或這是手上委託某個階段的事件
    for (const t of Object.keys(act)) {
      const q = get(t);
      if (!q || !act[t].acc) continue;
      const done = act[t].done || [];
      for (const st of q.stages) {
        if (done.includes(st.i)) continue;
        const evHit = st.event && ev && sim(ev, st.event) >= 0.8;
        const here = c.levelId && st.levels.includes(c.levelId);
        if (/推進委託|目標完成/.test(succ) && (evHit || here)) return { act: 'advance', t, stage: st.i, score: 3, note: `📜 推進委託「${t}」（${st.label}）` };
        // 只是事件對得上、攻略沒寫哪個選項推進：加分就好，不當作做完（act 'hint'，不會打勾）
        if (evHit && !RETREAT.test(title)) return { act: 'hint', t, stage: st.i, score: 1.5, note: `📜 委託「${t}」的事件（${st.label}）` };
      }
    }
    // ③ 接委託：這是某個委託的接取事件（或委託人出現），選項是「接下來／撿起來讀」這種
    if (c.autoAccept && !RETREAT.test(title)) {
      for (const q of LIST) {
        if (act[q.t] && act[q.t].acc) continue;
        const evHit = q.accept.event && ev && sim(ev, q.accept.event) >= 0.8;
        const giverHit = q.giver && q.giver.length >= 3 && (contains(ev, q.giver) >= 0.85 || contains(story, q.giver) >= 0.85);
        const here = !q.accept.levels.length || !c.levelId || q.accept.levels.includes(c.levelId);
        // 接取事件本身：「撿起來讀」這種都算；只是委託人出現（例如商人）：選項要明講幫忙／答應／委託，免得把「看看他賣什麼」當成接委託
        const sayYes = evHit ? (TAKE.test(title) || /委託/.test(title) || /線索|紙條|委託/.test(succ))
          : /委託|答應|接下|幫你|幫他|幫她|幫忙|交給我|沒問題|包在/.test(title) || /委託/.test(succ);
        if ((evHit || giverHit) && here && sayYes) return { act: 'accept', t: q.t, score: 2.5, note: `📜 接委託「${q.t}」` };
      }
    }
    return null;
  }

  // 背包左邊（人物屬性區）讀到的幾行字 → 看到哪些委託、哪些階段打了勾
  // 實際畫面（2026-12 截圖）：「委託」標題 →「★☆☆☆☆ 委託名稱」→ 目標說明（就是資料裡的 goal，可能折成兩行）
  // →「投票放棄「委託名稱」」按鈕 →「屬性」標題。只讀「委託」到「屬性」中間那一段，屬性和能力說明不會被誤認
  const GENERIC_GOAL = /按下列階段目標完成/;
  function bagBlock(ls) {
    const hd = ls.findIndex(l => /^委[託托讬]$/.test(squash(l)));
    if (hd < 0) return ls;
    let end = ls.length;
    for (let j = hd + 1; j < ls.length; j++) if (/^[屬属]性$|^特殊能力$|^力量/.test(squash(ls[j]))) { end = j; break; }
    return ls.slice(hd + 1, Math.min(end, hd + 1 + 24));
  }
  // 名稱讀壞了：用目標說明認（只認寫得很具體的說明，「按下列階段目標完成」這種大家都一樣的不算）
  function findByGoal(text) {
    let best = null, bs = 0;
    for (const q of LIST) {
      if (!q.goal || GENERIC_GOAL.test(q.goal) || squash(q.goal).length < 10) continue;
      const s = sim(text, q.goal);
      if (s > bs) { bs = s; best = q; }
    }
    return bs >= 0.8 ? best : null;
  }
  function readBag(lines) {
    const out = {};
    const all = (lines || []).map(l => (typeof l === 'string' ? l : l.text || '')).filter(Boolean);
    const ls = bagBlock(all);
    const named = ls.map(l => find(l, 0.8));
    const add = (q, i, line) => {
      if (out[q.t]) return;
      const r = { t: q.t, done: [], line };
      // 名稱底下幾行（到下一個委託為止）：階段的字＋打勾（✔✓☑ 或「完成」）；「目標完成」＝這個委託做完了、只差交付
      const below = [];
      for (let j = i + 1; j < Math.min(ls.length, i + 9); j++) { if (named[j] && named[j] !== q) break; below.push(ls[j]); }
      for (const nx of below) {
        if (/投票放棄|放棄/.test(nx) || GENERIC_GOAL.test(nx)) continue;   // 「按下列階段目標完成」本身就有「目標完成」四個字
        for (const st of q.stages) {
          if (contains(nx, String(st.text).split(/[（(；;]/)[0].slice(0, 14)) >= 0.7 && /[✔✓☑√]|已完成|完成/.test(nx) && !r.done.includes(st.i)) r.done.push(st.i);
        }
        if (/目標完成|目标完成|可以交付|回去交付/.test(nx)) r.done = q.stages.map(st => st.i);
      }
      out[q.t] = r;
    };
    ls.forEach((line, i) => { if (named[i]) add(named[i], i, line); });
    // 名稱整行讀壞、也沒有「投票放棄」那行可以認：用目標說明（單行或連著兩行）認
    ls.forEach((line, i) => {
      if (named[i] || /投票放棄/.test(line)) return;
      const q = findByGoal(line) || (i + 1 < ls.length && !named[i + 1] ? findByGoal(line + ls[i + 1]) : null);
      if (q && !out[q.t]) add(q, Math.max(-1, i - 1), line);
    });
    return Object.values(out);
  }

  const api = { load, all, get, find, plan, optionAct, readBag, levelsIn, stageLevels, sim, contains, get ready() { return LIST.length > 0; } };
  root.HulinQuest = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
