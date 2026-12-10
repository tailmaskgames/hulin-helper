// 個人化調整：在攻略／知識庫算完分數之後，再套上
//   ① 避開清單（不想去的房間編號或關鍵字）→ 扣分＋警示
//   ② 目標房間（路線速查設的目標）→ 往目標的選項加分＋標 🎯
//   ③ 習慣學習（常因什麼結束、平常愛選哪一類）→ 小幅加減
// 由 advisor.js 的 analyze() 呼叫。純函式，擴充功能和 Node 測試共用。
(function (root) {
  'use strict';
  const need = (name, file) => root[name] || (typeof require !== 'undefined' ? require(file) : null);

  // 避開清單裡「不是層號」的項目當關鍵字，比對選項文字、事件名稱、結果文字
  const isLevelNo = s => /^(?:level)?\s*(?:[0-9]+(?:\.[0-9]+)?|[!！]|fun)$/i.test(String(s).trim());
  const squash = s => String(s || '').replace(/\s+/g, '');

  // 選項的種類（習慣學習用）
  function optionKind(o) {
    const g = o.guide;
    if (g && g.path) { const k = g.path.kind || ''; return /戰鬥/.test(k) ? '戰鬥' : /休息/.test(k) ? '休息' : /商店/.test(k) ? '商店' : /出口|換樓層/.test(k) ? '換樓層' : /共用/.test(k) ? '' : '事件'; }
    if (g && /前往/.test(String(g.success || ''))) return '換樓層';
    if (o.check && o.check.special) return '特殊選項';
    if (o.check && o.check.stat) return '檢定:' + o.check.stat;
    if (g && !g.check) return '免檢定';
    return '';
  }

  // res：analyze() 的結果（options 已經有 score／hits／guide）；settings：面板設定＋ { learn, routeNext }
  function adjust(res, settings) {
    if (!res || !Array.isArray(res.options) || ['combat', 'vote', 'continue', 'shop'].includes(res.kind)) return res;
    const G = root.HulinGuide, R = need('HulinRoute', './route.js'), L = need('HulinLearn', './learn.js');
    const Sn = root.HulinSeen || null, Wk = root.HulinWiki && root.HulinWiki.ready ? root.HulinWiki : null;
    const lvLabel = res.levelText || (res.guide && res.guide.level ? res.guide.level.label : '');
    const avoid = (settings.badLevels || []).map(x => String(x).trim()).filter(Boolean);
    // 層號、樓層名稱交給「會去哪一層」比對（advisor 的 destScore 已經扣分）；其他才當關鍵字
    const isLevelName = a => !!(R && R.ready && R.findLevels(a, 1).length);
    const words = avoid.filter(a => !isLevelNo(a) && !isLevelName(a));
    const next = settings.routeNext || null;
    const M = settings.learn || null;
    const evTitle = res.guide && res.guide.event ? res.guide.event.title : '';
    res.avoidWarn = [];
    res.routeHit = [];

    res.options.forEach((o, i) => {
      const g = o.guide || {};
      o.hits = o.hits || [];
      // 會去哪些層（成功、失敗、路線文字、選項本身寫的）
      const destText = [g.success, g.failure, g.path && g.path.text, o.title + ' ' + (o.detail || '')].filter(Boolean).join('；');
      const dests = [];
      if (R && R.ready) for (const seg of destText.split(/[；;]/)) { const at = seg.search(/前往|通往|→/); if (at >= 0) for (const d of R.parseDests('前往' + seg.slice(at).replace(/^(前往|通往|→)\s*/, ''))) if (!dests.includes(d.id)) dests.push(d.id); }

      // ⓪ 玩家 wiki（lib/wiki.js）：這個選項是不是 wiki 寫的出口、或筆記裡提到的選項
      if (Wk) for (const wh of Wk.optionHints(lvLabel, o.title).slice(0, 3)) {
        if (wh.kind === 'exit' || wh.kind === 'event') {
          const id = R && R.ready ? R.idOf(wh.to) : null;
          if (id && dests.includes(id) && wh.kind === 'exit') continue;   // 攻略已經寫了會去這一層，不重複標（手繪地圖有危險度和建議，照樣標）
          if (id) dests.push(id);
          const lv = id && R.level(id);
          const ds = G && G.destScore ? G.destScore('前往 ' + (lv ? lv.label : wh.to), { avoidDecimal: settings.avoidDecimal, badLevels: settings.badLevels }) : null;
          const why = ds && ds.list[0] && ds.list[0].why.length ? `（${ds.list[0].why.join('、')}）` : '';
          const sc = (ds ? ds.v : 0) + (wh.kind === 'event' ? wh.score : 0);
          o.score += sc;
          if (wh.kind === 'event') o.hits.push({ score: sc, note: wh.brief, full: wh.text, src: '地圖', wiki: true });
          else o.hits.push({ score: sc, note: wh.brief + why, full: `${wh.text}：${wh.way}`, src: 'wiki', wiki: true });
        } else {
          o.score += wh.score;
          o.hits.push({ score: wh.score, note: wh.brief, full: wh.text, src: 'wiki', wiki: true });
        }
      }

      // ① 避開清單
      const hitsAvoid = [];
      if (R && R.ready) for (const d of dests) { const lv = R.level(d); if (R.isAvoided(lv, avoid) && !hitsAvoid.includes(lv.label)) hitsAvoid.push(lv.label); }
      const hay = squash([o.title, o.detail, evTitle, g.text, g.success, g.failure, g.extra, g.path && g.path.text].filter(Boolean).join('｜'));
      const kwHit = words.filter(w => hay.includes(squash(w)));
      if (kwHit.length) {
        o.score -= 2.5;
        o.hits.unshift({ score: -2.5, note: `🚫 避開${kwHit.map(w => `「${w}」`).join('')}`, src: '避開', avoid: true });
      }
      if (kwHit.length || hitsAvoid.length) {
        o.avoid = kwHit.map(w => `「${w}」`).concat(hitsAvoid);
        res.avoidWarn.push({ i, title: o.title, why: o.avoid.join('、') });
      }

      // ② 目標房間
      if (next && next.target && R && R.ready) {
        const tid = next.target.id;
        if (dests.includes(tid)) {
          o.score += 2.2; o.route = 'target';
          o.hits.unshift({ score: 2.2, note: '🎯 直達目標', src: '路線', route: true });
        } else {
          const hop = dests.find(d => next.levels && next.levels[d]);
          const evTo = g.path && g.path.ev != null && next.evs ? next.evs[g.path.ev] : null;
          if (hop) {
            const lv = R.level(hop), modes = next.levels[hop];
            o.score += 1.4; o.route = 'hop';
            o.hits.unshift({ score: 1.4, note: `🎯 往目標，經 ${lv && G ? G.lvShort(lv.label) : hop}（${modes.includes('fast') ? '最快' : ''}${modes.length > 1 ? '＋' : ''}${modes.includes('safe') ? '最穩' : ''}）`, src: '路線', route: true });
          } else if (evTo) {
            const lv = R.level(evTo);
            o.score += 0.9; o.route = 'event';
            o.hits.unshift({ score: 0.9, note: `🎯 往目標：事件能轉去 ${lv && G ? G.lvShort(lv.label) : evTo}`, src: '路線', route: true });
          }
        }
        if (o.route) res.routeHit.push(i);
      }

      // ⑧ 委託（lib/quest.js）：接委託、推進委託、「回去找○○（交付…）」
      const Qm = need('HulinQuest', './quest.js');
      if (Qm && Qm.ready && settings.questCtx) {
        const qa = Qm.optionAct(o, Object.assign({ evTitle, story: (res.story || []).slice(-4).join(' ') }, settings.questCtx));
        if (qa) {
          o.quest = qa;
          if (qa.score) { o.score += qa.score; o.hits.unshift({ score: qa.score, note: qa.note, src: '委託', route: qa.score > 0, avoid: qa.score < 0 }); }
        }
      }

      // ③ 習慣學習
      o.pkind = optionKind(o);
      // ⑤ 玩法模式：逃跑避戰＝能不打就不打、盡量多走安全的樓層；戰鬥＝主動去打怪（打怪拿經驗和掉落）
      const style = settings.playstyle || 'balance';
      const curId = res.guide && res.guide.level ? res.guide.level.id : '';
      // 一個樓層有多安全：攻略的危險度（低／中低／中／中高／高／極高），攻略沒有的層看 wiki 的安全等級
      const safeOf = id => {
        const lv = R && R.ready ? R.level(id) : null;
        if (!lv) return null;
        const label = G && G.lvShort ? G.lvShort(lv.label) : lv.label;
        const DV = { 低: 1.4, 中低: 1.2, 中: 0.8, 中高: -0.2, 高: -0.9, 極高: -3, 极高: -3 };
        let v = DV[lv.danger];
        const wk = Wk ? Wk.level(lv.label) : null;
        const ws = wk && wk.safety ? wk.safety : '';
        if (/死局|死區|極度危險|极度危险|極不安全/.test(ws)) v = Math.min(v == null ? 0 : v, -3);
        else if (/^安全|偏安全|一般/.test(ws)) v = Math.max(v == null ? -9 : v, /^安全/.test(ws) ? 1.2 : 0.6);
        else if (/危險|危害/.test(ws) && v == null) v = -1;
        if (v == null) v = 0;
        if (/\./.test(lv.num)) v -= 0.4;          // 小數點層多半是支線，比較難回主線
        const sup = Wk ? Wk.supplyOf(lv.label) : null;
        return { v, sup, label: label + (lv.danger ? `，危險度${lv.danger.replace('极', '極')}` : ws ? `，${ws}` : '') };
      };
      const here = style === 'flee' && curId ? safeOf(curId) : null;
      if (style !== 'balance') {
        const fightIn = o.pkind === '戰鬥' || /戰鬥/.test(String(g.success || '')) || !!(g.path && /戰鬥/.test(g.path.text || ''));
        const fightMaybe = !fightIn && /戰鬥/.test(String(g.failure || ''));
        const sneak = /繞|躲|避開|悄悄|安靜|溜|逃|藏/.test(o.title);
        const enemy = /怪|東西|聲音|影子|獵犬|嗡嗡|實體|腳步聲/.test(o.title) && !sneak;
        let adj = 0, note = '';
        if (style === 'flee') {
          if (fightIn) { adj = -3; note = '🏃 逃跑避戰：會打起來'; }
          else if (fightMaybe) { adj = -1.2; note = '🏃 逃跑避戰：失敗會打起來'; }
          else if (sneak) { adj = 0.6; note = '🏃 逃跑避戰：繞開／躲開'; }
          if (o.check && o.check.stat && /敏捷|感知/.test(o.check.stat)) { adj += 0.3; note = note || `🏃 逃跑避戰：${o.check.stat}檢定`; }
          const add = (v, t) => { adj += v; note = (note ? note + '；' : '🏃 逃跑避戰：') + t; };
          // 盡量多走安全的樓層：會換到安全層的選項加分（越安全越多），換到危險層的扣分；物資層再加分
          const sv = dests.map(safeOf).filter(x => x);
          if (sv.length) {
            const v = sv.reduce((t, x) => t + x.v, 0) / sv.length;
            const best = sv.slice().sort((p, q) => q.v - p.v)[0];
            add(v, v > 0 ? `換到安全的層（${best.label}）` : `會去危險的層（${sv.slice().sort((p, q) => p.v - q.v)[0].label}）`);
            const sup = Math.max(...sv.map(x => x.sup == null ? -1 : x.sup));
            if (sup >= 0.5) add(0.8 * sup, '那一層物資多');
          }
          // 現在在危險層：盡快離開（換樓層、推進出口進度的選項加分）
          if (here && here.v < 0) {
            if (dests.length && !(sv.length && sv.every(x => x.v <= -2))) add(1.2, '危險層，盡快離開');
            else if (/出口進度\s*\+/.test(String(g.success || ''))) add(0.6, '危險層，推進出口');
          }
          // 現在在物資層：多跑一下（先不急著離開，會拿到東西的選項加分）
          if (here && here.sup != null && here.sup >= 0.5 && !(here.v < 0)) {
            if (dests.length) add(-0.8, '物資層，先多跑一下');
            if (/(^|；|〔)(隨機)?得|幣\s*\+|撿|拿到|物資/.test(String(g.success || ''))) add(0.6, '物資層，拿東西');
          }
          // 力量檢定拿東西：成功率夠就值得試
          if (o.check && o.check.stat === '力量' && (o.check.p == null || o.check.p >= 0.5) && /(^|；|〔)(隨機)?得|幣\s*\+/.test(String(g.success || ''))) add(0.4, '力量檢定拿東西');
        } else if (style === 'fight') {
          if (fightIn) { adj = 2.5; note = '⚔ 戰鬥模式：主動迎戰'; }
          else if (fightMaybe) { adj = 0.8; note = '⚔ 戰鬥模式：可能打起來'; }
          else if (enemy) { adj = 0.6; note = '⚔ 戰鬥模式：往有東西的地方'; }
          else if (sneak) { adj = -0.4; note = '⚔ 戰鬥模式：不躲'; }
        }
        if (adj) { o.score += adj; o.hits.push({ score: adj, note, src: '模式', mode: true }); }
      }
      // ⑥ 餓了／渴了（每種模式都算）：會吃到喝到、拿到食物和水的選項加分，會更餓更渴的扣分；越低加越多
      {
        const vt = settings.vitals || {}, succ = String(g.success || ''), fail = String(g.failure || '');
        const urg = v => (v == null ? 0 : v <= 0.15 ? 3 : v <= 0.3 ? 2 : v <= 0.5 ? 1 : 0);
        const uf = urg(vt.food), uw = urg(vt.water), pc = v => Math.round(100 * v) + '%';
        if (uf || uw) {
          const num = (t, k, sign) => { let n = 0; for (const m of t.matchAll(new RegExp(k + '\\s*' + (sign > 0 ? '[+＋]' : '[-－]') + '\\s*(\\d+)', 'g'))) n += Number(m[1]); return n; };
          const FOOD = /(得|拿到|撿到|獲得)[^；，。]{0,4}(罐頭|麵包|餅乾|能量棒|巧克力|食物|零食|泡麵|乾糧|肉|水果|蘋果|糖)/;
          const WATER = /(得|拿到|撿到|獲得)[^；，。]{0,4}(瓶裝水|礦泉水|水壺|飲料|果汁|杏仁水|能量飲料|水)/;
          let adj = 0; const why = [];
          if (uf) {
            const up = Math.min(3, num(succ, '飢餓', 1)) + (FOOD.test(succ) ? 1.5 : 0), dn = Math.min(3, num(succ, '飢餓', -1));
            if (up) { adj += 0.45 * uf * up; why.push(`🍞 飢餓約 ${pc(vt.food)}，吃得到東西`); }
            if (dn) { adj -= 0.4 * uf * dn; why.push(`🍞 飢餓約 ${pc(vt.food)}，會更餓`); }
          }
          if (uw) {
            const up = Math.min(3, num(succ, '口渴', 1)) + (WATER.test(succ) ? 1.5 : 0), dn = Math.min(3, num(succ, '口渴', -1));
            if (up) { adj += 0.45 * uw * up; why.push(`💧 口渴約 ${pc(vt.water)}，喝得到水`); }
            if (dn) { adj -= 0.4 * uw * dn; why.push(`💧 口渴約 ${pc(vt.water)}，會更渴`); }
          }
          if (o.pkind === '商店') { adj += 0.4 * Math.max(uf, uw); why.push('又餓又渴時商店可以買吃喝的'); }
          if (adj) { o.score += adj; o.hits.push({ score: Math.round(adj * 10) / 10, note: why.join('；'), src: '需求' }); }
        }
      }
      // ④ 實戰紀錄（lib/seen.js）：這個選項以前實際發生過跟攻略不一樣的事
      let rec = null;
      if (Sn && settings.seen) {
        rec = Sn.lookup(settings.seen, res.guide && res.guide.level ? res.guide.level.id : '', o.title);
        if (rec) { const sm = Sn.summarize(rec); o.score += sm.score; o.hits.push({ score: sm.score, note: sm.text, src: '實戰', seen: true }); }
      }
      // ⑦ 沒去過的房間（攻略沒資料、也沒有實戰紀錄）：照後室常識和以前新房間的經驗（lib/sense.js）
      const Sx = need('HulinSense', './sense.js');
      if (Sx && !rec && !Sx.isKnown(o)) {
        const j = Sx.judge(o, { style: settings.playstyle || 'balance', vitals: settings.vitals, mem: settings.novel });
        if (j) { o.score += j.score; o.hits.push(...j.hits); o.novel = true; }
      }
      if (M && L) {
        // 失敗模式的權重（lib/causes.js）：照現在的體力／理智／背包，會重蹈覆轍的選項多扣分
        const env = { vitals: settings.vitals, has: settings.has };
        const a = L.optionAdjust(M, L.features(o, env), env);
        if (a) { o.score += a.adj; o.hits.push({ score: a.adj, note: a.why, src: '習慣', learn: true }); }
        const k = L.kindAdjust(M, o.pkind);
        if (k) { o.score += k.adj; o.hits.push({ score: k.adj, note: k.why, src: '習慣', learn: true }); }
      }
    });
    return res;
  }

  const api = { adjust, optionKind, isLevelNo };
  root.HulinPrefs = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
