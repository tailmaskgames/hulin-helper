// 本機攻略資料庫（data/guide.json）的查詢：
// 用 OCR 讀到的選項文字（容許錯字）找出目前的事件，把攻略記載的檢定、成功／失敗結果、去向標到每個選項上。
// 資料來源：玩家整理的非官方攻略（github.com/mmmm0005/backrooms-rpg-guide，資料 2026-11-09），
// 用 tools/build_guide.py 轉成繁體並壓縮；遊戲更新後可能不準。
// 純函式（不碰 DOM），擴充功能和 Node 測試共用。
(function (root) {
  'use strict';

  let DB = null;            // { levels, ev, hints, enemies, source }
  let REC = [];             // 可比對的文字：{ k: 清理後文字, type, ev, oi }
  let GRAM = null;          // 二字組 → REC 索引
  let LVNUM = {};           // "0.01" → "level0_01"

  // 只留中日韓字、英數；把 {someone}/{hero} 這類代稱去掉（遊戲裡會換成角色名字）
  const key = s => String(s || '').replace(/\{[a-z]+\}/g, '').replace(/[^㐀-鿿豈-﫿A-Za-z0-9]/g, '');
  function grams(s) {
    const g = [];
    for (let i = 0; i + 1 < s.length; i++) g.push(s.substr(i, 2));
    if (s.length === 1) g.push(s);
    return g;
  }
  // Dice 係數（二字組重疊），對 OCR 錯一兩個字、或名字多出幾個字都還算得出相似
  function dice(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const ga = grams(a), gb = grams(b);
    const m = new Map();
    for (const g of gb) m.set(g, (m.get(g) || 0) + 1);
    let hit = 0;
    for (const g of ga) { const n = m.get(g); if (n) { hit++; m.set(g, n - 1); } }
    return (2 * hit) / (ga.length + gb.length);
  }

  // 逐字相似度（1 − 編輯距離／長度）：OCR 錯一個字時，二字組會一次壞兩組，短句用這個比較準
  function levSim(a, b) {
    if (a.length > 24 || b.length > 24) return 0;
    const m = a.length, n = b.length;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return 1 - prev[n] / Math.max(m, n);
  }
  // 遊戲會在選項後面加上花費「（1 硬幣）」之類
  const clean = t => String(t || '').replace(/[（(][^）)]{0,12}[）)]\s*$/, '');

  // 把一批事件（[[全域編號, 事件]…]）加進比對索引
  function addRec(text, type, ev, oi) {
    const k = key(text);
    if (k.length < 2) return;
    const i = REC.push({ k, type, ev, oi }) - 1;
    for (const g of new Set(grams(k))) {
      let a = GRAM.get(g);
      if (!a) GRAM.set(g, a = []);
      a.push(i);
    }
  }
  function indexEvents(pairs) {
    for (const [i, e] of pairs) {
      DB.ev[i] = e;
      const [, kind, title, sign, path, opts] = e;
      opts.forEach((o, oi) => addRec(o[0], 'opt', i, oi));
      if (kind === '探索入口') addRec(title, 'path', i);
      else if (path) addRec(path, 'path', i);
      if (sign) for (const s of sign.split('；')) addRec(s, 'sign', i);
    }
  }
  let LOADED = null;    // 省記憶體模式：已經載入的樓層（null＝整份都載了）
  function load(db) {
    DB = db; LOADED = null;
    REC = []; GRAM = new Map();
    indexEvents(db.ev.map((e, i) => [i, e]));
    return finishLoad(db);
  }
  // 省記憶體模式：先只載共用的部分（各層通用事件、提示句、樓層表），進到某一層再用 addLevel 補那一層的事件
  function loadLite(common) {
    DB = { source: common.source, levels: common.levels, hints: common.hints, enemies: common.enemies, ev: [] };
    LOADED = new Set(['Common']);
    REC = []; GRAM = new Map();
    indexEvents(common.ev);
    return finishLoad(DB);
  }
  function addLevel(id, pairs) {
    if (!DB || !LOADED || LOADED.has(id)) return 0;
    LOADED.add(id);
    indexEvents(pairs || []);
    return (pairs || []).length;
  }
  function finishLoad(db) {
    db.hints.forEach((h, i) => addRec(h[0], 'hint', i));
    LVNUM = {};
    for (const [gid, v] of Object.entries(db.levels)) {
      const m = String(v[0]).match(/Level\s*([0-9.]+)/i);
      if (m && !(m[1] in LVNUM)) LVNUM[m[1]] = gid;
    }
    return { records: REC.length, events: db.ev.length };
  }
  const evOf = i => (DB && DB.ev[i]) || null;

  // 找最像的幾筆（types 限定種類）
  function search(text, types, min, limit) {
    const k = key(clean(text));
    if (k.length < 2 || !GRAM) return [];
    const cand = new Map();
    const gs = [...new Set(grams(k))];
    for (const g of gs) {
      const a = GRAM.get(g);
      if (!a || a.length > 4000) continue;   // 太常見的二字組（例如「一個」）不拿來找候選
      for (const i of a) cand.set(i, (cand.get(i) || 0) + 1);
    }
    const need = Math.max(1, Math.floor(gs.length * 0.3));
    const out = [];
    for (const [i, n] of cand) {
      if (n < need) continue;
      const r = REC[i];
      if (types && !types.includes(r.type)) continue;
      // 選項常被截斷或多黏了名字：比整句、也比「較短那邊」被包含的程度
      let s = Math.max(dice(k, r.k), levSim(k, r.k));
      if (r.k.length >= 4 && k.includes(r.k)) s = Math.max(s, 0.9);
      if (k.length >= 4 && r.k.includes(k)) s = Math.max(s, 0.85 * Math.min(1, k.length / r.k.length + 0.3));
      if (s >= (min || 0.55)) out.push({ s, r });
    }
    out.sort((a, b) => b.s - a.s);
    return out.slice(0, limit || 30);
  }

  function levelId(levelText) {
    const m = String(levelText || '').match(/Level\s*([0-9]+(?:\s*[.。]\s*[0-9]+)?)/i);
    if (!m) return null;
    const n = m[1].replace(/\s|。/g, (c) => (c === '。' ? '.' : ''));
    return LVNUM[n] || ('level' + n.replace('.', '_'));
  }
  function levelInfo(gid) {
    const v = DB && gid && DB.levels[gid];
    return v ? { id: gid, label: v[0], danger: v[1], tips: v[2], route: v[3] } : null;
  }

  // ---------- 結果文字 → 大略好壞分數 ----------
  // 「隨機：〔A〕 或 〔B〕」取平均；HP、理智、出口進度、物品、戰鬥、負面狀態各給權重
  const BAD_STATUS = /加(感染|疑神疑鬼|失落|作嘔|受傷|出血|失溫|恐慌|飢餓|口渴|發燒|中毒|詛咒|瘋|[^\s；〕]{0,6})/;
  function value(t) {
    if (!t) return 0;
    if (/沒事/.test(t) && t.length < 12) return 0;
    const alts = t.match(/〔[^〔〕]*(?:〔[^〔〕]*〕[^〔〕]*)*〕/g);
    if (/^隨機/.test(t) && alts && alts.length > 1) return alts.reduce((s, a) => s + value(a.slice(1, -1)), 0) / alts.length;
    let v = 0;
    const team = /全隊/.test(t) ? 1.3 : 1;
    const num = (re) => { let s = 0; for (const m of t.matchAll(re)) s += Number(m[1].replace('−', '-')); return s; };
    v += num(/HP\s*([+\-−]\d+)/g) * 1.0 * team;
    v += num(/理智\s*([+\-−]\d+)/g) * 0.8 * team;
    v += num(/出口進度\s*([+\-−]\d+)/g) * 1.5;
    v += num(/幣\s*([+\-−]\d+)/g) * 0.15;
    v += num(/(?:飢餓|口渴)\s*([+\-−]\d+)/g) * 0.3;
    v += num(/經驗\s*([+\-−]\d+)/g) * 1.0;          // 掛機目標：多拿角色經驗
    v += num(/碎片\s*([+\-−]\d+)/g) * 2.0;          // 和記憶碎片
    v += (t.match(/(^|；|〔)(隨機)?得/g) || []).length * 1.0;
    if (/戰鬥/.test(t)) v -= /戰後〔打贏/.test(t) ? 1.5 : 2.5;
    for (const m of t.matchAll(/加([^\s；〕]{2,8})/g)) if (BAD_STATUS.test('加' + m[1])) v -= 1.5;
    v += (t.match(/移除/g) || []).length * 1.0;
    return v;
  }

  // 攻略的檢定寫法「魅 DC13」「每人敏 DC11」「雙人感 DC12」「機率≈60%」→ 成功率
  const STAT1 = { 力: '力量', 敏: '敏捷', 體: '體質', 感: '感知', 智: '智力', 魅: '魅力' };
  function guideCheck(chk, modOf) {
    if (!chk) return { p: 1 };
    let m = chk.match(/機率≈(\d+)%/);
    if (m) return { p: Number(m[1]) / 100, label: chk };
    m = chk.match(/(雙人)?(每人)?([力敏體感智魅]) DC(\d+)/);
    if (!m) return { p: null, label: chk };
    const stat = STAT1[m[3]], dc = Number(m[4]);
    const mod = modOf ? modOf(stat) : null;
    if (mod == null) return { stat, dc, p: null, label: chk };
    let p = Math.min(1, Math.max(0, (21 - (dc - mod)) / 20));
    if (m[2]) p = Math.pow(p, 2.5);           // 每個人都要過：人數不知道，粗估約 2～3 人
    return { stat, dc, mod, p, label: chk, each: !!m[2], duo: !!m[1] };
  }

  // ---------- 對整個畫面 ----------
  // screen：{ kind, options:[{title, detail}], story:[...], levelText }
  function match(screen, opts) {
    if (!DB) return null;
    opts = opts || {};
    const lv = levelId(screen.levelText);
    const res = { level: levelInfo(lv), event: null, options: [], hints: [], conf: 0 };
    const titles = (screen.options || []).map(o => o.title || '');

    // 1) 每個選項找相似的「事件選項」，按事件加總 → 找出目前的事件
    const evScore = new Map();
    const perOpt = titles.map(t => search(t, ['opt'], 0.6, 40));
    perOpt.forEach(list => {
      const seen = new Map();
      for (const { s, r } of list) if (!seen.has(r.ev) || seen.get(r.ev) < s) seen.set(r.ev, s);
      for (const [ev, s] of seen) evScore.set(ev, (evScore.get(ev) || 0) + s);
    });
    const storyKey = key((screen.story || []).slice(-6).join(''));
    let best = null, bestS = 0;
    for (const [ev, s0] of evScore) {
      const e = DB.ev[ev];
      if (!e) continue;
      let s = s0;
      if (lv && e[0] === lv) s += 0.6;
      else if (lv && e[0] !== 'Common' && /^level/.test(e[0])) s -= 0.3;
      if (e[6] && storyKey) {
        const h = key(e[6]).slice(0, 14);
        if (h.length >= 6 && storyKey.includes(h.slice(0, 6))) s += 1.2;
        else s += Math.max(0, dice(h, storyKey.slice(0, 60)) - 0.2);
      }
      // 選項數相近加一點
      s -= Math.abs(e[5].length - titles.length) * 0.05;
      if (s > bestS) { bestS = s; best = ev; }
    }
    const nOpt = titles.filter(Boolean).length;
    // 至少要有兩個選項對得上（只有一個選項時要非常像）
    const hits = best != null ? perOpt.filter(l => l.some(x => x.r.ev === best)).length : 0;
    // 接受條件：兩個以上選項對得上；或只有一個對得上，但在目前樓層（或劇情也對得上）而且夠像；或一句很長又幾乎一字不差
    const top1 = best != null ? Math.max(0, ...perOpt.map(l => Math.max(0, ...l.filter(x => x.r.ev === best).map(x => x.s)))) : 0;
    const onLevel = best != null && lv && DB.ev[best][0] === lv;
    if (best != null && (hits >= 2 || (hits >= 1 && onLevel && top1 >= 0.68) || (hits >= 1 && bestS >= 1.6) ||
        (hits >= 1 && top1 >= 0.95 && perOpt.some(l => l.length && l[0].s >= 0.95 && l[0].r.k.length >= 6 &&
          new Set(l.filter(x => x.s >= 0.95).map(x => baseTitle(DB.ev[x.r.ev][2]))).size <= 2)))) {
      const e = DB.ev[best];
      res.event = { idx: best, level: e[0], kind: e[1], title: baseTitle(e[2]), levelLabel: (levelInfo(e[0]) || {}).label || e[0], extra: e[7] || {} };
      res.conf = Math.min(1, bestS / Math.max(2, nOpt));
    }

    // 2) 逐選項：先對事件本身的選項，再對探索路線（往哪走會遇到什麼）、出口
    titles.forEach((t, i) => {
      const o = { guide: null, path: null };
      if (res.event) {
        const e = DB.ev[res.event.idx];
        let bi = -1, bs = 0;
        e[5].forEach((op, oi) => { const a = key(clean(t)), b = key(op[0]); const s = Math.max(dice(a, b), levSim(a, b)); if (s > bs) { bs = s; bi = oi; } });
        const fromList = perOpt[i].find(x => x.r.ev === res.event.idx);
        if (fromList && fromList.s > bs) { bs = fromList.s; bi = fromList.r.oi; }
        if (bi >= 0 && bs >= 0.5) {
          const op = e[5][bi];
          o.guide = { text: op[0], req: op[1], check: op[2], success: op[3], failure: op[4], extra: op[5], sim: bs };
        }
      }
      if (!o.guide) {
        const ps = search(t, ['path'], 0.62, 20);
        if (ps.length) {
          // 同一句路線文字在很多層都有：優先目前樓層，其次共用；分數相同時，具體事件優先於「探索入口」總表
          const isEntry = x => DB.ev[x.r.ev][1] === '探索入口' && !(DB.ev[x.r.ev][7] || {}).to;
          ps.sort((a, b) => (b.s - a.s) || (isEntry(a) - isEntry(b)));
          const pick = ps.find(x => DB.ev[x.r.ev][0] === lv) || ps.find(x => DB.ev[x.r.ev][0] === 'Common') || ps[0];
          const same = ps.filter(x => !isEntry(x) && x.s >= pick.s - 0.02 && (DB.ev[x.r.ev][0] === DB.ev[pick.r.ev][0] || DB.ev[x.r.ev][0] === 'Common'));
          // 總表（探索入口）列出的可能事件也算進「同樣的路線可能是別的事件」
          const entry = ps.find(x => isEntry(x) && x.s >= pick.s - 0.02 && DB.ev[x.r.ev][0] === DB.ev[pick.r.ev][0]);
          const names = new Set(same.map(x => baseTitle(DB.ev[x.r.ev][2])));
          if (entry) for (const j of (DB.ev[entry.r.ev][7] || {}).ev || []) if (evOf(j)) names.add(baseTitle(DB.ev[j][2]));
          o.path = describePath(pick.r.ev, pick.s, names.size);
        }
      }
      res.options.push(o);
    });

    // 3) 紫色提示句（劇情或選項說明裡）→ 這條路是戰鬥／事件／商店／休息
    const hintSrc = [...(screen.story || []).slice(-8), ...(screen.options || []).map(o => o.detail || '')];
    const seen = new Set();
    for (const line of hintSrc) {
      if (key(line).length < 6) continue;
      const hs = search(line, ['hint', 'sign'], 0.72, 5);
      if (!hs.length) continue;
      const h = hs[0];
      const d = describeHint(h.r);
      if (d && !seen.has(d.text)) { seen.add(d.text); res.hints.push(Object.assign({ line }, d)); }
    }
    return res;
  }

  // 攻略裡同一個事件有「補全／追加選項」等多張卡，標題像「Late…補全 · 鳥籠」「倒退著走的人 · 完整追加選項」
  function baseTitle(t) {
    const parts = String(t).split(' · ').filter(p => !/補全|追加|選項|序號|Late|補錄|截圖/.test(p));
    return (parts[0] || t).trim();
  }

  function describePath(ev, sim, dup) {
    const e = DB.ev[ev];
    const x = e[7] || {};
    const lvl = (levelInfo(e[0]) || {}).label || (e[0] === 'Common' ? '各層通用' : e[0]);
    if (e[1] === '探索入口') {
      if (x.to) return { kind: '出口', text: `出口 → ${x.to}`, short: `出口→${lvShort(x.to)}`, level: lvl, sim };
      const cats = (x.cat || []).filter(c => c !== '共用');
      const evs = (x.ev || []).filter(evOf).map(j => DB.ev[j][2]);
      if ((x.cat || []).includes('共用') && !cats.length) return { kind: '共用', text: '共用路線：看不出會遇到什麼（事件、戰鬥、商店、休息都有可能）', short: '共用路線：事件／戰鬥／商店等', level: lvl, sim };
      return { kind: cats.join('／') || '共用', text: `可能遇到：${cats.join('／') || '不定'}` + (evs.length ? `（${evs.slice(0, 3).join('、')}${evs.length > 3 ? ` 等 ${evs.length} 種` : ''}）` : ''),
        short: `可能：${cats.join('／') || '不定'}` + (evs.length === 1 ? `「${baseTitle(evs[0])}」` : evs.length ? `（${evs.length} 種）` : ''), level: lvl, sim };
    }
    const tag = e[1] === '戰鬥' ? '戰鬥' : e[1] === '休息' ? '休息' : e[1] === '商店' ? '商店' : e[1] === '轉層' || e[1] === '出口' ? '換樓層' : '事件';
    return { kind: tag, text: `通往${tag}「${baseTitle(e[2])}」` + (dup > 1 ? '（同樣的路線文字也可能是別的事件）' : ''), short: `${tag}「${baseTitle(e[2])}」` + (dup > 1 ? '（或別的）' : ''), level: lvl, sim, ev };
  }

  // 「Level 1 · 停車區」→「L1 停車區」
  const lvShort = t => String(t || '').replace(/Level\s*/gi, 'L').replace(/\s*[·・]\s*/g, ' ').trim();
  // 攻略的結果文字縮短（遊戲畫面上的標籤用）：「全隊；HP+2；理智+2」→「全隊 HP+2 理智+2」、「前往 Level 1 · 停車區×3 或 …」→「→L1 停車區×3／…」
  function brief(t) {
    return String(t || '').replace(/\{[a-z]+\}/g, '…').replace(/前往\s*/g, '→').replace(/Level\s*/gi, 'L').replace(/\s*[·・]\s*/g, ' ')
      .replace(/出口進度/g, '出口').replace(/；?後續\d+/g, '').replace(/^隨機：\s*/, '隨機 ').replace(/〔([^〔〕]*)〕/g, '$1')
      .replace(/\s*或\s*/g, '／').replace(/[；;]\s*/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function describeHint(r) {
    if (r.type === 'sign') {
      const e = DB.ev[r.ev];
      const tag = e[1] === '戰鬥' ? '戰鬥' : e[1] === '休息' ? '休息' : e[1] === '商店' ? '商店' : '事件';
      return { kind: tag, text: `提示對應${tag}「${baseTitle(e[2])}」` };
    }
    const h = DB.hints[r.ev];
    const cats = h[1].map(c => c === '普通入口' ? '普通路線' : c);
    let text = `提示類型：${cats.join('／')}`;
    // 省記憶體模式沒載入那個事件時，用拆檔時先記下的事件名稱（h[4]）
    if (h[2].length === 1 && (evOf(h[2][0]) || h[4])) text += `（${evOf(h[2][0]) ? DB.ev[h[2][0]][2] : h[4]}）`;
    return { kind: cats.join('／'), text };
  }

  // 某個事件裡「不需要特殊條件」的選項中，預期結果最好的那個（估計走這條路值不值得）
  function bestOption(ev, modOf) {
    const e = DB && DB.ev[ev];
    if (!e) return null;
    let best = null;
    for (const o of e[5]) {
      if (o[1]) continue;
      const c = guideCheck(o[2], modOf);
      const p = c.p == null ? 0.5 : c.p;
      const v = p * value(o[3]) + (1 - p) * value(o[4]);
      if (!best || v > best.ev) best = { text: o[0], ev: v };
    }
    if (e[1] === '戰鬥') return { text: '戰鬥', ev: -1.5 };
    return best;
  }

  function enemy(name) {
    if (!DB || !name) return null;
    if (DB.enemies[name]) return { name, notes: DB.enemies[name] };
    let best = null, bs = 0;
    for (const n of Object.keys(DB.enemies)) { const s = dice(key(name), key(n)); if (s > bs) { bs = s; best = n; } }
    return bs >= 0.6 ? { name: best, notes: DB.enemies[best] } : null;
  }

  // ---------- 要去的樓層好不好 ----------
  // 「前往 Level 0.01 · 出口？」「前往 Level 1 · 停車區×3 或 Level 2 · 管道夢境×2」→ 平均分數（負＝不想去）
  // 「高」「中高」佔了大部分樓層，只輕扣；真正要避開的是極高、小數點支線和名單上的層
  const DANGER_V = { 极高: -2.0, 極高: -2.0, 高: -0.3, 中高: -0.15, 中: 0, 中低: 0.1, 低: 0.2 };
  const DEFAULT_BAD = ['管道夢境', '恐怖旅館'];
  function destScore(t, o) {
    o = o || {};
    const at = String(t || '').search(/前往|通往/);
    if (at < 0) return null;
    const seg = String(t).slice(at);
    const bad = (Array.isArray(o.badLevels) ? o.badLevels : DEFAULT_BAD).map(x => String(x).trim()).filter(Boolean);
    let tot = 0, ws = 0;
    const list = [];
    for (const m of seg.matchAll(/Level\s*([0-9]+(?:\s*[.。]\s*[0-9]+)?|[!！]|Fun)\s*(?:[·・]\s*([^\s×；〕或，。]+))?\s*(?:[×x]\s*(\d+))?/gi)) {
      const num = m[1].replace(/\s|。/g, c => (c === '。' ? '.' : '')), nm = m[2] || '', w = Number(m[3] || 1);
      const info = levelInfo(/^[!！]$/.test(num) ? 'level_run' : /^fun$/i.test(num) ? 'level_fun' : levelId('Level ' + num));
      const label = info ? info.label : 'Level ' + num + (nm ? ' · ' + nm : '');
      let v = 0;
      const why = [];
      if (info && DANGER_V[info.danger] != null) { v += DANGER_V[info.danger]; if (DANGER_V[info.danger] < 0) why.push('危險度' + info.danger); }
      if (o.avoidDecimal !== false && /\./.test(num)) { v -= 0.8; why.push('小數點層'); }
      else if (/^\d+$/.test(num)) v += 0.3;   // 主線整數層：多走層＝多拿經驗和碎片
      if (bad.some(b => label.includes(b) || nm.includes(b) || b.replace(/^Level\s*/i, '') === num)) { v -= 1.5; why.push('避開清單'); }
      tot += v * w; ws += w;
      list.push({ label, v, why });
    }
    return ws ? { v: tot / ws, list } : null;
  }

  const api = { load, loadLite, addLevel, hasLevel: id => !LOADED || LOADED.has(id), get lite() { return !!LOADED; }, match, search, value, destScore, brief, lvShort, guideCheck, bestOption, levelId, levelInfo, enemy, dice, key, get ready() { return !!DB; }, get source() { return DB && DB.source; } };
  root.HulinGuide = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
