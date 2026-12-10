// 沒去過的房間：攻略和實戰紀錄都沒有這個選項時，改用
//   ① 後室常識（躲起來、不出聲、別靠近、別回應聲音、別喝來路不明的水…）
//   ② 經驗（以前新房間裡選過含「靠近」「躲」這些詞的選項，結果平均是好是壞）
// 來替選項加減分；並把新房間（樓層、事件名稱、所有選項、選了什麼、結果）記到本機的「新房間紀錄」（hulinNovel）。
// 純函式，擴充功能和 Node 測試共用。
(function (root) {
  'use strict';
  const need = (name, file) => root[name] || (typeof require !== 'undefined' ? require(file) : null);
  const G = () => need('HulinGuide', './guide.js');
  const MAX_ROOMS = 300, MAX_OUTS = 6;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const r2 = x => Math.round(x * 100) / 100;

  // 常識規則：k＝關鍵字（比對選項標題）、v＝分數、flee／fight＝玩法模式的倍數（負數＝反過來）、
  // unless＝同時出現這些字就不算
  const RULES = [
    { k: ['躲起來', '躲進', '躲到', '藏起來', '藏身', '躲'], v: 0.6, flee: 1.5, fight: 0.3, note: '先躲起來，看清楚再說' },
    { k: ['悄悄', '輕輕', '安靜', '屏住呼吸', '不出聲', '別出聲', '放輕', '躡手躡腳'], v: 0.5, flee: 1.4, note: '不出聲比較不會引來東西' },
    { k: ['觀察', '先看', '仔細看', '看清楚', '聽一下', '聽聽', '探頭', '偷看', '張望', '先等'], v: 0.4, note: '先觀察再行動' },
    { k: ['繞過', '繞開', '繞路', '避開', '遠離', '離開', '退後', '後退', '往回走', '退回'], v: 0.4, flee: 1.5, fight: 0.2, note: '遠離來路不明的東西' },
    { k: ['出口', '樓梯', '逃生', '緊急出口'], v: 0.5, note: '往出口的方向走' },
    { k: ['褪色', '標記', '記號', '箭頭', '指示', '地圖', '筆記', '留言', '塗鴉', '前人'], v: 0.4, note: '前人留下的線索' },
    { k: ['比較亮', '亮一點', '有光', '燈亮', '燈光穩'], v: 0.3, note: '亮、燈穩的地方比較安全' },
    { k: ['乾燥', '比較乾', '乾的'], v: 0.3, note: '乾的地方比較安全' },
    { k: ['搜', '翻找', '找找', '撿', '拿起', '檢查', '抽屜', '櫃子', '箱子'], v: 0.3, flee: 1.2, note: '翻找可能有物資' },
    { k: ['杏仁水'], v: 0.6, note: '杏仁水回理智、解渴' },

    { k: ['靠近', '走近', '湊近', '湊過去', '走過去看', '接近'], v: -0.5, flee: 1.6, fight: 0.2, note: '不明的東西別靠太近' },
    { k: ['摸', '碰', '觸碰', '伸手', '撫'], v: -0.5, note: '來路不明的東西別亂碰' },
    { k: ['回應', '回答它', '應聲', '答應', '回話'], v: -0.8, note: '別回應不明的聲音' },
    { k: ['大喊', '喊叫', '呼救', '尖叫', '吹口哨', '大叫', '喊人'], v: -0.6, note: '出聲會引來實體' },
    { k: ['跟著聲音', '循著聲音', '聲音的方向', '往聲音', '笑聲', '哭聲', '腳步聲', '歌聲'], v: -0.7, note: '後室裡的聲音多半是陷阱' },
    { k: ['追上去', '追過去', '跟上去', '跟蹤', '追它', '跟著它', '跟著那'], v: -0.6, fight: 0.4, note: '別追來路不明的東西' },
    { k: ['黑暗', '漆黑', '暗處', '沒有燈', '深處', '燈熄'], v: -0.5, note: '黑暗處常有實體' },
    { k: ['跳下', '跳進', '爬進', '鑽進', '往下爬', '掉下'], v: -0.4, note: '跳進去不知道會到哪' },
    { k: ['喝下', '喝了', '喝一口', '喝掉', '嚐', '舔'], v: -0.6, unless: ['杏仁水', '瓶裝水', '礦泉水'], thirst: true, note: '來路不明的液體別喝' },
    { k: ['吃下', '吃掉', '咬一口', '吃了'], v: -0.4, unless: ['罐頭', '能量棒', '巧克力'], hunger: true, note: '來路不明的東西別吃' },
    { k: ['盯著', '直視', '對視', '看著它的眼', '凝視'], v: -0.6, note: '別跟實體對視' },
    { k: ['攻擊', '打它', '揍', '踢它', '砸它', '挑釁'], v: -0.4, flee: 2, fight: -1, note: '能不打就不打' },
    { k: ['睡一下', '睡覺', '閉上眼', '躺下'], v: -0.4, note: '在後室睡著很危險' },
    { k: ['微笑', '笑臉', '在笑', '笑著的', '白色的牙'], v: -0.8, note: '黑暗中的笑臉是危險實體' },
  ];
  // 經驗用的詞：規則的關鍵字＋常見的名詞／動作（兩個字以上，太常見的單字不算）
  const EXTRA = ['門', '走廊', '房間', '窗戶', '樓梯', '電梯', '櫃子', '抽屜', '水', '燈', '聲音', '牆', '地毯', '天花板', '通風口', '管線', '電話', '收音機',
    '電視', '鏡子', '照片', '紙條', '影子', '玩偶', '敲門', '推開', '拉開', '打開', '等待', '跑', '衝', '爬', '游', '人影', '販賣機', '桌子', '床'];
  const VOCAB = [...new Set(RULES.flatMap(r => r.k).concat(EXTRA))].filter(w => w.length >= 1).sort((a, b) => b.length - a.length);
  const sq = s => String(s || '').replace(/\s+/g, '');

  // 這個選項攻略有沒有資料（有成功／失敗結果、或路線）
  const isKnown = o => !!(o && o.guide && (o.guide.success || o.guide.failure || o.guide.path));

  // 標題裡有哪些詞（長的先比，被長詞包住的短詞不重複算）
  function words(title) {
    let t = sq(title);
    const out = [];
    for (const w of VOCAB) if (t.includes(w)) { out.push(w); t = t.split(w).join('□'); }
    return out;
  }

  // 常識＋經驗：o＝選項（title／detail／check）；ctx＝{ style, vitals, mem }
  // 回傳 { score, hits:[{ score, note, src }] } 或 null
  function judge(o, ctx) {
    ctx = ctx || {};
    const t = sq(o.title), style = ctx.style || 'balance', v = ctx.vitals || {};
    const hits = [];
    let cs = 0;
    const notes = [];
    for (const r of RULES) {
      const k = r.k.find(x => t.includes(x));
      if (!k || (r.unless && r.unless.some(x => t.includes(x)))) continue;
      let s = r.v * (style === 'flee' && r.flee != null ? r.flee : style === 'fight' && r.fight != null ? r.fight : 1);
      if (r.thirst && v.water != null && v.water <= 0.25) s *= 0.3;     // 快渴死了：來路不明的水也只好喝
      if (r.hunger && v.food != null && v.food <= 0.25) s *= 0.3;
      if (Math.abs(s) < 0.05) continue;
      cs += s; notes.push(`${r.note}（${k}）`);
    }
    cs = clamp(cs, -1.5, 1.5);
    if (Math.abs(cs) >= 0.05) hits.push({ score: r2(cs), note: '🧭 常識：' + notes.join('；'), src: '常識', sense: true });

    // 經驗：以前新房間裡選過含同一個詞的選項，結果平均多好
    const W = ctx.mem && ctx.mem.words;
    if (W) {
      let es = 0;
      const why = [];
      for (const w of words(o.title)) {
        const x = W[w];
        if (!x || x.n < 2) continue;
        const m = x.s / x.n;
        const c = clamp(m, -3, 3) * 0.2 * Math.min(1, x.n / 5);
        if (Math.abs(c) < 0.03) continue;
        es += c; why.push(`「${w}」${x.n} 次平均${m >= 0 ? '+' : ''}${r2(m)}`);
      }
      es = clamp(es, -1, 1);
      if (Math.abs(es) >= 0.05) hits.push({ score: r2(es), note: '📚 經驗：' + why.slice(0, 3).join('、'), src: '經驗', sense: true });
    }
    if (!hits.length) return null;
    return { score: r2(hits.reduce((a, h) => a + h.score, 0)), hits };
  }

  // 劇情最後一個【事件名稱】
  function eventName(story) {
    const L = (story || []).map(String);
    for (let i = L.length - 1; i >= 0; i--) {
      const m = L[i].match(/[【\[]([^】\]\n]{2,14})[】\]]/);
      if (m && !/^(同一個房間|戰鬥|系統)$/.test(m[1])) return m[1].trim();
    }
    return '';
  }

  const create = () => ({ v: 1, rooms: {}, words: {} });
  function fix(M) {
    if (!M || typeof M !== 'object' || M.v !== 1) return create();
    if (!M.rooms || typeof M.rooms !== 'object') M.rooms = {};
    if (!M.words || typeof M.words !== 'object') M.words = {};
    return M;
  }
  const roomKey = r => (r.lv || '?') + '|' + sq(r.ev) + '|' + (r.opts || []).map(o => sq(o.t).slice(0, 8)).sort().join('/');

  // 記一間新房間（看到選項畫面就記；同一間再看到只加次數）。r＝{ lv, lvLabel, ev, header, opts:[{ t, d }] }；回傳 key
  function noteRoom(M, r) {
    const k = roomKey(r);
    let x = M.rooms[k];
    if (!x) x = M.rooms[k] = { lv: r.lv || '', lvLabel: String(r.lvLabel || '').slice(0, 30), ev: String(r.ev || '').slice(0, 20), header: String(r.header || '').slice(0, 30),
      opts: (r.opts || []).slice(0, 8).map(o => ({ t: String(o.t || '').slice(0, 30), d: String(o.d || '').slice(0, 40) })), n: 0, t0: Date.now(), t: 0, picks: {} };
    x.n++; x.t = Date.now();
    const keys = Object.keys(M.rooms);
    if (keys.length > MAX_ROOMS) for (const old of keys.sort((a, b) => M.rooms[a].t - M.rooms[b].t).slice(0, keys.length - MAX_ROOMS)) delete M.rooms[old];
    return k;
  }

  // 結果的好壞（跟攻略的結果同一種算法）
  function valueOf(text) {
    const g = G();
    if (!text) return 0;
    return clamp(g && g.value ? g.value(text) : 0, -6, 6);
  }

  // 記結果：k＝noteRoom 的 key、title＝選的選項、text＝結果（seen.textOf 的寫法；空的＝沒事）
  function outcome(M, k, title, text) {
    const x = M.rooms[k];
    if (!x) return null;
    const t = String(title || '').slice(0, 30), out = text || '沒事';
    const p = x.picks[t] || (x.picks[t] = { n: 0, outs: {} });
    p.n++;
    p.outs[out] = (p.outs[out] || 0) + 1;
    const outs = Object.entries(p.outs).sort((a, b) => b[1] - a[1]);
    if (outs.length > MAX_OUTS) p.outs = Object.fromEntries(outs.slice(0, MAX_OUTS));
    x.t = Date.now();
    const val = valueOf(text);
    for (const w of words(title)) { const e = M.words[w] || (M.words[w] = { n: 0, s: 0 }); e.n++; e.s = r2(e.s + val); }
    return { val, out };
  }

  const count = M => Object.keys((M && M.rooms) || {}).length;
  const recent = (M, n) => Object.values((M && M.rooms) || {}).sort((a, b) => b.t - a.t).slice(0, n || 6);
  // 一間房間寫成一句：「選『躲起來』→ 理智-1（2 次）」
  function brief(x) {
    const ps = Object.entries(x.picks || {});
    if (!ps.length) return '還沒有結果';
    return ps.map(([t, p]) => { const top = Object.entries(p.outs).sort((a, b) => b[1] - a[1])[0]; return `「${t.slice(0, 10)}」→ ${top[0]}${p.n > 1 ? `（${p.n} 次）` : ''}`; }).join('；');
  }

  const api = { RULES, words, judge, isKnown, eventName, create, fix, noteRoom, outcome, valueOf, count, recent, brief, roomKey };
  root.HulinSense = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
