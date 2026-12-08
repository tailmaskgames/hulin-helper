// 習慣學習：記下每一局的每一次選擇，結束時回頭看「做了哪些失誤、最後有沒有出事」，
// 把失敗模式（lib/causes.js）的權重慢慢調高或調低，再用權重去調商店優先度和選項分數。
// 全部存在本機（chrome.storage.local 的 hulinLearn），不連網。純函式，擴充功能和 Node 測試共用。
(function (root) {
  'use strict';
  const C = root.HulinCauses || (typeof require !== 'undefined' ? require('./causes.js') : null);

  const DECAY = 0.92;        // 每結束一局，「買／用／結束原因」的舊紀錄打 92 折
  const MIN_RUNS = 8;        // 局數少時分母至少當 8 局（前幾局不會一下子調很多）
  const LR = 0.18;           // 失敗模式的學習速度：一局最多把權重往 1 推 18%
  const FORGET = 0.985;      // 每一局所有權重稍微往回退（很久沒再犯就慢慢忘掉）
  const TRACE = 0.88;        // 越接近結束的選擇責任越大：往前每一步 ×0.88
  const MAX_STEPS = 80;
  const CAUSES = { hp: '體力歸零', san: '理智歸零', water: '口渴', food: '飢餓', other: '其他' };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const r2 = v => Math.round(v * 100) / 100;

  function create() {
    return { v: 2, n: 0, total: 0, deaths: { hp: 0, san: 0, water: 0, food: 0, other: 0 }, alive: 0,
      items: {}, wbreak: 0, picks: { follow: 0, differ: 0, kinds: {} }, pat: {}, st: {}, last: null };
  }
  function fix(M) {
    M = Object.assign(create(), M || {});
    M.deaths = Object.assign({ hp: 0, san: 0, water: 0, food: 0, other: 0 }, M.deaths);
    M.picks = Object.assign({ follow: 0, differ: 0, kinds: {} }, M.picks);
    M.items = M.items || {}; M.pat = M.pat || {}; M.st = M.st || {}; M.v = 2;
    return M;
  }
  const item = (M, id) => M.items[id] || (M.items[id] = { buy: 0, use: 0, left: 0 });
  const pat = (M, id) => M.pat[id] || (M.pat[id] = { w: 0, seen: 0, bad: 0 });
  const W = (M, id) => (M && M.pat[id] ? M.pat[id].w : 0);

  // ---------- 一步選擇的紀錄 ----------
  const num = (t, re) => { let s = 0; for (const m of String(t || '').matchAll(re)) s += Number(m[1].replace('−', '-')); return s; };
  const RX = { hp: /HP\s*([+\-−]\d+)/g, san: /理智\s*([+\-−]\d+)/g, food: /飢餓\s*([+\-−]\d+)/g, water: /口渴\s*([+\-−]\d+)/g };
  // 背包裡有哪幾類東西：inv＝{ equip, bag }（沒讀過就全部不知道）；itemOf(id)＝物品資料
  function haves(inv, itemOf) {
    const h = { water: null, food: null, heal: null, calm: null, weapon: null, tape: null, cures: null };
    if (!inv || !itemOf) return h;
    Object.assign(h, { water: false, food: false, heal: false, calm: false, weapon: false, tape: false, cures: {} });
    for (const [id, n] of Object.entries(inv.bag || {})) {
      const x = n > 0 && itemOf(id);
      if (!x) continue;
      if (x.slot === 0) { if (x.water > 0) h.water = true; if (x.food > 0) h.food = true; if (x.heal > 0) h.heal = true; if (x.calm > 0 || x.partyCalm > 0) h.calm = true; }
      if (x.slot === 3 && x.damage) h.weapon = true;
      if (id === 'duct_tape') h.tape = true;
      for (const c of x.cures || []) h.cures[c] = true;
    }
    for (const id of Object.values(inv.equip || {})) { const x = id && itemOf(id); if (x && x.slot === 3 && x.damage) h.weapon = true; if (id && !x && String(id).startsWith('?')) h.weapon = h.weapon || null; }
    return h;
  }
  // 選項的特徵（選之前拿來算扣分、選之後記進紀錄，兩邊用同一套）
  // o＝analyze() 的一個選項；env＝{ vitals, has, levelOf(label)→{danger,num} }
  function features(o, env) {
    const g = o.guide || {}, c = o.check || null;
    const p = g.p != null ? g.p : c && c.p != null && !c.special ? c.p : null;
    const pe = p == null ? (g.failure ? 0.5 : 1) : p;
    const exp = re => pe * num(g.success, re) + (1 - pe) * num(g.failure, re);
    const pathKind = g.path ? String(g.path.kind || '') : '';
    const f = {
      p, dHp: r2(exp(RX.hp)), dSan: r2(exp(RX.san)), dFood: r2(exp(RX.food)), dWater: r2(exp(RX.water)),
      fHp: num(g.failure, RX.hp), fSan: num(g.failure, RX.san), fFight: /戰鬥/.test(String(g.failure || '')),
      fight: /戰鬥/.test(pathKind) || /戰鬥/.test(String(g.success || '')),
      rest: /休息/.test(pathKind) || o.pkind === '休息', shop: /商店/.test(pathKind) || o.pkind === '商店',
      atk: o.ctype === 'attack', flee: o.ctype === 'flee',
      kb: (o.hits || []).filter(h => h.score < 0 && !h.dest && !h.avoid && !h.learn && !h.route).reduce((a, h) => a + h.score, 0),
      danger: '', dec: false, stNo: [],
    };
    // 會去哪一層
    const dests = (o.hits || []).filter(h => h.dest).map(h => h.note).join('；') + '；' + [g.success, g.path && g.path.text].filter(Boolean).join('；');
    if (/危險度极高|危險度極高/.test(dests)) f.danger = '極高'; else if (/危險度高/.test(dests)) f.danger = '高';
    f.dec = /小數點層/.test(dests);
    // 會中哪些狀態、身上有沒有藥
    if (C) {
      const has = env && env.has;
      const seen = new Set();
      for (const t of [g.failure, g.success]) for (const m of String(t || '').matchAll(/加([^\s；〕;，,、）)]{2,8})/g)) {
        const cure = C.STATUS_CURE[m[1]];
        if (!cure || seen.has(m[1])) continue;
        seen.add(m[1]);
        if (!has || !has.cures || !has.cures[cure]) f.stNo.push(m[1]);
      }
    }
    return f;
  }
  // 記下一步：res＝analyze() 的結果、i＝選了第幾個
  function makeStep(res, i, env) {
    const o = res.options[i] || {};
    const f = features(o, env);
    const v = env.vitals || {};
    const rd = x => (x == null ? null : Math.round(x * 100) / 100);
    const best = res.best >= 0 ? res.options[res.best] : null;
    return Object.assign(f, {
      t: Date.now(), title: String(o.title || '').slice(0, 24), kind: res.kind, pk: o.pkind || '',
      best: i === res.best, gap: best && best !== o ? r2((best.score || 0) - (o.score || 0)) : 0,
      hasRest: res.options.some((x, k) => k !== i && (x.pkind === '休息' || (x.guide && x.guide.path && /休息/.test(x.guide.path.kind || '')))),
      hasFlee: res.options.some((x, k) => k !== i && x.ctype === 'flee'),
      v: { hp: rd(v.hp), san: rd(v.san), food: rd(v.food), water: rd(v.water) },
      has: (({ water, food, heal, calm, weapon, tape }) => ({ water, food, heal, calm, weapon, tape }))(env.has || haves(null)),
    });
  }
  // 加進這一局的紀錄；順便看上一步之後體力／理智是不是掉很多（＝那一步有壞結果）
  function pushStep(steps, s) {
    const prev = steps[steps.length - 1];
    if (prev && !prev.evt && s.v && prev.v) {
      const dh = prev.v.hp != null && s.v.hp != null ? prev.v.hp - s.v.hp : 0, ds = prev.v.san != null && s.v.san != null ? prev.v.san - s.v.san : 0;
      if (dh >= 0.25 || ds >= 0.25) prev.hurt = { hp: r2(Math.max(0, dh)), san: r2(Math.max(0, ds)) };
    }
    steps.push(s);
    if (steps.length > MAX_STEPS) steps.splice(0, steps.length - MAX_STEPS);
    return steps;
  }
  const matches = s => (C ? C.PATTERNS.map(p => ({ p, st: p.test(s) || 0 })).filter(x => x.st > 0) : []);

  // ---------- 一局結束：回頭看紀錄，修正權重 ----------
  // end＝{ dead, cause, has, coins, left:{id:n}, guess, t }
  function judge(M, steps, end) {
    const occ = {};
    const N = steps.length;
    const blamed = [];
    steps.forEach((s, idx) => {
      const rec = Math.max(0.03, Math.pow(TRACE, N - 1 - idx));
      const ms = matches(s);
      let sb = 0;
      for (const { p, st } of ms) {
        const o = occ[p.id] || (occ[p.id] = { blame: 0, n: 0, hurt: 0 });
        o.n++;
        const fit = end.dead ? (p.ends.includes(end.cause) ? 1 : 0.3) : 0;
        const b = st * rec * (s.hurt ? 1.5 : 1) * fit;
        o.blame += b; sb += b;
        if (s.hurt) o.hurt += st;
      }
      if (ms.length && (sb > 0.02 || s.hurt)) blamed.push({ i: idx + 1, title: s.title || (s.evt === 'broke' ? '武器壞了' : ''), ids: ms.map(x => x.p.id), b: r2(sb), hurt: !!s.hurt });
    });
    if (C) for (const p of C.END_PATTERNS) { const st = p.test(end) || 0; if (st > 0) occ[p.id] = { blame: st, n: 1, hurt: 0 }; }
    const before = {}, delta = {};
    for (const id of Object.keys(M.pat)) M.pat[id].w *= FORGET;
    for (const [id, o] of Object.entries(occ)) {
      const P = pat(M, id);
      before[id] = { w: P.w, seen: P.seen, bad: P.bad };
      let d;
      if (end.dead) { d = LR * Math.min(1, o.blame) * (1 - P.w); if (o.blame > 0.05) P.bad++; }
      else if (o.hurt > 0) d = LR * 0.25 * Math.min(1, o.hurt / 2) * (1 - P.w);   // 沒倒下，但那一步之後掉很多血／理智
      else d = -LR * 0.3 * P.w;                                                   // 做了也沒事：往回調一點
      P.w = clamp(P.w + d, 0, 1); P.seen++;
      delta[id] = r2(d);
    }
    // 會中、又沒藥的狀態：記哪幾種（商店用來挑藥）
    if (end.dead) for (const s of steps.slice(-12)) for (const name of s.stNo || []) M.st[name] = clamp((M.st[name] || 0) * 0.9 + 0.2, 0, 1);
    blamed.sort((a, b) => b.b - a.b);
    return { before, delta, top: blamed.slice(0, 4) };
  }
  function runEnd(M, end, steps) {
    const snap = JSON.stringify({ pat: M.pat, st: M.st });
    M.n = M.n * DECAY + 1; M.total++;
    for (const k of Object.keys(M.deaths)) M.deaths[k] *= DECAY;
    M.alive *= DECAY; M.wbreak *= DECAY;
    for (const it of Object.values(M.items)) { it.buy *= DECAY; it.use *= DECAY; it.left *= DECAY; }
    const cause = end.dead ? (M.deaths[end.cause] != null ? end.cause : 'other') : null;
    if (cause) M.deaths[cause] += 1; else M.alive += 1;
    const left = {};
    for (const [id, n] of Object.entries(end.left || {})) if (n > 0) { item(M, id).left += n; left[id] = n; }
    const ev = Object.assign({ has: haves(null) }, end, { cause, dead: !!cause });
    const j = judge(M, steps || [], ev);
    M.last = { t: end.t || Date.now(), cause, guess: !!end.guess, left, delta: j.delta, top: j.top, snap, steps: (steps || []).slice(-MAX_STEPS), end: { has: ev.has, coins: ev.coins } };
    for (const [id, it] of Object.entries(M.items)) if (it.buy + it.use + it.left < 0.05) delete M.items[id];
    return M;
  }
  // 上一局的結束原因猜錯了：改成 cause（null＝其實沒倒下），權重照新的原因重算
  function fixLast(M, cause) {
    const L = M.last;
    if (!L) return M;
    if (L.cause) M.deaths[L.cause] = Math.max(0, M.deaths[L.cause] - 1); else M.alive = Math.max(0, M.alive - 1);
    if (cause && M.deaths[cause] != null) M.deaths[cause] += 1; else { cause = null; M.alive += 1; }
    if (L.snap) { const s = JSON.parse(L.snap); M.pat = s.pat; M.st = s.st; }
    const j = judge(M, L.steps || [], Object.assign({ has: haves(null) }, L.end || {}, { dead: !!cause, cause }));
    L.cause = cause; L.guess = false; L.delta = j.delta; L.top = j.top;
    return M;
  }
  function bought(M, id, n) { if (id) item(M, id).buy += n || 1; return M; }
  function used(M, id, n) { if (id) item(M, id).use += n || 1; return M; }
  function weaponBroke(M) { M.wbreak += 1; return M; }
  // 你自己點了選項：kinds＝每個選項的種類，chosen＝點了第幾個，best＝小幫手推薦第幾個
  function picked(M, kinds, chosen, best) {
    if (best >= 0) { if (chosen === best) M.picks.follow++; else M.picks.differ++; }
    const seen = new Set(kinds.filter(Boolean));
    if (seen.size < 2) return M;
    for (const k of seen) { const o = M.picks.kinds[k] || (M.picks.kinds[k] = { seen: 0, pick: 0, base: 0 }); o.seen++; o.base += kinds.filter(x => x === k).length / kinds.length; }
    const ck = kinds[chosen];
    if (ck && M.picks.kinds[ck]) M.picks.kinds[ck].pick++;
    return M;
  }

  // 比對前後兩次讀到的背包：{ gained, lost, broke }
  function invDiff(prev, next, isWeapon) {
    const res = { gained: {}, lost: {}, broke: [] };
    if (!prev || !next) return res;
    const cnt = inv => { const c = Object.assign({}, inv.bag || {}); for (const v of Object.values(inv.equip || {})) if (v) c[v] = (c[v] || 0) + 1; return c; };
    const a = cnt(prev), b = cnt(next);
    for (const id of new Set(Object.keys(a).concat(Object.keys(b)))) {
      if (String(id).startsWith('?')) continue;
      const d = (b[id] || 0) - (a[id] || 0);
      if (d > 0) res.gained[id] = d; else if (d < 0) res.lost[id] = -d;
    }
    for (const hand of ['右手', '左手']) {
      const w = prev.equip && prev.equip[hand];
      if (w && isWeapon && isWeapon(w) && next.equip && next.equip[hand] === null && !(b[w] > 0)) { res.broke.push(w); delete res.lost[w]; }
    }
    return res;
  }
  // 這一局怎麼結束的（猜的）
  function guessEnd(samples, text) {
    const s = (samples || []).filter(Boolean).slice(-3);
    const last = s[s.length - 1] || {};
    const low = (k, th) => s.some(x => x[k] != null && x[k] <= th);
    const said = /倒下|失去意識|迷失了|撐不住|死了|斷氣/.test(String(text || ''));
    const hp0 = last.hp != null && last.hp <= 0.15, san0 = last.san != null && last.san <= 0.15;
    if (!hp0 && !san0 && !said) return { dead: false, cause: null };
    if (san0 && !hp0) return { dead: true, cause: 'san' };
    if (low('water', 0.1)) return { dead: true, cause: 'water' };
    if (low('food', 0.1)) return { dead: true, cause: 'food' };
    if (hp0) return { dead: true, cause: 'hp' };
    return { dead: true, cause: 'other' };
  }
  function rates(M) {
    const den = Math.max(MIN_RUNS, M.n);
    const r = {};
    for (const k of Object.keys(M.deaths)) r[k] = Math.min(1, M.deaths[k] / den);
    r.wbreak = Math.min(2, M.wbreak / den);
    r.runs = M.total;
    return r;
  }

  // ---------- 用在推薦上 ----------
  // 商店優先度倍率（0.5～1.7）。x＝物品資料；回傳 { k, why }
  function itemMult(M, id, x, opt) {
    if (!M || !x) return { k: 1 };
    opt = opt || {};
    let g = 0;
    const why = [];
    const add = (pid, gain, label) => { const w = W(M, pid); if (w >= 0.05 && gain) { g += w * gain; why.push(label); } };
    const nameOf = pid => { const p = C && C.PATTERNS.concat(C.END_PATTERNS).find(q => q.id === pid); return p ? p.name : pid; };
    const A = (pid, gain) => add(pid, gain, nameOf(pid));
    if (x.slot === 0) {
      if (x.water > 0) A('thirst', 0.5);
      if (x.food > 0) A('hunger', 0.5);
      if (x.calm > 0 || x.partyCalm > 0) { A('san_empty', 0.4); A('san_gamble', 0.25); }
      if (x.heal > 0) { A('hp_empty', 0.4); A('hp_gamble', 0.2); A('hp_fight', 0.15); }
      A('rich', 0.15);
      // 會治「你常中、又沒藥」的狀態
      let best = 0, bn = '';
      if (C) for (const [name, w] of Object.entries(M.st || {})) if ((x.cures || []).includes(C.STATUS_CURE[name]) && w > best) { best = w; bn = name; }
      if (best >= 0.1) { g += best * W(M, 'status') * 1.2 + best * 0.1; why.push(`常中「${bn}」沒藥`); }
    } else {
      const agi = x.attrBonus && x.attrBonus[1] > 0;
      if (x.fleeBonus || x.initiative || agi) { A('no_flee', 0.4); A('hp_fight', 0.2); }
      if (x.armor) { A('hp_fight', 0.3); A('unarmed', 0.2); }
      if (x.sanityGuard || x.sanityWard || x.terrorGuard || x.maxSanity) A('san_gamble', 0.3);
      if (x.slot === 3 && x.damage) { A('unarmed', 0.5); if (x.durability >= 18) A('tape', 0.25); }
    }
    if (id === 'duct_tape' || opt.isRepair) A('tape', 0.5);
    // 沒有選擇紀錄也能用的底線：最近常因哪一項結束、武器常不常壞（幅度比上面小）
    const r = rates(M);
    const base = (rate, gain, label) => { if (rate >= 0.15) { g += rate * gain; why.push(`常因${label}結束（${Math.round(rate * 100)}%）`); } };
    if (x.slot === 0) {
      if (x.water > 0) base(r.water, 0.35, '口渴');
      if (x.calm > 0 || x.partyCalm > 0) base(r.san, 0.35, '理智歸零');
      if (x.food > 0) base(r.food, 0.35, '飢餓');
      if (x.heal > 0) base(r.hp, 0.25, '體力歸零');
    } else if (x.fleeBonus || x.initiative || x.armor || (x.attrBonus && x.attrBonus[1] > 0)) base(r.hp, 0.3, '體力歸零');
    if ((id === 'duct_tape' || opt.isRepair) && r.wbreak >= 0.2) { g += Math.min(0.3, r.wbreak * 0.25); why.push(`武器常用到壞（每局 ${r.wbreak.toFixed(1)} 把）`); }
    let k = 1 + g;
    // 買了很少用：買越多次越確定，最多打 55 折；幾乎都用掉 → 稍微加
    const it = M.items[id];
    if (it && it.buy >= 2.5) {
      const u = clamp(it.use / it.buy, 0, 1), sure = clamp((it.buy - 2) / 5, 0, 1);
      if (u < 0.4) { k *= 1 - (0.4 - u) / 0.4 * 0.45 * sure; why.push(`買了很少用（買 ${it.buy.toFixed(1)}、用 ${it.use.toFixed(1)}）`); }
      else if (u > 0.85) { k *= 1 + 0.1 * sure; why.push('買了都有用掉'); }
    }
    k = clamp(k, 0.5, 1.7);
    if (Math.abs(k - 1) < 0.04) return { k: 1 };
    return { k: r2(k), why: `📈 ${[...new Set(why)].join('、')}（×${k.toFixed(2)}）` };
  }

  // 選項分數調整：f＝features()、env＝{ vitals, has }。回傳 { adj, why } 或 null
  function optionAdjust(M, f, env) {
    if (!M || !f) return null;
    const v = (env && env.vitals) || {}, has = (env && env.has) || {};
    const lowv = (x, th) => x != null && x <= th;
    const parts = [];
    const add = (pid, a) => { if (Math.abs(a) >= 0.05) parts.push([pid, a]); };
    if (lowv(v.san, 0.6)) add('san_gamble', W(M, 'san_gamble') * 0.6 * Math.min(0, f.dSan));
    if (lowv(v.hp, 0.6) && !f.fight) add('hp_gamble', W(M, 'hp_gamble') * 0.6 * Math.min(0, f.dHp));
    if (f.fight) { add('hp_fight', -W(M, 'hp_fight') * (lowv(v.hp, 0.6) ? 1.2 : 0.3)); if (has.weapon === false) add('unarmed', -W(M, 'unarmed')); }
    if (f.p != null && f.p < 0.4 && (f.fHp < 0 || f.fSan < 0 || f.fFight)) add('low_odds', -W(M, 'low_odds'));
    if (f.danger === '極高') add('danger', -W(M, 'danger') * 1.5); else if (f.danger === '高') add('danger', -W(M, 'danger') * 0.8); else if (f.dec) add('danger', -W(M, 'danger') * 0.6);
    if (f.rest && (lowv(v.hp, 0.5) || lowv(v.san, 0.5))) add('skip_rest', W(M, 'skip_rest'));
    if (f.shop && lowv(v.water, 0.4) && has.water !== true) add('thirst', W(M, 'thirst') * 0.8);
    if (f.shop && lowv(v.food, 0.4) && has.food !== true) add('hunger', W(M, 'hunger') * 0.8);
    if (f.kb < 0) add('kb', W(M, 'kb') * f.kb);
    if (f.stNo && f.stNo.length) add('status', -W(M, 'status') * 0.6);
    if (!parts.length) return null;
    const adj = clamp(parts.reduce((a, x) => a + x[1], 0), -2, 2);
    if (Math.abs(adj) < 0.1) return null;
    const top = parts.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
    const P = C && C.PATTERNS.find(p => p.id === top[0]);
    return { adj: r2(adj), why: `📈 你常這樣出事：${P ? P.name : top[0]}`, ids: parts.map(x => x[0]) };
  }
  // 戰鬥中體力低於多少就逃（原本 35%）：常因「不逃」出事就往上調，最多 60%
  const fleeAt = M => r2(0.35 + W(M, 'no_flee') * 0.25);
  // 全自動用道具的門檻要加多少（%）：常「倒下時回復品還沒用」就提早用，最多 +20
  const useBoost = M => Math.round(W(M, 'hoard') * 20);
  // 你平常愛選／不愛選哪一類：看過 8 次以上才算，最多 ±0.3 分
  function kindAdjust(M, kind) {
    if (!M || !kind) return null;
    const o = M.picks.kinds[kind];
    if (!o || o.seen < 8) return null;
    const adj = clamp((o.pick - o.base) / o.seen * 0.8, -0.3, 0.3);
    if (Math.abs(adj) < 0.08) return null;
    return { adj: r2(adj), why: `👤 你${adj > 0 ? '常選' : '很少選'}「${kind}」（${o.pick}/${o.seen}）` };
  }
  // 失敗模式一覽（給「習慣」頁）：權重高的在前
  function patterns(M) {
    if (!C) return [];
    return C.PATTERNS.concat(C.END_PATTERNS).map(p => Object.assign({ id: p.id, name: p.name, fix: p.fix, src: p.src }, M.pat[p.id] || { w: 0, seen: 0, bad: 0 })).sort((a, b) => b.w - a.w || b.seen - a.seen);
  }

  const api = { create, fix, runEnd, fixLast, bought, used, weaponBroke, picked, invDiff, guessEnd, rates, itemMult, optionAdjust, kindAdjust,
    haves, features, makeStep, pushStep, matches, judge, fleeAt, useBoost, patterns, CAUSES };
  root.HulinLearn = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
