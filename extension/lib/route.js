// 路線速查：從本機攻略資料庫建「樓層 → 樓層」的圖，算怎麼走最快／最穩。
// 邊＝攻略裡「前往 Level X」的選項（轉層、出口、事件、位移…）和探索入口的去向。
// 純函式（不碰 DOM），擴充功能和 Node 測試共用。攻略是玩家整理的，遊戲更新後可能不準。
(function (root) {
  'use strict';

  let DB = null, G = null;
  let LV = {};          // id → { id, label, num, name, danger }
  let BY_LABEL = {};    // 「Level 1 · 停車區」→ id
  let OUT = {};         // from id → [edge]
  let IN = {};          // to id → [edge]
  let COMMON = [];      // 各層通用事件的邊（from＝'*'）
  let BY_NUM = {};      // wiki 才有的層：層號 → id

  const norm = s => String(s || '').replace(/\s+/g, '').replace(/[·・．]/g, '·').toLowerCase();
  const DANGER_COST = { 极高: 3, 極高: 3, 高: 0.8, 中高: 0.4, 中: 0.1, 中低: 0, 低: 0 };
  // 事件種類：轉層／出口是出口進度滿了就會遇到的，最可靠；其他要剛好遇到
  const KIND_COST = { wiki: 0.4, 轉層: 0, 出口: 0.3, 探索入口: 0.3, 位移: 1.0, 休息: 0.8, 事件: 1.0, 後續: 1.2, 通用事件: 1.2, 角色事件: 1.5 };

  function idOf(label) {
    const t = String(label || '').trim();
    if (!t) return null;
    if (LV[t]) return t;
    const wm = t.match(/^Level\s*([0-9]+(?:\.[0-9]+)?)\b/i);
    if (wm && BY_NUM[wm[1]]) return BY_NUM[wm[1]];
    const k = norm(t);
    if (BY_LABEL[k]) return BY_LABEL[k];
    const m = t.match(/Level\s*([0-9]+(?:\s*[.。]\s*[0-9]+)?|[!！]|Fun)/i);
    if (m) {
      const num = m[1].replace(/\s|。/g, c => (c === '。' ? '.' : ''));
      if (/^[!！]$/.test(num)) return LV.level_run ? 'level_run' : null;
      if (/^fun$/i.test(num)) return LV.level_fun ? 'level_fun' : null;
      const id = G && G.levelId ? G.levelId('Level ' + num) : 'level' + num.replace('.', '_');
      if (LV[id]) return id;
    }
    // 只有名字（「樞紐」「終點」…）
    const nm = k.replace(/^level[^·]*·/, '');
    for (const v of Object.values(LV)) if (norm(v.name) === nm || norm(v.label) === k) return v.id;
    return null;
  }

  // 「全隊；理智+2；前往 Level 1 · 停車區×3 或 Level 2 · 管道夢境×2」→ [{ id, w }]（w 加總＝1）；沒有去向回傳 []
  function parseDests(text) {
    const t = String(text || '');
    const at = t.search(/前往/);
    if (at < 0) return [];
    const seg = t.slice(at + 2).split(/[；;〕]/)[0];
    const out = [];
    for (const part of seg.split(/\s*或\s*/)) {
      const m = part.trim().match(/^(.*?)(?:\s*[×x]\s*(\d+))?\s*$/);
      if (!m || !m[1]) continue;
      const id = idOf(m[1]);
      if (id) out.push({ id, w: Number(m[2] || 1) });
    }
    const tot = out.reduce((a, d) => a + d.w, 0);
    for (const d of out) d.w /= tot || 1;
    // 同一層列了兩次就合併
    const merged = {};
    for (const d of out) merged[d.id] = (merged[d.id] || 0) + d.w;
    return Object.entries(merged).map(([id, w]) => ({ id, w }));
  }

  function load(db, guide) {
    DB = db; G = guide || root.HulinGuide || null;
    LV = {}; BY_LABEL = {}; OUT = {}; IN = {}; COMMON = []; BY_NUM = {}; wikiAdded = false;
    for (const [id, v] of Object.entries(db.levels)) {
      const label = String(v[0] || id);
      const m = label.match(/Level\s*([0-9.]+|[!！]|Fun)/i);
      const name = label.includes('·') ? label.split('·').slice(1).join('·').trim() : label;
      LV[id] = { id, label, num: m ? m[1] : '', name, danger: v[1] || '' };
      BY_LABEL[norm(label)] = id;
    }
    const add = e => {
      if (e.from === '*') { COMMON.push(e); return; }
      (OUT[e.from] || (OUT[e.from] = [])).push(e);
      (IN[e.to] || (IN[e.to] = [])).push(e);
    };
    db.ev.forEach((e, idx) => {
      const [lv, kind, title, sign, path, opts, , x] = e;
      const from = lv === 'Common' ? '*' : lv;
      if (from !== '*' && !LV[from]) return;
      if (kind === '探索入口') {
        const to = x && x.to ? idOf(x.to) : null;
        if (to && to !== from) add({ from, to, w: 1, pc: 1, ev: idx, kind, title: '', opt: title, sign: path || sign || '', req: '', check: '' });
        return;
      }
      opts.forEach((o, oi) => {
        const S = parseDests(o[3]), F = parseDests(o[4]);
        if (!S.length && !F.length) return;
        const c = G && G.guideCheck ? G.guideCheck(o[2], () => 0) : { p: 1 };
        const pc = c.p == null ? 0.5 : c.p;
        const tot = {};
        for (const d of S) tot[d.id] = (tot[d.id] || 0) + pc * d.w;
        for (const d of F) tot[d.id] = (tot[d.id] || 0) + (1 - pc) * d.w;
        for (const [to, w] of Object.entries(tot)) {
          if (to === from || w < 0.05) continue;
          add({ from, to, w, pc, ev: idx, oi, kind, title: baseTitle(title), opt: o[0], sign: sign || path || '', req: o[1] || '', check: o[2] || '',
            onFail: !S.some(d => d.id === to) });
        }
      });
    });
    return { levels: Object.keys(LV).length, edges: Object.values(OUT).reduce((a, l) => a + l.length, 0), common: COMMON.length };
  }
  // 先算好的樓層圖（tools/split_guide.js 產生 data/guide/routes.json.gz）：省記憶體模式用這個，不用載整份攻略
  function dump() { return { lv: LV, edges: [].concat(...Object.values(OUT)), common: COMMON }; }
  function loadDump(d, guide) {
    DB = { lite: true }; G = guide || root.HulinGuide || null;
    LV = d.lv || {}; BY_LABEL = {}; OUT = {}; IN = {}; COMMON = d.common || []; BY_NUM = {}; wikiAdded = false;
    for (const v of Object.values(LV)) BY_LABEL[norm(v.label)] = v.id;
    for (const e of d.edges || []) { (OUT[e.from] || (OUT[e.from] = [])).push(e); (IN[e.to] || (IN[e.to] = [])).push(e); }
    return { levels: Object.keys(LV).length, edges: (d.edges || []).length, common: COMMON.length };
  }
  // 把玩家 wiki 的出口表（lib/wiki.js 的 edges()）加進樓層圖：攻略沒有的層會多一個節點
  // names：{ 層號: 名稱 }。回傳加了幾條
  let wikiAdded = false;
  function addWiki(list, names) {
    if (!DB || wikiAdded) return 0;
    wikiAdded = true;
    const ensure = key => {
      let id = idOf('Level ' + (key === 'fun' ? 'Fun' : key));
      if (id) return id;
      id = 'wiki_' + key.replace('.', '_');
      const name = (names && names[key]) || '';
      LV[id] = { id, label: `Level ${key}${name ? ' · ' + name : ''}`, num: key, name, danger: '' };
      BY_LABEL[norm(LV[id].label)] = id;
      BY_NUM[key] = id;
      return id;
    };
    let n = 0;
    for (const e of list || []) {
      const from = ensure(e.from), to = ensure(e.to);
      if (!from || !to || from === to) continue;
      const edge = { from, to, w: e.maybe ? 0.5 : 1, pc: 1, ev: -1, oi: n, kind: 'wiki', title: '', opt: e.way, sign: '', req: '', check: '' };
      (OUT[from] || (OUT[from] = [])).push(edge);
      (IN[to] || (IN[to] = [])).push(edge);
      n++;
    }
    return n;
  }
  function baseTitle(t) {
    const parts = String(t).split(' · ').filter(p => !/補全|追加|選項|序號|Late|補錄|截圖/.test(p));
    return (parts[0] || t).trim();
  }

  // 條件：「（可選前提）」是屬性門檻（過不了就沒有這個選項）；「已知／持有／需要特質／限角色」要先有東西或特定角色
  function reqCost(req) {
    if (!req) return 0;
    if (/限角色|需要特質/.test(req)) return 4;
    if (/已知|持有|karma|loaded|state:/.test(req)) return 2.5;
    return 1.5;
  }
  const isAvoided = (lv, avoid) => !!lv && (avoid || []).some(a => {
    const b = String(a || '').trim();
    if (!b) return false;
    return lv.label.includes(b) || lv.name.includes(b) || b.replace(/^Level\s*/i, '') === lv.num;
  });
  // 一條邊的花費。fast：只看「要試幾次、條件難不難」；safe：再加目的地的危險度、避開清單、小數點層
  function edgeCost(e, o) {
    // safe：要「剛好遇到」的事件加倍扣（最推薦＝最不靠運氣）
    const kc = KIND_COST[e.kind] != null ? KIND_COST[e.kind] : 0.7;
    let c = 1 / Math.max(0.1, e.w) + kc * (o.mode === 'safe' ? 2.5 : 1) + reqCost(e.req);
    const lv = LV[e.to];
    if (isAvoided(lv, o.avoid)) c += o.mode === 'safe' ? 8 : 3;
    // quest：委託路線＝照最快的算，但避開清單和危險度極高的層還是盡量繞開（就算繞遠一點）
    if (o.mode === 'quest') {
      if (isAvoided(lv, o.avoid)) c += 5;
      if (/極高|极高/.test(lv.danger || '')) c += 6;
    }
    if (o.mode === 'safe') {
      c += DANGER_COST[lv.danger] || 0;
      if (o.avoidDecimal !== false && /\./.test(lv.num)) c += 0.6;
      if (e.onFail) c += 0.5;                 // 要「檢定失敗」才會去的路不好安排
    }
    return c;
  }

  // 從 from 到 to：回傳 { steps:[{ from, to, edge, alts }], hops, cost } 或 null
  // opts：{ mode: 'fast' | 'safe', avoid: [關鍵字或層號], avoidDecimal }
  function route(from, to, opts) {
    const o = Object.assign({ mode: 'fast' }, opts || {});
    if (!LV[from] || !LV[to]) return null;
    if (from === to) return { steps: [], hops: 0, cost: 0 };
    const dist = { [from]: 0 }, prev = {}, done = new Set();
    for (;;) {
      let u = null;
      for (const k in dist) if (!done.has(k) && (u === null || dist[k] < dist[u])) u = k;
      if (u === null) break;
      if (u === to) break;
      done.add(u);
      // 每一對（u → v）只留最便宜的那條
      const best = {};
      for (const e of (OUT[u] || []).concat(COMMON.map(c => Object.assign({}, c, { from: u })))) {
        if (e.to === u) continue;
        const c = edgeCost(e, o);
        if (!best[e.to] || c < best[e.to].c) best[e.to] = { c, e };
      }
      for (const [v, b] of Object.entries(best)) {
        const nd = dist[u] + b.c;
        if (dist[v] == null || nd < dist[v]) { dist[v] = nd; prev[v] = { u, e: b.e }; }
      }
    }
    if (dist[to] == null) return null;
    const steps = [];
    for (let v = to; v !== from; v = prev[v].u) {
      const p = prev[v];
      const all = (OUT[p.u] || []).filter(e => e.to === v).sort((a, b) => edgeCost(a, o) - edgeCost(b, o));
      steps.unshift({ from: p.u, to: v, edge: p.e, alts: all.filter(e => e !== p.e && !(e.ev === p.e.ev && e.oi === p.e.oi)).slice(0, 4) });
    }
    return { steps, hops: steps.length, cost: Math.round(dist[to] * 10) / 10 };
  }

  // 從 from 到每一層的花費（委託排停靠點順序用）：{ 層 id: 花費 }，到不了的層不列
  function dists(from, opts) {
    const o = Object.assign({ mode: 'fast' }, opts || {});
    if (!LV[from]) return {};
    const dist = { [from]: 0 }, done = new Set();
    const commonBest = {};
    for (const c of COMMON) { const k = edgeCost(c, o); if (commonBest[c.to] == null || k < commonBest[c.to]) commonBest[c.to] = k; }
    for (;;) {
      let u = null;
      for (const k in dist) if (!done.has(k) && (u === null || dist[k] < dist[u])) u = k;
      if (u === null) break;
      done.add(u);
      const best = Object.assign({}, commonBest);
      for (const e of OUT[u] || []) { if (e.to === u) continue; const c = edgeCost(e, o); if (best[e.to] == null || c < best[e.to]) best[e.to] = c; }
      for (const v in best) {
        if (v === u || done.has(v)) continue;
        const nd = dist[u] + best[v];
        if (dist[v] == null || nd < dist[v]) dist[v] = nd;
      }
    }
    return dist;
  }

  // 目標層的所有直達入口（哪一層、哪個事件、哪個選項），依可靠度排
  function entrances(to, opts) {
    const o = Object.assign({ mode: 'fast' }, opts || {});
    const by = {};
    for (const e of IN[to] || []) (by[e.from] || (by[e.from] = [])).push(e);
    return Object.entries(by).map(([from, list]) => {
      list.sort((a, b) => edgeCost(a, o) - edgeCost(b, o));
      return { from, level: LV[from], best: list[0], count: list.length, cost: edgeCost(list[0], o) };
    }).sort((a, b) => a.cost - b.cost);
  }
  const exitsOf = from => (OUT[from] || []).slice();

  // 找樓層：層號（「37」「0.5」「Level 37」）或名稱的一部分
  function findLevels(q, limit) {
    const t = String(q || '').trim();
    if (!t) return [];
    const num = (t.match(/^(?:level)?\s*([0-9]+(?:\.[0-9]+)?|[!！]|fun)$/i) || [])[1];
    const k = norm(t);
    const out = [];
    for (const v of Object.values(LV)) {
      let s = 0;
      if (num && v.num.toLowerCase() === num.toLowerCase()) s = 3;
      else if (num && v.num.startsWith(num)) s = 1.5 - Math.min(0.4, (v.num.length - num.length) * 0.1);
      else if (!num && norm(v.name).includes(k)) s = 2 - Math.min(0.5, v.name.length * 0.02);
      else if (!num && norm(v.label).includes(k)) s = 1;
      if (s) out.push({ s, lv: v });
    }
    out.sort((a, b) => b.s - a.s || a.lv.label.localeCompare(b.lv.label, 'zh-Hant', { numeric: true }));
    return out.slice(0, limit || 8).map(x => x.lv);
  }

  // 給選項分析用：從目前這層出發，「最快」和「最推薦」兩條路線的下一步各是哪一層、哪個事件
  function nextHops(from, to, opts) {
    const res = { levels: {}, evs: {}, target: LV[to] || null };
    if (!LV[from] || !LV[to] || from === to) return res;
    for (const mode of ['fast', 'safe']) {
      const r = route(from, to, Object.assign({}, opts, { mode }));
      if (!r || !r.steps.length) continue;
      const s = r.steps[0];
      res.levels[s.to] = (res.levels[s.to] || []).concat(mode);
      for (const e of [s.edge].concat(s.alts)) res.evs[e.ev] = s.to;
      res.hops = res.hops == null ? r.hops : Math.min(res.hops, r.hops);
    }
    return res;
  }

  // 一條邊「怎麼走」的文字
  function describe(e) {
    const opt = String(e.opt).replace(/\{[a-z]+\}/g, '…');
    const how = e.kind === 'wiki' ? `wiki：${opt}` : e.kind === '探索入口' || (e.kind === '出口' && e.title === e.opt) ? `走路線「${opt}」` : `${e.kind}「${e.title}」選「${opt}」`;
    const bits = [];
    if (e.check) bits.push(e.check + (e.onFail ? '（要失敗才會去）' : ''));
    if (e.req) bits.push('條件：' + e.req.replace(/（可選前提）/, ''));
    if (e.w < 0.95) bits.push(`約 ${Math.round(e.w * 100)}% 會到`);
    return { how, bits, sign: e.sign || '' };
  }

  const api = { load, dump, loadDump, addWiki, route, dists, entrances, exitsOf, findLevels, nextHops, describe, parseDests, idOf, isAvoided, level: id => LV[id] || null, get ready() { return !!DB; } };
  root.HulinRoute = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
