// 販賣機／商店的購買優先度：依「背包＋身上裝備」和合成公式動態算分。
// 規則（使用者指定）：
//  - 打火機、繩子這類「有一個就夠」的工具：沒有時優先度很高，有一個（或同功能的替代品）就歸零。
//  - 膠帶可以修武器，優先度偏高；「黏得很緊的膠帶」沒用。
//  - 合成：杏仁水＋打火機→熱杏仁水；罐頭＋瓶裝水＋打火機→熱湯…… 買了能湊齊配方的東西加分。
//  - 裝備：該部位空著優先度很高；已經有裝備就低很多，除非新的能提升 2 種以上數值。
// 純函式（不碰 DOM），擴充功能和 Node 測試共用。
(function (root) {
  'use strict';

  let DB = null, NAMES = [];
  const SLOT_OF = { 0: null, 1: null, 2: null, 3: ['右手', '左手'], 4: ['頭部'], 5: ['身體'], 6: ['腳部'], 7: ['飾品', '飾品2'],
    8: ['背包'], 9: ['手套'], 10: ['斗篷'], 11: ['腰間'] };
  const EQUIP_ROWS = ['右手', '左手', '頭部', '身體', '腳部', '飾品', '飾品2', '背包', '手套', '斗篷', '腰間'];
  const key = s => String(s || '').replace(/[^㐀-鿿豈-﫿A-Za-z0-9]/g, '');

  function levSim(a, b) {
    if (!a || !b) return 0;
    const m = a.length, n = b.length;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return 1 - prev[n] / Math.max(m, n);
  }

  // 工具組：同一個配方裡可以互相替代的工具（打火機／火把／火鹽…），有其中一個就算有
  let TOOL_GROUP = {}, KEEP_ONE = new Set();
  const CORE_TOOLS = new Set(['rope', 'lighter', 'flashlight', 'multitool']);
  function load(db) {
    DB = db;
    NAMES = Object.entries(db.items).filter(([, x]) => !x.conjured).map(([id, x]) => ({ id, k: key(x.n), n: x.n }));
    // 「有一個就夠」：配方裡當工具用的工具類物品（武器、膠帶、破布這種會消耗的材料不算）
    TOOL_GROUP = {}; KEEP_ONE = new Set(['rope', 'lighter', 'flashlight', 'multitool']);
    const isTool = id => db.items[id] && db.items[id].slot === 1 && !['duct_tape', 'rag'].includes(id);
    for (const r of db.recipes) for (const alts of r.tools) for (const [id] of alts) if (isTool(id)) KEEP_ONE.add(id);
    for (const r of db.recipes) for (const alts of r.tools) {
      const ids = alts.map(a => a[0]).filter(id => KEEP_ONE.has(id));
      for (const id of ids) {
        const g = TOOL_GROUP[id] || (TOOL_GROUP[id] = new Set([id]));
        for (const o of ids) g.add(o);
      }
    }
    // 繩子：有的配方當工具、有的當材料（木筏、長弓），一樣「有一條就夠」
    (TOOL_GROUP.rope || (TOOL_GROUP.rope = new Set(['rope']))).add('cave_silk');
    return { items: NAMES.length, recipes: db.recipes.length };
  }

  // OCR 名稱 → 物品 id（容許錯一兩個字；去掉「×2」「（1 硬幣）」這類尾巴）
  // hint：卡片／物品列的說明文字（「體力 +3、治好…」「防禦 +2、感知 -1」），名稱讀錯時用效果分辨（繹帶→繃帶不是膠帶）
  const HINT_FIELDS = [[/體力\s*\+\s*(\d+)/, 'heal'], [/理智\s*\+\s*(\d+)/, 'calm'], [/口渴\s*\+\s*(\d+)/, 'water'], [/飢餓\s*\+\s*(\d+)/, 'food'],
    [/防[禦御禁]\s*\+\s*(\d+)/, 'armor'], [/傷害\s*(\d+)/, 'damage'], [/耐久\s*(\d+)/, 'durability']];
  function hintScore(x, hint) {
    if (!hint || !x) return 0;
    let sc = 0;
    for (const [re, f] of HINT_FIELDS) {
      const m = hint.match(re);
      if (!m) continue;
      if (x[f] === Number(m[1])) sc += 0.15; else if (x[f]) sc += 0.08; else sc -= 0.05;
    }
    if (/治好/.test(hint) && x.cures) sc += 0.08;
    if (/一份\s*\d+\s*發/.test(hint) && x.slot === 2) sc += 0.15;
    return Math.max(-0.1, Math.min(0.3, sc));
  }
  // 幾樣重要道具的說明文字特徵（名稱 OCR 讀錯時靠說明認出來）
  const DESC_KEYS = [[/公.長|垂降|綁在手腕|很結實|可以.、可以拉|手腕和武器/, 'rope'], [/火光|把水煮開|點火/, 'lighter'], [/修理電器|拆解機關|生鏽的螺絲/, 'multitool'],
    [/照亮|手電/, 'flashlight']];
  function findItem(text, min, hint) {
    if (!DB) return null;
    const k = key(String(text || '').replace(/[（(][^）)]*[）)]/g, '').replace(/[x×X]\s*\d+\s*$/, ''));
    let best = null, bs = 0;
    for (const it of k.length < 2 ? [] : NAMES) {
      if (Math.abs(it.k.length - k.length) > 3 && !k.startsWith(it.k)) continue;
      let s = levSim(k, it.k);
      if (it.k.length >= 2 && k.startsWith(it.k)) s = Math.max(s, 0.75 + 0.25 * it.k.length / k.length);
      // 說明文字的數值吻合：名稱像一點就加分；名稱只對一個字（0.3）時要數值吻合得很明確才算
      if (hint && s >= 0.3) { const hs = hintScore(DB.items[it.id], hint); if (s >= 0.4 || hs >= 0.2) s += hs; }
      if (hint && s >= 0.3 && DESC_KEYS.some(([re, id]) => id === it.id && re.test(hint))) s += 0.5;
      if (s > bs || (s === bs && best && it.k.length > best.k.length)) { bs = s; best = it; }
    }
    if (best && bs >= (min || 0.6)) return { id: best.id, name: best.n, sim: bs };
    // 名稱完全讀不出來：說明文字有明顯特徵的道具還是認得出來
    const dk = hint && DESC_KEYS.find(([re, id]) => DB.items[id] && re.test(hint));
    if (dk) return { id: dk[1], name: DB.items[dk[1]].n, sim: 0.6 };
    return hint ? matchByEffect(hint) : null;
  }
  // 消耗品：用「體力 +3、治好「扭傷」「出血」」這種效果反查（體力／理智數值＋治好幾種狀態），只有唯一一個吻合才算
  function matchByEffect(hint) {
    const num = re => { const m = hint.match(re); return m ? Number(m[1]) : null; };
    const heal = num(/體力\s*\+\s*(\d+)/), calm = num(/理智\s*\+\s*(\d+)/);
    if (heal == null && calm == null) return null;
    // 「扭傷」『「出血」：OCR 常把括號讀成兩個，算「括號包住的詞」有幾個
    const ci = hint.indexOf('治好');
    const cures = ci < 0 ? 0 : (hint.slice(ci).match(/[「『]+[^「『」』\s]{1,6}[」』]+/g) || []).length;
    const more = /等\s*$/.test(hint.trim()) || /」\s*等/.test(hint);
    const hits = Object.entries(DB.items).filter(([, x]) => x.slot === 0 && !x.conjured && !x.personal &&
      (x.heal || null) === heal && (x.calm || null) === calm &&
      (cures ? (more ? (x.cures || []).length >= cures : (x.cures || []).length === cures) : !(x.cures || []).length));
    return hits.length === 1 ? { id: hits[0][0], name: hits[0][1].n, sim: 0.55 } : null;
  }

  // ---------- 背包畫面 → 背包狀態 ----------
  // lines：右側清單的 OCR 行（可以是裝備區和捲到下面的物品區合在一起）
  // 左邊被切掉時只剩一個字（「包]破舊的小背包」）也算
  const SLOT_RE = /^[\[［【(（|「『]?\s*([㐀-鿿]{1,2})\s*[\]］】)）|」』]\s*(.*)$/;
  // 欄位類型（背包、頭部…）前面要有空白：「登山背包」「破舊的小背包」這種名字本身就以「背包」結尾，不是「名稱＋類型」
  const TYPE_WORDS = /(消耗品|工具|道具|武器|彈藥|鑰匙|紙條|裝備)\s*$|\s(頭部|身體|腳部|飾品|背包|手套|斗篷|腰間)\s*$/;
  function parseInventory(lines) {
    const inv = { equip: {}, bag: {}, coins: null, used: null, cap: null, seen: false };
    let rowIdx = 0;
    for (let li = 0; li < lines.length; li++) {
      const raw = lines[li];
      // 有裝備的那一列前面有「?」圖示，OCR 會讀成「? [右手] …」「5 [右手] …」
      const t = String(raw.text || raw).trim().replace(/^.{0,3}?\s*(?=[\[［【][㐀-鿿]{2}[\]］】」』]|[㐀-鿿][\]］】])/, '');
      let m;
      if ((m = t.match(/(\d+)\s*\/\s*(\d+)\s*格/))) { inv.used = Number(m[1]); inv.cap = Number(m[2]); inv.seen = true; }
      if ((m = t.match(/硬幣\s*(\d+)/))) inv.coins = Number(m[1]);
      if ((m = t.match(SLOT_RE))) {
        // 欄位名稱常錯一個字（腳部→從部、腰間→其間），對不上就用固定順序
        const one = m[1].length === 1 ? EQUIP_ROWS.find(s => s[1] === m[1] && EQUIP_ROWS.indexOf(s) >= rowIdx) : null;
        let slot = one || EQUIP_ROWS.find(s => s.slice(0, 2) === m[1]) ||
          EQUIP_ROWS.find(s => levSim(s.slice(0, 2), m[1]) >= 0.5 && EQUIP_ROWS.indexOf(s) >= rowIdx) || EQUIP_ROWS[rowIdx];
        if (slot === '飾品' && '飾品' in inv.equip) slot = '飾品2';
        rowIdx = Math.min(EQUIP_ROWS.length - 1, EQUIP_ROWS.indexOf(slot) + 1);
        const v = m[2].trim();
        inv.seen = true;
        // 空欄位顯示「—」，常讀成「–」「?–」「一」
        if (!v || /^[?？\s]*[一—\-－–~_.。]*$/.test(v) || /^空手/.test(v)) { inv.equip[slot] = null; continue; }
        // 下一行是這件裝備的說明（數值），拿來幫忙認名稱
        const nx = lines[li + 1] ? String(lines[li + 1].text || lines[li + 1]) : '';
        const it = findItem(v.split(/[（(]/)[0], 0.5, SLOT_RE.test(nx.trim()) ? '' : nx);
        inv.equip[slot] = it ? it.id : '?' + v.slice(0, 8);
        continue;
      }
      // 物品列：「繃帶 消耗品」「杏仁水 ×2 消耗品」
      const tm = t.replace(/^[?？\s'"“”‘’|]+/, '');
      if (TYPE_WORDS.test(tm) || /^[㐀-鿿]{2,10}\s{1,}(消耗品|工具|道具|武器)/.test(tm)) {
        const name = tm.split(/\s+/)[0];
        const it = findItem(name, name.length <= 2 ? 0.5 : 0.55);
        if (it) {
          const n = Number((tm.match(/[x×X]\s*(\d+)/) || [])[1] || 1);
          inv.bag[it.id] = (inv.bag[it.id] || 0) + n;
        }
      }
    }
    return inv;
  }

  // ---------- 優先度 ----------
  const it = id => (DB && DB.items[id]) || null;
  function ownedCount(inv, id) {
    let n = (inv.bag && inv.bag[id]) || 0;
    for (const v of Object.values(inv.equip || {})) if (v === id) n++;
    return n;
  }
  const ownsAny = (inv, ids) => [...ids].some(id => ownedCount(inv, id) > 0);

  function consumableValue(x) {
    return (x.heal || 0) * 1.0 + (x.calm || 0) * 1.0 + ((x.food || 0) + (x.water || 0)) * 0.3 +
      (x.cures ? x.cures.length * 0.3 : 0) + (x.maxHp || 0) * 0.5 + (x.partyCalm || 0) * 1.5 + (x.energy || 0) * 0.3;
  }
  // 裝備的「數值種類」：拿來比較「能提升幾種數值」
  function equipStats(x) {
    const s = {};
    if (!x) return s;
    if (x.damage) s.傷害 = Math.max(x.damage, x.damageTwoHanded || 0);
    if (x.armor) s.護甲 = x.armor;
    if (x.attrBonus) x.attrBonus.forEach((v, i) => { if (v > 0) s[['力量', '敏捷', '體質', '感知', '智力', '魅力'][i]] = v; });
    for (const [k, l] of [['initiative', '先攻'], ['fleeBonus', '逃跑'], ['hintBonus', '線索'], ['sanityGuard', '理智保護'],
      ['sanityWard', '理智防護'], ['terrorGuard', '恐懼防護'], ['maxHp', 'HP 上限'], ['maxSanity', '理智上限'], ['capacity', '背包格數'],
      ['accuracy', '命中'], ['restCalm', '休息回理智'], ['qteBonus', '反應'], ['hazardBonus', '危險檢定']]) if (x[k] > 0) s[l] = x[k];
    if (x.warm) s.保暖 = 1;
    if (x.light) s.照明 = 1;
    if (x.prevents && x.prevents.length) s.防狀態 = x.prevents.length;
    if (x.durability) s.耐久 = x.durability;
    return s;
  }

  // 目前（會拿來用）的武器：手上和背包裡（剛買的武器會先放背包）傷害最高的，同傷害挑耐久高的
  function curWeapon(inv) {
    const hand = ['右手', '左手'].map(s => inv.equip && inv.equip[s]).filter(w => w && it(w) && it(w).damage);
    const bag = Object.keys(inv.bag || {}).filter(b => inv.bag[b] > 0 && it(b) && it(b).slot === 3 && it(b).damage);
    const dur = w => it(w).durability || 99;
    return hand.concat(bag).sort((a, b) => (it(b).damage - it(a).damage) || (dur(b) - dur(a)))[0] || null;
  }
  // 耐久係數：耐久 20 左右算標準（1）；長木棍 9 這種很快就壞，修它、強化它都不划算
  // 沒有耐久的武器（槍、弓）回傳 null
  function durFactor(w) {
    const d = w && it(w) && it(w).durability;
    return d ? Math.max(0.35, Math.min(1.2, d / 20)) : null;
  }
  const isRanged = w => !!(w && it(w) && it(w).ammo);
  // 強化／修理道具對目前武器值多少（倍率）
  function modValue(md, w) {
    if (!w) return { k: 1 };
    const n = it(w).n;
    if (md.melee && isRanged(w)) return { k: 0.15, why: `「${n}」是遠程武器，用不到` };
    if (md.ranged && !isRanged(w)) return { k: 0.15, why: `「${n}」是近戰武器，用不到` };
    const k = durFactor(w);
    if (md.repair) return k ? { k, why: it(w).durability <= 10 ? `「${n}」耐久只有 ${it(w).durability}，修它不太划算` : '' } : { k: 0.15, why: `「${n}」不會壞，不用修` };
    if (k && it(w).durability <= 10) return { k, why: `「${n}」耐久只有 ${it(w).durability}，很快就壞，強化它不太划算` };
    return { k: k || 1 };
  }

  // 單一物品「本身」的價值（不含合成加成）
  function baseScore(inv, id, ctx) {
    const x = it(id);
    if (!x) return { score: 0, why: ['資料庫沒有這個物品'] };
    const why = [];
    const name = x.n;
    if (x.personal || x.locked || x.conjured) return { score: 0, why: ['角色專屬／特殊物品'] };
    if (ctx.rules) for (const r of ctx.rules) if (name.includes(r.k)) return { score: r.score, why: [r.note] };
    const owned = ownedCount(inv, id);
    // 膠帶：修武器
    if (id === 'duct_tape') {
      const w = curWeapon(inv), k = durFactor(w);
      const sc = (k ? Math.max(2.5, 6 * k) : 3) * Math.pow(0.5, owned);
      why.push(k ? `可以修「${it(w).n}」（耐久 +6）` : '可以修武器、也是很多配方的材料');
      if (k && it(w).durability <= 10) why.push(`「${it(w).n}」耐久只有 ${it(w).durability}，修它不太划算`);
      if (owned) why.push(`已經有 ${owned} 個`);
      return { score: sc, why };
    }
    // 工具：有一個（或同功能替代品）就夠
    if (KEEP_ONE.has(id)) {
      const group = TOOL_GROUP[id] || new Set([id]);
      if (ownsAny(inv, group)) return { score: 0, why: [`已經有${[...group].filter(g => ownedCount(inv, g)).map(g => it(g) ? it(g).n : g).join('／')}，不用再買`] };
      // 只算「這樣東西本身」出現的配方（不算同組替代品），常用工具（打火機、繩子、手電筒、多用途工具組）才給高分
      const uses = DB.recipes.filter(r => r.tools.concat(r.in).some(a => a.some(([i]) => i === id))).length;
      let sc = (id === 'lighter' || id === 'rope') ? 8 : CORE_TOOLS.has(id) ? 5 + Math.min(2, uses * 0.3) : 1.5 + Math.min(2, uses * 0.5);
      why.push(`還沒有${name}（合成會用到，${uses} 個配方）`);
      const md = DB.mods.find(m => m.item === id);
      if (md) {
        const w = curWeapon(inv), mv = modValue(md, w);
        if (w) { sc = Math.max(sc, 3.5 * mv.k); why.push(`可以強化「${it(w).n}」：${md.name}`); if (mv.why) why.push(mv.why); }
        else why.push(`武器強化：${md.name}（目前沒有武器）`);
      }
      return { score: sc, why };
    }
    const mod = DB.mods.find(m => m.item === id);
    if (mod) {
      const w = curWeapon(inv);
      if (!w) return { score: 0.5, why: ['武器強化材料（目前沒有武器）'] };
      const mv = modValue(mod, w);
      return { score: Math.max(0.3, 3 * mv.k) * Math.pow(0.5, owned), why: [`武器強化／修理：${mod.name}`].concat(mv.why ? [mv.why] : []) };
    }
    if (x.slot === 0) {
      // 消耗品：有 1 個打 5 折、2 個剩 1/4……（不然全自動會一直買同一樣）
      const v = consumableValue(x) * Math.pow(0.5, owned);
      if (owned) why.push(`已經有 ${owned} 個`);
      const parts = [];
      if (x.heal) parts.push(`體力+${x.heal}`); if (x.calm) parts.push(`理智+${x.calm}`);
      if (x.food) parts.push(`飢餓+${x.food}`); if (x.water) parts.push(`口渴+${x.water}`);
      if (x.cures) parts.push(`治 ${x.cures.length} 種狀態`);
      if (parts.length) why.unshift(parts.join('、'));
      return { score: Math.min(8, v), why };
    }
    if (x.slot === 2) {
      const gun = Object.values(inv.equip || {}).concat(Object.keys(inv.bag || {})).find(w => w && it(w) && it(w).ammo === id);
      return { score: gun ? 4 * Math.pow(0.7, owned) : 0, why: [gun ? `「${it(gun).n}」的彈藥` : '沒有用得到這種彈藥的武器'] };
    }
    const slots = SLOT_OF[x.slot];
    if (slots) {
      const st = equipStats(x);
      const nStat = Object.keys(st).length;
      // 背包裡已經有同部位的（還沒穿）也算有
      const spare = Object.keys(inv.bag || {}).some(b => it(b) && it(b).slot === x.slot && inv.bag[b] > 0);
      const cur = slots.map(s => inv.equip ? inv.equip[s] : undefined);
      const known = cur.some(v => v !== undefined);
      const empty = slots.find(s => inv.equip && inv.equip[s] === null);
      if (x.slot === 3) {
        // 武器：兩手空空最優先；有武器時要明顯比較強
        // 背包裡還沒拿出來的武器也算（買了會先放背包）
        const bagWeapons = Object.keys(inv.bag || {}).filter(b => inv.bag[b] > 0 && it(b) && it(b).slot === 3);
        // 名稱沒認出來的武器（「?…」）當成普通武器（傷害 3）
        const best = Math.max(0, ...cur.filter(Boolean).concat(bagWeapons).map(w => it(w) ? Math.max(it(w).damage || 0, it(w).damageTwoHanded || 0) : 3));
        const dmg = st.傷害 || 0;
        // 耐久太低的武器本身也扣一點（長木棍 9 → ×0.86；耐久 28 → ×1.1）
        const dk = x.durability ? Math.max(0.8, Math.min(1.1, 0.75 + x.durability / 80)) : 1;
        const r0 = (() => {
        if (!known) return { score: 3 + dmg * 0.3, why: ['還沒讀到身上的武器'] };
        if (best === 0 && !spare) return { score: 7 + Math.min(3, dmg * 0.5), why: [`空手 → 傷害 ${dmg}`] };
        if (dmg >= best + 2) return { score: 4 + (dmg - best) * 0.3, why: [`比目前武器強（傷害 ${best} → ${dmg}）`] };
        // 目前的武器很快就壞（長木棍這種）：傷害不輸它、又耐用很多的也算升級
        const curW = curWeapon(inv);
        const cd = Math.max(0, ...cur.filter(Boolean).concat(bagWeapons).filter(w => it(w)).map(w => it(w).durability || 99));
        if (curW && cd && cd <= 10 && x.durability >= 18 && dmg >= best) return { score: 3.5 + (dmg - best) * 0.3, why: [`比「${it(curW).n}」耐用很多（耐久 ${cd} → ${x.durability}）`] };
        return { score: 0.5, why: [`已經有武器（傷害 ${best}）`] };
        })();
        r0.score *= dk;
        if (x.durability <= 10) r0.why.push(`耐久只有 ${x.durability}，很快就壞`);
        return r0;
      }
      const statTxt = Object.entries(st).map(([k, v]) => `${k}${v > 1 ? '+' + v : ''}`).join('、') || '沒有數值';
      if (!known) return { score: 3 + nStat * 0.4, why: ['還沒讀到身上的裝備', statTxt] };
      if (empty && !spare) return { score: 6 + Math.min(3, nStat * 0.7), why: [`「${empty.replace('2', '')}」欄空著`, statTxt] };
      // 已經有裝備：新的要在 2 種以上數值比較好才值得
      const curId = cur.filter(Boolean)[0] || Object.keys(inv.bag || {}).find(b => inv.bag[b] > 0 && it(b) && it(b).slot === x.slot);
      if (curId && !it(curId)) return { score: 1, why: [`「${slots[0]}」已經有裝備（名稱沒認出來）`] };
      const cs = equipStats(it(curId));
      const better = Object.keys(st).filter(k => st[k] > (cs[k] || 0));
      if (better.length >= 2) return { score: 3.5 + better.length * 0.5, why: [`比「${it(curId) ? it(curId).n : '目前的'}」多 ${better.length} 種數值：${better.join('、')}`] };
      return { score: 0.5, why: [`已經有「${it(curId) ? it(curId).n : '裝備'}」，只多 ${better.length} 種數值`] };
    }
    // 其他工具／材料：看是不是配方材料
    return { score: 1, why: ['用途不明顯'] };
  }

  // ---------- 流派 ----------
  // solo＝單人求生（保命、逃跑、回復）、support＝多人輔助（全隊回復、治狀態、魅力／智力／感知）、combat＝戰鬥（武器、護甲、修武器）
  const BUILDS = {
    solo: { name: '單人求生', stats: ['敏捷', '感知', '智力', '魅力', '體質', '力量'] },
    support: { name: '多人輔助', stats: ['魅力', '感知', '智力', '敏捷', '體質', '力量'] },
    combat: { name: '戰鬥', stats: ['力量', '敏捷', '體質', '感知', '智力', '魅力'] },
    // 玩法模式用的配點順序
    flee: { name: '逃跑避戰', stats: ['敏捷', '感知', '力量', '體質', '智力', '魅力'] },
    fight: { name: '戰鬥', stats: ['力量', '敏捷', '體質', '感知', '智力', '魅力'] },
  };
  // 玩法模式 → 商店倍率：逃跑避戰＝逃跑／先攻／敏捷／感知的東西；戰鬥＝武器、傷害、命中、護甲、力量／敏捷／體質
  function styleMult(id, style) {
    const x = it(id);
    if (!x || !style || style === 'balance') return { k: 1 };
    const bonus = x.attrBonus ? ATTR.filter((a, i) => x.attrBonus[i] > 0) : [];
    if (style === 'flee') {
      if (x.fleeBonus || x.initiative) return { k: 1.6, why: '逃跑避戰：逃跑／先攻' };
      if (bonus.some(a => a === '敏捷' || a === '感知')) return { k: 1.45, why: `逃跑避戰：加${bonus.filter(a => a === '敏捷' || a === '感知').join('、')}` };
      if (x.slot === 0 && (x.heal || x.calm)) return { k: 1.15, why: '逃跑避戰：回復' };
      if (x.slot === 3 || x.combatDamage) return { k: 0.7, why: '逃跑避戰：不打架' };
    }
    if (style === 'fight') {
      if (x.slot === 3 || x.combatDamage || x.accuracy) return { k: 1.5, why: '戰鬥模式：武器／傷害' };
      if (x.armor) return { k: 1.35, why: '戰鬥模式：護甲' };
      if (id === 'duct_tape' || DB.mods.some(m => m.item === id)) return { k: 1.35, why: '戰鬥模式：修／強化武器' };
      if (bonus.some(a => ['力量', '敏捷', '體質'].includes(a))) return { k: 1.35, why: `戰鬥模式：加${bonus.filter(a => ['力量', '敏捷', '體質'].includes(a)).join('、')}` };
      if (x.fleeBonus && !x.armor) return { k: 0.85 };
    }
    return { k: 1 };
  }
  const ATTR = ['力量', '敏捷', '體質', '感知', '智力', '魅力'];
  function buildMult(id, build) {
    const x = it(id);
    if (!x || !BUILDS[build]) return { k: 1 };
    const bonus = x.attrBonus ? ATTR.filter((a, i) => x.attrBonus[i] > 0) : [];
    const main = BUILDS[build].stats.slice(0, 3);
    const hit = bonus.filter(a => main.includes(a));
    if (build === 'solo') {
      if (x.slot === 0 && (x.heal || x.calm || x.cures)) return { k: 1.15, why: '單人求生：回復／治狀態' };
      if (x.fleeBonus || x.initiative || x.armor || x.sanityGuard || x.terrorGuard) return { k: 1.25, why: '單人求生：逃跑／先攻／防護' };
      if (hit.length) return { k: 1.2, why: `單人求生：加${hit.join('、')}` };
      if (x.slot === 3) return { k: 0.9 };
    }
    if (build === 'support') {
      if (x.partyCalm) return { k: 1.8, why: '多人輔助：全隊回理智' };
      if (x.slot === 0 && (x.cures || x.heal)) return { k: 1.2, why: '多人輔助：可以拿來治隊友' };
      if (x.hintBonus) return { k: 1.25, why: '多人輔助：線索' };
      if (hit.length) return { k: 1.25, why: `多人輔助：加${hit.join('、')}` };
      if (x.slot === 3) return { k: 0.85 };
    }
    if (build === 'combat') {
      if (x.slot === 3 || x.combatDamage || x.accuracy) return { k: 1.35, why: '戰鬥：武器／傷害' };
      if (x.armor) return { k: 1.25, why: '戰鬥：護甲' };
      if (id === 'duct_tape' || DB.mods.some(m => m.item === id)) return { k: 1.25, why: '戰鬥：修／強化武器' };
      if (hit.length) return { k: 1.2, why: `戰鬥：加${hit.join('、')}` };
      if (x.slot === 0 && x.calm && !x.heal) return { k: 0.9 };
    }
    return { k: 1 };
  }

  // 角色屬性 → 武器權重：武器用哪個屬性攻擊（attackAttr，沒寫就是力量），角色那項越高、武器越加分
  // attrs：{力量: 2, 敏捷: -1, ...}（屬性修正值，讀不到的項目可以沒有）
  function attrMult(id, attrs) {
    const x = it(id);
    if (!x || x.slot !== 3 || !attrs) return { k: 1 };
    const a = ATTR[x.attackAttr || 0];
    const vals = ATTR.map(k => attrs[k]).filter(v => typeof v === 'number' && !isNaN(v));
    const v = attrs[a];
    if (typeof v !== 'number' || isNaN(v) || vals.length < 3) return { k: 1 };
    const mean = vals.reduce((p, q) => p + q, 0) / vals.length;
    const k = Math.max(0.7, Math.min(1.45, 1 + (v - mean) * 0.15));
    if (Math.abs(k - 1) < 0.05) return { k: 1 };
    return { k, why: k > 1 ? `用${a}攻擊，你的${a}高（${v >= 0 ? '+' : ''}${v}）` : `用${a}攻擊，你的${a}偏低（${v >= 0 ? '+' : ''}${v}）` };
  }

  // 合成加成：買了之後能湊齊（或只差一樣）的配方
  function craftBonus(inv, id, shopIds) {
    let best = null;
    const have = i => ownedCount(inv, i) > 0;
    for (const r of DB.recipes) {
      const slots = r.in.concat(r.tools);
      if (!slots.some(a => a.some(([i]) => i === id))) continue;
      const out = it(r.out);
      if (!out || out.personal) continue;
      let missing = 0, missingBuyable = 0, usedSelf = false, selfNeed = 1;
      for (const a of slots) {
        if (!usedSelf && a.some(([i]) => i === id)) { usedSelf = true; selfNeed = (a.find(([i]) => i === id) || [])[1] || 1; continue; }
        if (a.some(([i, n]) => (inv.bag && inv.bag[i] || 0) >= n || (n === 1 && have(i)))) continue;
        missing++;
        if (a.some(([i]) => shopIds.has(i))) missingBuyable++;
      }
      if (missing > 1 || (missing === 1 && !missingBuyable)) continue;   // 差的那樣這台也買得到才算
      const v = out.slot === 0 ? consumableValue(out) : 3 + Object.keys(equipStats(out)).length * 0.5;
      let bonus = missing === 0 ? v * 0.6 : (missingBuyable ? v * 0.3 : v * 0.15);
      // 身上已經有夠做這個配方的量（例如已經有杏仁水，配打火機就能做熱杏仁水）：再買一個的合成價值低很多
      const extra = Math.floor(ownedCount(inv, id) / selfNeed);
      if (extra > 0) bonus *= Math.pow(0.3, extra);
      const what = slots.map(a => a.map(([i]) => it(i) ? it(i).n : i).join('或')).join('＋');
      if (!best || bonus > best.bonus) best = { bonus, why: missing === 0 ? `可以合成「${out.n}」（${what}）` : `再買另一樣就能合成「${out.n}」（${what}）` };
    }
    return best;
  }

  // shop：[{name, id?, price, canBuy, x, y}]；inv：parseInventory 的結果（可以是空的）
  function rank(inv, shop, opts) {
    opts = opts || {};
    inv = inv || { equip: {}, bag: {} };
    const ctx = { rules: [{ k: '黏得很緊', score: 0, note: '黏得很緊的膠帶撕不下來，沒用' }].concat(opts.rules || []) };
    const shopIds = new Set(shop.map(s => s.id || (findItem(s.name) || {}).id).filter(Boolean));
    return shop.map(s => {
      const rule = ctx.rules.find(r => key(s.name).includes(key(r.k)));
      if (rule) return Object.assign({}, s, { item: s.name, score: rule.score, why: [rule.note] });
      const f = s.id ? { id: s.id, name: it(s.id) ? it(s.id).n : s.name } : findItem(s.name);
      if (!f) return Object.assign({}, s, { score: 0, why: ['認不出這個物品'] });
      const b = baseScore(inv, f.id, ctx);
      let score = b.score;
      const why = b.why.slice();
      // 玩法模式不是均衡時，用模式的倍率取代流派的倍率（兩個一起乘會加太多）
      if (score > 0 && opts.playstyle && opts.playstyle !== 'balance') {
        const m = styleMult(f.id, opts.playstyle);
        if (m.k !== 1) { score *= m.k; if (m.why) why.push(m.why); }
      } else if (score > 0 && opts.build) {
        const m = buildMult(f.id, opts.build);
        if (m.k !== 1) { score *= m.k; if (m.why) why.push(m.why); }
      }
      if (score > 0 && opts.attrs) {
        const m = attrMult(f.id, opts.attrs);
        if (m.k !== 1) { score *= m.k; if (m.why) why.push(m.why); }
      }
      // 習慣學習（lib/learn.js）：常因口渴／理智結束、買了很少用、武器常壞 → 慢慢調整
      if (score > 0 && opts.learn) {
        const m = opts.learn(f.id, it(f.id), { isRepair: DB.mods.some(md => md.item === f.id && md.repair) });
        if (m && m.k !== 1) { score *= m.k; if (m.why) why.push(m.why); }
      }
      const blocked = (KEEP_ONE.has(f.id) && score === 0) || /專屬|沒用/.test(why.join(''));
      if (!blocked) {
        const c = craftBonus(inv, f.id, shopIds);
        if (c && c.bonus > 0.3) { score += c.bonus; why.push(c.why); }
      }
      return Object.assign({}, s, { id: f.id, item: f.name, score: Math.round(score * 10) / 10, why });
    }).sort((a, b) => b.score - a.score);
  }

  // 要買哪些：分數 ≥ 門檻、買得起、背包有空位；同一樣東西買了之後重算（第二個打火機就歸零）
  function plan(inv, shop, opts) {
    opts = opts || {};
    const min = opts.min != null ? opts.min : 3;
    const state = JSON.parse(JSON.stringify(inv || { equip: {}, bag: {} }));
    state.bag = state.bag || {}; state.equip = state.equip || {};
    let coins = state.coins != null ? state.coins : (opts.coins != null ? opts.coins : Infinity);
    let free = state.cap != null && state.used != null ? state.cap - state.used : Infinity;
    const picks = [];
    for (let k = 0; k < (opts.max || 6); k++) {
      const r = rank(state, shop.filter(s => s.canBuy !== false), opts).filter(x => x.score >= min && (x.price == null || x.price <= coins));
      // 買的東西（包括裝備）都放進背包，要有空格
      const p = free > 0 ? r[0] : null;
      if (!p) break;
      picks.push(p);
      coins -= p.price || 0;
      state.bag[p.id || p.name] = (state.bag[p.id || p.name] || 0) + 1; free--;
    }
    return picks;
  }

  // 升級配點：照流派順序挑第一個還沒到上限的屬性（sheet：目前六項數值）
  // 逃跑避戰的配點：先把敏捷、感知拉到 3，力量補到 2（搜刮、撬東西常用力量檢定），再往上加
  const STEPS = { flee: [['敏捷', 3], ['感知', 3], ['力量', 2], ['敏捷', 5], ['感知', 4], ['力量', 3], ['體質', 3], ['感知', 5]] };
  function nextStatPoint(sheet, build, cap) {
    for (const [a, n] of STEPS[build] || []) if (sheet && sheet[a] != null && sheet[a] < n) return a;
    const order = (BUILDS[build] || BUILDS.solo).stats;
    cap = cap || 5;
    return order.find(a => !sheet || sheet[a] == null || sheet[a] < cap) || order[0];
  }
  // ---------- 自動合成：身上的東西湊得齊、而且做出來比較值錢的配方 ----------
  // 價值是粗估：消耗品看回復量；裝備看比不比現在的好；最後一個常用工具很珍貴；其他材料照價錢
  function itemWorth(inv, id, consumed) {
    const x = it(id);
    if (!x) return 0.5;
    if (x.personal || x.locked) return 99;                    // 角色專屬：不要拿去拼
    if (x.slot === 0) return consumableValue(x) + 0.3;
    if (x.slot === 3 && x.damage) {
      const w = curWeapon(inv);
      if (!w || w === id) return consumed && w === id ? 4 + (x.damage || 0) * 0.3 : 4;
      const d = Math.max(x.damage, x.damageTwoHanded || 0) - Math.max(it(w).damage, it(w).damageTwoHanded || 0);
      const dk = Math.max(0.8, Math.min(1.1, 0.75 + (x.durability || 20) / 80));
      return d > 0 ? (4 + d) * dk : 1;
    }
    if (x.slot >= 4) {
      const keys = SLOT_KEYS[x.slot] || [];
      const empty = keys.some(k => !inv.equip || inv.equip[k] == null);
      return empty ? 3 + Object.keys(equipStats(x)).length * 0.5 : 0.8;
    }
    if (KEEP_ONE.has(id)) return ownedCount(inv, id) - (consumed ? 1 : 0) <= 0 ? 5 : 0.6;
    if (id === 'duct_tape') return 2.5;
    return Math.max(0.2, (x.price || 1) * 0.25);
  }
  const SLOT_KEYS = { 4: ['頭部'], 5: ['身體'], 6: ['腳部'], 7: ['飾品', '飾品2'], 8: ['背包'], 9: ['手套'], 10: ['斗篷'], 11: ['腰間'] };
  // 回傳值得做的配方（好的在前）：{ id, out, n, put:[物品 id…]（全部要放上工作台的，含工具）, gain, why }
  function craftPlan(inv, opts) {
    opts = opts || {};
    if (!DB || !inv) return [];
    const hand = ['右手', '左手'].map(k => inv.equip && inv.equip[k]).filter(Boolean);
    const have = Object.assign({}, inv.bag || {});
    for (const h of hand) have[h] = (have[h] || 0) + 1;       // 工作台清單也列出手上的武器
    const out = [];
    for (const r of DB.recipes) {
      const o = it(r.out);
      if (!o || o.personal) continue;
      const left = Object.assign({}, have), put = [], used = [];
      let ok = true;
      for (const alts of r.in) {
        const a = alts.find(([i, n]) => (left[i] || 0) >= n);
        if (!a) { ok = false; break; }
        left[a[0]] -= a[1];
        for (let k = 0; k < a[1]; k++) put.push(a[0]);
        used.push(a);
      }
      if (!ok) continue;
      const tools = [];
      for (const alts of r.tools) {
        const a = alts.find(([i]) => (left[i] || 0) >= 1);
        if (!a) { ok = false; break; }
        left[a[0]] -= 1;
        tools.push(a[0]);
      }
      if (!ok || new Set(put).size + tools.length > 3 || put.length + tools.length < 2) continue;   // 工作台三格、至少兩樣
      const cost = used.reduce((s, [i, n]) => s + itemWorth(inv, i, true) * n, 0);
      const gain = itemWorth(inv, r.out) * (r.n || 1) - cost;
      if (gain < (opts.min != null ? opts.min : 1)) continue;
      const nm = i => (it(i) ? it(i).n : i);
      out.push({ id: r.id, out: r.out, n: r.n || 1, put: put.concat(tools), tools, gain: Math.round(gain * 10) / 10,
        auto: used.every(([, n]) => n === 1),                   // 一次要放好幾個（疊起來）的配方先不自動做
        why: `${nm(r.out)}${r.n > 1 ? '×' + r.n : ''} ← ${used.map(([i, n]) => nm(i) + (n > 1 ? '×' + n : '')).join('＋')}${tools.length ? '（工具：' + tools.map(nm).join('、') + '）' : ''}` });
    }
    // 武器強化：手上的武器＋背包裡的強化材料（磨刀石、鱗粉、瞄準鏡…）→ 直接強化。
    // 修耐久的（膠帶、墊鐵片…）不在這裡做：讀不到武器現在的耐久，等武器快壞再修。
    // done＝{ 武器id: [已經上過的強化 id] }，同一把武器同一種強化不重複上
    if (opts.mods !== false) {
      const done = opts.done || {};
      for (const w of hand) {
        const x = it(w);
        if (!x || x.slot !== 3 || x.personal || x.conjured) continue;
        for (const md of DB.mods) {
          if (md.repair || !(have[md.item] > 0) || (done[w] || []).includes(md.id)) continue;
          const mv = modValue(md, w);
          if (mv.k < 0.8) continue;
          const nm = i => (it(i) ? it(i).n : i);
          const eff = [md.damage ? `傷害+${md.damage}` : '', md.hit ? `命中+${md.hit}` : '', md.effect ? `附加效果${md.chance ? ' ' + md.chance + '%' : ''}` : ''].filter(Boolean).join('、');
          out.push({ id: 'mod:' + md.id, kind: 'mod', mod: md.id, out: w, n: 1, put: [w, md.item], tools: [], gain: 1.5 + (md.damage || 0) + (md.hit || 0) * 0.6,
            auto: true, why: `強化${nm(w)}：${md.name}（${eff}）← ${nm(md.item)}` });
        }
      }
    }
    // 同一樣材料可能好幾個配方都要：照划算程度排，只留材料不衝突的
    out.sort((a, b) => b.gain - a.gain);
    const left = Object.assign({}, have), pick = [];
    for (const c of out) {
      const need = {};
      for (const i of c.put) if (!c.tools.includes(i) && !(c.kind === 'mod' && i === c.out)) need[i] = (need[i] || 0) + 1;
      if (Object.keys(need).every(i => (left[i] || 0) >= need[i])) { for (const i in need) left[i] -= need[i]; pick.push(c); }
    }
    return pick;
  }

  // 物品的效果（短）：「理智+3 口渴+8 治 7 種狀態」「傷害 4 耐久 20」
  function effectText(id) {
    const x = it(id);
    if (!x) return '';
    const p = [];
    if (x.slot === 0) {
      for (const [k, l] of [['heal', '體力'], ['calm', '理智'], ['food', '飢餓'], ['water', '口渴'], ['partyCalm', '全隊理智'], ['maxHp', '體力上限'], ['progress', '出口'], ['combatDamage', '戰鬥傷害']]) if (x[k]) p.push(`${l}${x[k] > 0 ? '+' : ''}${x[k]}`);
      if (x.cures && x.cures.length) p.push(`治 ${x.cures.length} 種狀態`);
    } else for (const [k, v] of Object.entries(equipStats(x))) p.push(v > 1 || k === '傷害' || k === '耐久' ? `${k} ${v}` : k);
    return p.join(' ');
  }
  // 現在做得出來的所有組合（不管划不划算），和只差一樣材料的。
  // 回傳 { can:[{ kind:'recipe'|'mod', out, name, n, parts, tools, gain, good, effect }], near:[{ name, parts, miss }] }
  function craftAll(inv) {
    const res = { can: [], near: [] };
    if (!DB || !inv) return res;
    const nm = i => (it(i) ? it(i).n : i);
    const have = Object.assign({}, inv.bag || {});
    const hand = ['右手', '左手'].map(k => inv.equip && inv.equip[k]).filter(Boolean);
    for (const h of hand) have[h] = (have[h] || 0) + 1;
    for (const r of DB.recipes) {
      const o = it(r.out);
      if (!o || o.personal) continue;
      const left = Object.assign({}, have), used = [], tools = [], miss = [];
      for (const alts of r.in) {
        const a = alts.find(([i, n]) => (left[i] || 0) >= n);
        if (a) { left[a[0]] -= a[1]; used.push(a); } else { miss.push(alts.map(([i, n]) => nm(i) + (n > 1 ? '×' + n : '')).join('或')); used.push(alts[0]); }
      }
      for (const alts of r.tools) {
        const a = alts.find(([i]) => (left[i] || 0) >= 1);
        if (a) { left[a[0]] -= 1; tools.push(a[0]); } else { miss.push(alts.map(([i]) => nm(i)).join('或')); tools.push(alts[0][0]); }
      }
      const parts = used.map(([i, n]) => nm(i) + (n > 1 ? '×' + n : '')).join('＋') + (tools.length ? '＋' + tools.map(i => nm(i) + '（工具）').join('＋') : '');
      const name = nm(r.out) + (r.n > 1 ? '×' + r.n : '');
      if (miss.length === 1 && used.length + tools.length >= 2) res.near.push({ out: r.out, name, parts, miss: miss[0] });
      if (miss.length) continue;
      const cost = used.reduce((s, [i, n]) => s + itemWorth(inv, i, true) * n, 0);
      const gain = Math.round((itemWorth(inv, r.out) * (r.n || 1) - cost) * 10) / 10;
      res.can.push({ kind: 'recipe', out: r.out, name, n: r.n || 1, parts, tools, gain, good: gain >= 1, effect: effectText(r.out) });
    }
    // 武器強化：武器＋強化用的東西
    const weapons = Object.keys(have).filter(i => have[i] > 0 && it(i) && it(i).slot === 3 && it(i).damage);
    for (const md of DB.mods) {
      if (!(have[md.item] > 0)) continue;
      for (const w of weapons) {
        if ((md.melee && isRanged(w)) || (md.ranged && !isRanged(w))) continue;
        const eff = [md.damage ? `傷害+${md.damage}` : '', md.hit ? `命中+${md.hit}` : '', md.repair ? '修耐久' : '', md.effect ? `附加效果${md.chance ? ' ' + md.chance + '%' : ''}` : ''].filter(Boolean).join(' ');
        const mv = modValue(md, w);
        res.can.push({ kind: 'mod', out: w, name: `${nm(w)}：${md.name}`, n: 1, parts: `${nm(w)}＋${nm(md.item)}`, tools: [], gain: Math.round(2 * mv.k * 10) / 10, good: mv.k >= 0.8, effect: eff + (mv.why ? `（${mv.why}）` : '') });
      }
    }
    res.can.sort((a, b) => b.gain - a.gain);
    res.near.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
    return res;
  }

  // ---------- 換裝備：背包裡的比身上的好就換上 ----------
  // 回傳 { slot, why } 或 null。武器：傷害多 1 以上，或傷害一樣但耐用很多；其他裝備：多 2 種以上數值而且沒有變差，
  // 或護甲多、背包格數多（背包變小可能裝不下，不換）
  const dmgOf = x => Math.max(x.damage || 0, x.damageTwoHanded || 0);
  function upgradeSlot(inv, id) {
    const x = it(id);
    if (!x || !inv || !inv.equip || !SLOT_OF[x.slot] || x.personal || x.locked) return null;
    const slots = SLOT_OF[x.slot];
    const empty = slots.find(k => inv.equip[k] === null);
    if (empty && x.slot !== 3) return { slot: empty, why: '空著' };
    const curKey = x.slot === 3 ? '右手' : slots[0];
    const curId = inv.equip[curKey];
    if (curId === null) return { slot: curKey, why: '空著' };
    if (!curId || curId === id || String(curId).startsWith('?')) return null;   // 沒讀到、或認不出身上的是什麼：不換
    const c = it(curId);
    if (!c) return null;
    if (x.slot === 3) {
      const d = dmgOf(x) - dmgOf(c), dx = x.durability || 99, dc = c.durability || 99;
      if (d >= 1 && !(dx <= 6 && dc >= 15)) return { slot: curKey, why: `傷害 ${dmgOf(c)} → ${dmgOf(x)}` };
      if (d === 0 && dx >= dc + 8) return { slot: curKey, why: `一樣傷害，耐久 ${dc} → ${dx}` };
      return null;
    }
    if (x.slot === 8) return (x.capacity || 0) > (c.capacity || 0) ? { slot: curKey, why: `背包格數 ${c.capacity || 0} → ${x.capacity}` } : null;
    const a = equipStats(x), b = equipStats(c);
    delete a.耐久; delete b.耐久;
    const gain = Object.keys(a).filter(k => a[k] > (b[k] || 0)), loss = Object.keys(b).filter(k => b[k] > (a[k] || 0));
    if (loss.length) return null;
    if (gain.length >= 2 || (a.護甲 || 0) > (b.護甲 || 0)) return { slot: curKey, why: `比「${c.n}」好：${gain.join('、')}` };
    return null;
  }

  // ---------- 背包滿了：先用掉用得上的，再丟掉最沒用的 ----------
  // vitals：{ hp, san, food, water }（0～1）。回傳 { use:[id], needs:[heal|calm|food|water], drop:[id], why:{id: 理由} }
  function tidyPlan(inv, vitals) {
    const res = { use: [], needs: [], drop: [], why: {} };
    if (!DB || !inv || !inv.bag) return res;
    const v = vitals || {};
    const full = inv.cap != null && inv.used != null && inv.used >= inv.cap;
    // 用掉：缺什麼就用便宜的那一樣（好東西留到真的需要）
    const lack = { heal: v.hp != null && v.hp < 0.85, calm: v.san != null && v.san < 0.85, food: v.food != null && v.food < 0.8, water: v.water != null && v.water < 0.8 };
    for (const nd of Object.keys(lack).filter(k => lack[k])) {
      const ids = Object.keys(inv.bag).filter(i => inv.bag[i] > 0 && it(i) && it(i).slot === 0 && (it(i)[nd] || 0) > 0 && !res.use.includes(i));
      ids.sort((p, q) => consumableValue(it(p)) - consumableValue(it(q)));
      if (ids[0]) { res.use.push(ids[0]); res.needs.push(nd); res.why[ids[0]] = `${{ heal: '體力', calm: '理智', food: '飢餓', water: '口渴' }[nd]}沒滿，先用掉`; }
      if (res.use.length >= 2) break;
    }
    // 丟掉：用掉之後還是滿的，丟一樣最沒價值的（工具、配方材料、能換上的裝備、認不出來的都不丟）
    if (full && inv.used - res.use.length >= inv.cap) {
      const crafting = new Set(craftPlan(inv, { min: 0.5 }).flatMap(c => c.put));
      const cand = Object.keys(inv.bag).filter(i => inv.bag[i] > 0 && it(i) && !it(i).personal && !it(i).locked && !crafting.has(i) && !res.use.includes(i) && !upgradeSlot(inv, i))
        .map(i => ({ i, w: itemWorth(inv, i, true) / Math.max(1, inv.bag[i] > 1 ? 1.5 : 1) }))
        .sort((p, q) => p.w - q.w);
      if (cand[0] && cand[0].w < 2) { res.drop.push(cand[0].i); res.why[cand[0].i] = `背包滿了，這樣最沒用（價值 ${cand[0].w.toFixed(1)}）`; }
    }
    return res;
  }

  const api = { load, findItem, parseInventory, rank, plan, craftPlan, craftAll, effectText, upgradeSlot, tidyPlan, recipes: () => (DB ? DB.recipes : []), mods: () => (DB ? DB.mods : []), equipStats, levSim, item: it, get ready() { return !!DB; }, EQUIP_ROWS, BUILDS, nextStatPoint, attrMult };
  root.HulinShop = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
