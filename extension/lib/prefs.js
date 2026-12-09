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

      // ③ 習慣學習
      o.pkind = optionKind(o);
      // ⑤ 玩法模式：逃跑避戰＝能不打就不打；戰鬥＝主動去打怪（打怪拿經驗和掉落）
      const style = settings.playstyle || 'balance';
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
        } else if (style === 'fight') {
          if (fightIn) { adj = 2.5; note = '⚔ 戰鬥模式：主動迎戰'; }
          else if (fightMaybe) { adj = 0.8; note = '⚔ 戰鬥模式：可能打起來'; }
          else if (enemy) { adj = 0.6; note = '⚔ 戰鬥模式：往有東西的地方'; }
          else if (sneak) { adj = -0.4; note = '⚔ 戰鬥模式：不躲'; }
        }
        if (adj) { o.score += adj; o.hits.push({ score: adj, note, src: '模式', mode: true }); }
      }
      // ④ 實戰紀錄（lib/seen.js）：這個選項以前實際發生過跟攻略不一樣的事
      if (Sn && settings.seen) {
        const rec = Sn.lookup(settings.seen, res.guide && res.guide.level ? res.guide.level.id : '', o.title);
        if (rec) { const sm = Sn.summarize(rec); o.score += sm.score; o.hits.push({ score: sm.score, note: sm.text, src: '實戰', seen: true }); }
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
