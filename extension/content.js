// 遊戲頁上的浮動建議面板
(function () {
  'use strict';
  // 小幫手重新載入後，背景頁會把新版注入已經開著的遊戲分頁（不用重新整理遊戲）：
  // 這時舊版已經失效，拿掉舊面板、換新版接手
  if (window.__hulinHelper && !window.__hulinReinject) return;
  window.__hulinReinject = false;
  window.__hulinHelper = true;
  { const old = document.getElementById('hulin-helper-host'); if (old) old.remove(); }

  const Adv = globalThis.HulinAdvisor;
  // 小幫手重新載入後，這一份（舊版）就失效了：停下所有動作、關掉辨識 worker，讓新版接手
  let retired = false;
  function retire() {
    if (retired) return;
    retired = true;
    try { stopLoop(); cancelPending(); } catch (e) {}
    try { globalThis.HulinOcr && globalThis.HulinOcr.shutdown && globalThis.HulinOcr.shutdown(); } catch (e) {}
  }
  const aliveTimer = setInterval(() => { let ok = false; try { ok = !!(chrome.runtime && chrome.runtime.id); } catch (e) {} if (!ok) { clearInterval(aliveTimer); retire(); } }, 2000);
  const REG = globalThis.HulinRegions;
  const STATS = Adv.STATS;
  // 目前知道的角色屬性（背包讀到的優先，其次是設定裡手動填的）：商店拿來調武器權重
  function charAttrs() {
    const L = S.learned || {}, o = {};
    for (const st of STATS) {
      const v = st in L ? L[st] : (S.stats[st] !== '' && S.stats[st] != null ? Number(S.stats[st]) : null);
      if (v != null && !isNaN(v)) o[st] = v;
    }
    return Object.keys(o).length >= 3 ? o : null;
  }

  const DEFAULTS = {
    visible: true, auto: true, collapsed: false, showRaw: false,
    charName: '', stats: { 力量: '', 敏捷: '', 體質: '', 感知: '', 智力: '', 魅力: '' },
    learned: {}, learnedFor: '', customRules: '', mainTop: REG.DEFAULT.main.y0,
    pos: { right: 12, top: 110 },
    autoPlay: false, playDelay: 2, autoSheet: true, sheetFor: '', sheet: null,
    autoBuy: true, inv: null, invAt: 0, invFor: '',
    // 模式：off＝手動（按「分析」才分析）、hint＝提示（自動分析＋遊戲畫面上標出結果，不幫你點）、auto＝全自動
    mode: '', overlay: true, autoLoop: true,
    // 危險暫停：全自動時 HP／理智低於 N%、或畫面 N 秒沒變，就切回「提示」並發桌面通知
    dangerPause: true, dangerHp: 30, dangerSan: 25, stuckSec: 180, notify: true, barGeom: null,
    // 自動用道具：全自動時 HP／理智／飢餓／口渴低於 N% 就開背包吃、喝、用（一般選項畫面才做，戰鬥中不做）
    autoUse: true, useHp: 50, useSan: 50, useFood: 30, useWater: 30, bought: {},
    avoidDecimal: true, badLevels: ['管道夢境', '恐怖旅館'], autoCraft: true, autoQte: true,
    // 戰鬥時切回手動：全自動遇到戰鬥不幫忙點（照樣顯示建議），打完回到一般畫面自動接著玩
    combatManual: false,
    // 委託：questAuto＝全自動時自動接、往委託的樓層走、做完優先交付；questRoute＝路線頁「任務目標樓層」開著
    // quests.list：{ 委託名稱: { acc 接了沒, done:[做完的階段], src 怎麼知道的 } }（一局結束就清掉接了的）
    questAuto: true, questRoute: false, quests: { list: {} },
    compact: true,   // 精簡模式：一行一項＋圖示、色條，理由點開才看
    build: 'solo',   // 流派：solo 單人求生／support 多人輔助／combat 戰鬥（影響購買優先度與升級配點建議）
    // 頁籤、路線速查（目標房間、手動指定的出發層、開背包時的懸浮窗）、習慣學習
    tab: 'main', routeTarget: '', routeQuest: '', routeFrom: '', routeFloat: true, floatPos: null, learnOn: true,
    lowMem: false,
    playstyle: 'balance',   // 玩法模式：balance 均衡／flee 逃跑避戰／fight 戰鬥（影響選項、戰鬥、商店、配點）   // 省記憶體模式：只開 1 個辨識 worker、截圖縮小（記憶體小的電腦會自動開）
    ocrEngine: 'tesseract',   // 文字辨識：tesseract（舊版）／paddle（PaddleOCR，比較準；能用顯示卡就用）／paddle-cpu（PaddleOCR 只用 CPU）
  };
  let S = JSON.parse(JSON.stringify(DEFAULTS));
  let busy = false, timer = null, lastRes = null, lastRaw = null, statusMsg = '等待分析…', statusKind = '';
  let nameCand = null, nameCandN = 0, engineWarned = false;
  let pending = null, lastClickSig = null, sheetTried = '', playMsg = '';
  let nameMiss = 0, lastClickAt = 0, clickRetried = false, lastFreshAt = 0;
  let quickPrev = null, quickDirty = true, quickMoving = 0, hiddenAt = 0, sheetFailAt = 0, sheetTries = 0, sheetAutoAts = [];
  // 商店：第幾次逛（進商店 +1）、這次逛完了沒、背包讀過沒、上一次點的購買、點了沒反應的商品
  let invIdleAt = 0, equipFails = 0, bagTitle = false, bagProbeAt = 0;
  let fleeScrollAt = 0;      // 剛為了找「逃跑」捲過選項框：6 秒內還是沒看到就不再捲（這場可能根本不能逃）
  let equipPending = false, lastInvDebug = null, lastGear = null, gearLog = [], gearOpen = false;
  // 開局裝備：這次建角色挑了幾輪（OCR 偶爾漏按，最多補一輪）、已經挑到的東西（第二輪不要重複挑）
  let gearRounds = 0, gearHave = {};
  let inShop = false, shopVisit = 0, shopFinished = -1, invVisit = -1, lastBuy = null, shopFails = {}, boughtLog = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // 血量／理智（隊伍卡的條，0～1）、危險暫停的狀態
  let vitals = null, dangerN = 0, dangerAck = null, lastProgressAt = Date.now(), lastMainSig = '';
  // 掛機紀錄：每一局一筆（存在 chrome.storage.local 的 hulinRuns，最多 30 局）
  let runs = [], curRun = null, runSaveT = null;
  // 這場戰鬥已經放過的技能（「每戰一次」用）：離開戰鬥（回到一般選項／商店）就清掉
  let skillUse = {}, skillMenuOpens = 0, skillMenuShut = false;
  // 習慣學習的紀錄（chrome.storage.local 的 hulinLearn）、最近幾次量到的血量／理智、最近幾個畫面的文字（猜一局怎麼結束用）
  let LM = null, learnSaveT = null, vitLog = [], recentText = [], invSnap = null, invShopMark = 0, lastPickSig = '';
  // 目前在哪一層（攻略資料庫的樓層 id）、背包是不是開著
  let curLevelId = '', invOpen = false, floatShut = false;
  const Learn = () => globalThis.HulinLearn;
  const Route = () => (globalThis.HulinRoute && globalThis.HulinRoute.ready ? globalThis.HulinRoute : null);
  const routeOpts = () => ({ avoid: S.badLevels || [], avoidDecimal: S.avoidDecimal });
  const fromLevel = () => S.routeFrom || curLevelId || '';
  // 往目標的下一步（給選項分析標 🎯 用）：同一組（出發層、目標、避開清單）只算一次
  let nextCache = { k: '', v: null };
  // ---------- 委託（lib/quest.js）----------
  // 委託資料（ref.json）和樓層圖都載好了才拆（拆的時候要把「Level 37」換成樓層 id）
  const Quest = () => {
    const Q = globalThis.HulinQuest, R = Route(), ref = globalThis.HulinRef;
    if (!Q || !R) return null;
    if (!Q.ready && ref && ref.quests && ref.quests.length) Q.load(ref.quests, R);
    return Q.ready ? Q : null;
  };
  const questList = () => { if (!S.quests || typeof S.quests !== 'object' || !S.quests.list) S.quests = { list: {} }; return S.quests.list; };
  const questItems = () => Object.entries(questList()).map(([t, v]) => ({ t, acc: !!v.acc, done: v.done || [] }));
  // 委託路線開著：沒有手動設目標、手上有委託，而且按了「任務目標樓層」或全自動＋自動解委託
  const questOn = () => !S.routeTarget && questItems().length > 0 && (S.questRoute || (S.autoPlay && S.questAuto !== false));
  let planCache = { k: '', v: null }, questDwell = { level: '', since: 0 }, questBagAt = 0;
  function questPlanNow() {
    const Q = Quest(), R = Route(), from = fromLevel();
    if (!Q || !R || !from || !R.level(from)) return null;
    const items = questItems();
    if (!items.length) return null;
    const k = [from, JSON.stringify(items), (S.badLevels || []).join(',')].join('|');
    if (planCache.k !== k) planCache = { k, v: Q.plan(from, items, R, routeOpts()) };
    return planCache.v;
  }
  // 委託路線的下一站：第一站就在這一層時先留下來做；在同一層待超過 4 分鐘還沒做完（事件一直沒出現），先去下一站
  function questStop() {
    // 委託路線關著時不算逗留（免得開起來就立刻當成待太久）
    if (!questOn()) { questDwell = { level: '', since: 0 }; return null; }
    const p = questPlanNow(), from = fromLevel();
    if (!p || !p.stops.length) return null;
    if (questDwell.level !== from) questDwell = { level: from, since: Date.now() };
    const s0 = p.stops[0];
    // 跳站只挑不用先做別站的（例如還沒接到委託，不能先去做它的階段）
    if (s0.level === from && Date.now() - questDwell.since > 240000) return p.stops.find(s => s.level !== from && !(s.deps || []).length) || s0;
    return s0;
  }
  const questTarget = () => { const s = questStop(); return s ? s.level : ''; };
  // 路線要往哪裡：手動設的目標優先，沒有就是委託路線的下一站
  const effTarget = () => S.routeTarget || questTarget();
  function questCtx() {
    if (!Quest()) return null;
    return { active: questList(), autoAccept: S.questAuto !== false, levelId: curLevelId };
  }
  // 記下委託的變化：qa＝lib/quest.js optionAct() 的結果（接了、推進了、交付了）
  function questAct(qa, via) {
    if (!qa || !qa.t || !['accept', 'advance', 'deliver'].includes(qa.act)) return;
    const L = questList(), cur = L[qa.t];
    if (qa.act === 'accept') {
      L[qa.t] = Object.assign({ done: [] }, cur, { acc: true, src: via, at: Date.now() });
      showPlay(`📜 接了委託「${qa.t}」`); logEvent('quest', '接 ' + qa.t);
    } else if (qa.act === 'advance') {
      const q = Quest() && Quest().get(qa.t);
      const c = L[qa.t] || (L[qa.t] = { acc: true, done: [], src: via });
      if (qa.stage != null && !c.done.includes(qa.stage)) c.done.push(qa.stage);
      const st = q && q.stages.find(x => x.i === qa.stage);
      showPlay(`📜 委託「${qa.t}」：${st ? st.label : '這一段'}做完了（不對的話到「路線」頁取消勾選）`); logEvent('quest', `${qa.t} ${st ? st.label : ''}`);
    } else if (qa.act === 'deliver') {
      if (!cur || qa.score <= 0) return;
      delete L[qa.t];
      showPlay(`📦 交付了委託「${qa.t}」`); logEvent('quest', '交付 ' + qa.t);
    }
    planCache.k = ''; nextCache.k = '';
    save(); renderTab();
  }
  // 開背包時讀到的委託（背包左邊人物屬性區）：讀到的都算接了；有打勾的階段算做完。
  // 讀到至少一個：之前自動記下、這次背包裡沒有的（大概交付了），移掉；你手動加的不動
  // 回傳一句給面板的話（readSheetNow 讀完屬性時接在後面，免得被蓋掉）
  let questRemoved = new Set();   // 你在路線頁按 ✕ 移除的：劇情裡還留著「委託：…」也不再自動記回來
  function questFromBag(lines) {
    const Q = Quest();
    if (!Q) return '';
    try { host.dataset.quest = JSON.stringify({ t: Date.now(), lines: lines.map(l => l.text) }); } catch (e) {}
    const found = Q.readBag(lines);
    if (!found.length) return '背包裡沒讀到委託';
    const L = questList(), names = found.map(f => f.t);
    for (const t of Object.keys(L)) if (L[t].acc && L[t].src !== 'manual' && !names.includes(t)) delete L[t];
    for (const f of found) {
      const c = L[f.t] || {};
      L[f.t] = Object.assign({}, c, { acc: true, done: Array.from(new Set((c.done || []).concat(f.done))), src: c.src === 'manual' ? 'manual' : 'bag', at: Date.now() });
      questRemoved.delete(f.t);
    }
    planCache.k = ''; nextCache.k = '';
    save(); renderTab();
    return '背包裡的委託：' + names.join('、');
  }
  function routeNextNow() {
    const R = Route(), from = fromLevel(), to = effTarget();
    if (!R || !from || !to || from === to) return null;
    const k = [from, to, (S.badLevels || []).join(','), S.avoidDecimal].join('|');
    if (nextCache.k !== k) nextCache = { k, v: R.nextHops(from, to, routeOpts()) };
    return nextCache.v;
  }
  const learnFn = () => (LM && S.learnOn !== false && Learn() ? (id, x, o) => Learn().itemMult(LM, id, x, o) : null);
  const useBoost = () => (LM && S.learnOn !== false && Learn() ? Learn().useBoost(LM) : 0);
  function saveLearn() { clearTimeout(learnSaveT); learnSaveT = setTimeout(() => { if (LM) chrome.storage.local.set({ hulinLearn: LM }).catch(() => {}); }, 1200); }
  const STYLE_TXT = {
    balance: '照現在的狀況選當下或短期最好的；商店和配點照「角色」裡的流派。',
    flee: '選項：會打起來的大扣分、繞開躲開的加分。戰鬥：一開打就先用逃脫技能（例如撤退路線），再逃跑。商店：逃跑、先攻、敏捷、感知優先。配點：敏捷→感知→體質…',
    fight: '選項：會打起來的加分、主動往有東西的地方走。戰鬥：技能和攻擊優先，體力 15% 以下才逃。商店：武器、護甲、修武器、力量／敏捷／體質優先。配點：力量→敏捷→體質…',
  };
  // 升級配點的順序：玩法模式不是均衡就照模式（逃跑避戰：敏捷→感知…；戰鬥：力量→敏捷→體質…），均衡照流派
  const statKey = () => (S.playstyle === 'flee' || S.playstyle === 'fight' ? S.playstyle : S.build || 'solo');
  const learnM = () => (LM && S.learnOn !== false && Learn() ? LM : null);
  // 實戰紀錄（lib/seen.js，存在 hulinSeen）：選了之後實際發生的事跟攻略不一樣就記下來。obs＝剛選完、正在等結果的那一筆
  let SEEN = {}, seenSaveT = null, obs = null;
  const Seen = () => globalThis.HulinSeen;
  function saveSeen() { clearTimeout(seenSaveT); seenSaveT = setTimeout(() => chrome.storage.local.set({ hulinSeen: SEEN }).catch(() => {}), 1200); }
  // 新房間紀錄（lib/sense.js，存在 hulinNovel）：攻略沒有的房間，記下所有選項、選了什麼、結果；也從結果學「哪些詞的選項比較好」
  let NOVEL = null, novelSaveT = null;
  const Sense = () => globalThis.HulinSense;
  function saveNovel() { clearTimeout(novelSaveT); novelSaveT = setTimeout(() => { if (NOVEL) chrome.storage.local.set({ hulinNovel: NOVEL }).catch(() => {}); }, 1200); }
  // 這個畫面是不是沒去過的房間：每個選項攻略都沒有資料、也沒有實戰紀錄
  const isNovel = r => !!(r && r.kind === 'choice' && r.options.length && Sense() && r.options.every(o => !Sense().isKnown(o) && !(o.hits || []).some(h => h.seen)));
  const levelLabel = () => (lastRes && lastRes.guide && lastRes.guide.level ? lastRes.guide.level.label : '');
  // 選了第 i 個選項：記下攻略原本的預期，等下一個畫面看實際結果
  function startObs(i) {
    const Sn = Seen(), o = lastRes && lastRes.options[i];
    if (!Sn || !o || !['choice'].includes(lastRes.kind)) return;
    obs = { title: o.title, lv: curLevelId, lvLabel: levelLabel(), pred: Sn.predOf(o), exit: lastRes.exit ? lastRes.exit.cur : null, sig: sigOf(lastRes), n: 0, t: Date.now() };
    const Sx = Sense();
    if (Sx && NOVEL && isNovel(lastRes)) {
      const ev = Sx.eventName(lastRes.story);
      obs.novel = Sx.noteRoom(NOVEL, { lv: curLevelId, lvLabel: levelLabel() || lastRes.levelText || '', ev, header: lastRes.header,
        opts: lastRes.options.map(x => ({ t: x.title, d: x.detail || '' })) });
      saveNovel();
      logEvent('novel', `新房間${ev ? '【' + ev + '】' : ''}：選「${String(o.title).slice(0, 14)}」`);
    }
  }
  // 新房間的結果（text 空的＝沒事）
  function novelOut(text) {
    const Sx = Sense();
    if (!Sx || !NOVEL || !obs || !obs.novel) return;
    const r = Sx.outcome(NOVEL, obs.novel, obs.title, text);
    if (r) { saveNovel(); showPlay(`📒 新房間記下來了：「${cut(obs.title, 12)}」→ ${r.out}`); }
  }
  // 每次分析完：畫面換了就讀結果；跟預期不一樣（或攻略沒寫）就記一筆
  function checkObs() {
    const Sn = Seen();
    if (!Sn || !obs || !lastRes || sigOf(lastRes) === obs.sig) return;
    if (Date.now() - obs.t > 120000 || obs.n >= 4) { obs = null; return; }
    obs.n++;
    const ctx = { exitBefore: obs.exit, kindNow: lastRes.kind, enemy: lastRes.combat && lastRes.combat.enemy, levelBefore: obs.lvLabel, levelNow: levelLabel() };
    let out = Sn.parseOutcome(lastRes.story || [], obs.title, ctx);
    // 直接進戰鬥時，戰鬥畫面上看不到「你決定」那一行
    if (!out && lastRes.kind === 'combat' && obs.n === 1 && Date.now() - obs.t < 30000) out = { ev: '', fight: true, enemy: ctx.enemy || '', eff: {}, got: [], st: [], to: '' };
    if (!out) return;
    if (Sn.isEmpty(out)) { if (lastRes.kind !== 'continue') { novelOut(''); obs = null; } return; }   // 「繼續」畫面可能下一頁才有結果
    novelOut(Sn.textOf(out, true));
    const r = Sn.record(SEEN, obs.lv, obs.title, obs.pred, out);
    if (r) { saveSeen(); logEvent('seen', `「${String(obs.title).slice(0, 14)}」→ ${r.text}`); if (r.unexpected) showPlay(`📝 記下來了：「${cut(obs.title, 12)}」→ ${r.text}（跟攻略不一樣）`); }
    else saveSeen();
    obs = null;
  }
  // 身上有哪幾類東西（水、食物、回體力、回理智、武器、膠帶、能治的狀態）；沒讀過背包＝不知道
  function learnHas() {
    const L = Learn(), H = globalThis.HulinShop;
    const inv = S.inv && (S.invFor === (S.charName || '') || similarName(S.invFor, S.charName)) ? S.inv : null;
    return L ? L.haves(inv, H && H.ready ? H.item : null) : null;
  }
  const learnEnv = () => ({ vitals: vitals || {}, has: learnHas() });
  const advCtx = () => Object.assign({}, S, { vitals, usedSkills: skillUse, skillMenuShut, prevKind: lastRes && lastRes.kind,
    seen: SEEN, novel: NOVEL, fleeScrolled: Date.now() - fleeScrollAt < 6000, learn: learnM(), has: learnM() ? learnHas() : null, fleeAt: learnM() ? Learn().fleeAt(LM) : undefined, routeNext: routeNextNow(), questCtx: questCtx() });
  // 記下這一步選了什麼（一局結束時回頭看）：i＝lastRes.options 的第幾個
  function logStep(i) {
    const L = Learn();
    if (!L || !LM || !curRun || !lastRes || i < 0 || !lastRes.options[i]) return;
    try { curRun.steps = L.pushStep(curRun.steps || [], L.makeStep(lastRes, i, learnEnv())); saveRuns(); } catch (e) { console.warn('[後室小幫手] 記錄選擇', e); }
  }

  // ---------- 儲存 ----------
  function save() { chrome.storage.local.set({ hulinSettings: S }); }
  async function load() {
    const o = await chrome.storage.local.get('hulinSettings');
    if (o.hulinSettings) S = Object.assign({}, DEFAULTS, o.hulinSettings, { stats: Object.assign({}, DEFAULTS.stats, o.hulinSettings.stats) });
    // 舊版預設六項都是 0，其實是「沒填」
    if (STATS.every(k => S.stats[k] === 0)) S.stats = Object.assign({}, DEFAULTS.stats);
    if (S.charName && !S.learnedFor) S.learnedFor = S.charName;
    if (!['off', 'hint', 'auto'].includes(S.mode)) S.mode = S.autoPlay ? 'auto' : S.auto ? 'hint' : 'off';
    applyModeFlags();
    globalThis.HulinOcr.setEngine(S.ocrEngine);
    globalThis.HulinOcr.setLowMem(S.lowMem);
    try { const r = await chrome.storage.local.get('hulinRuns'); runs = Array.isArray(r.hulinRuns) ? r.hulinRuns : []; } catch (e) { runs = []; }
    try { const r = await chrome.storage.local.get('hulinLearn'); LM = Learn() ? Learn().fix(r.hulinLearn) : null; } catch (e) { LM = Learn() ? Learn().create() : null; }
    try { const r = await chrome.storage.local.get('hulinSeen'); SEEN = r.hulinSeen && typeof r.hulinSeen === 'object' ? r.hulinSeen : {}; } catch (e) { SEEN = {}; }
    try { const r = await chrome.storage.local.get('hulinNovel'); NOVEL = Sense() ? Sense().fix(r.hulinNovel) : null; } catch (e) { NOVEL = Sense() ? Sense().create() : null; }
    if (!['main', 'route', 'avoid', 'learn'].includes(S.tab)) S.tab = 'main';
    curRun = runs.length && !runs[runs.length - 1].end ? runs[runs.length - 1] : null;
    // 上次沒正常結束、又已經超過 30 分鐘沒動靜（關掉分頁之類）：算中斷
    if (curRun) { const lt = curRun.ev.length ? curRun.ev[curRun.ev.length - 1].t : curRun.start; if (Date.now() - lt > 1800000) { curRun.end = lt; curRun.reason = '中斷'; curRun = null; chrome.storage.local.set({ hulinRuns: runs }); } }
  }
  function applyModeFlags() { S.auto = S.mode !== 'off'; S.autoPlay = S.mode === 'auto'; }

  // ---------- UI ----------
  const host = document.createElement('div');
  host.id = 'hulin-helper-host';
  host.style.cssText = 'position:fixed;z-index:2147483647;top:0;left:0;width:0;height:0;';
  const shadow = host.attachShadow({ mode: 'open' });
  // 遊戲（Unity）會攔鍵盤（例如 B 開背包），面板裡打字時不讓按鍵傳到遊戲
  for (const t of ['keydown', 'keyup', 'keypress']) {
    host.addEventListener(t, e => e.stopPropagation());
    window.addEventListener(t, e => { if (e.composedPath().includes(host)) e.stopImmediatePropagation(); }, true);
  }
  let needGrant = false;

  shadow.innerHTML = `
<style>
  /* 設計：後室的三樣東西 —— 濕地毯（底色）、壁紙黃（重點）、日光燈（文字）。
     重點只放一個地方：目前頁籤底下那條會發亮的「燈管」。其餘保持安靜：少框線，用深淺分層，推薦的那一列用左邊一條黃線標出來。 */
  :host { all: initial;
    --carpet: #17160f; --wall: #211f15; --wall2: #2c291b; --seam: #3f3a26;
    --paper: #d8c35a; --tube: #f4f1d8; --dust: #a39c7c;
    --ok: #93cf6e; --warn: #e9b949; --bad: #f08570; --info: #93c4ea;
    --font: "Noto Sans TC","Microsoft JhengHei UI","Microsoft JhengHei","PingFang TC",sans-serif; }
  .panel { position: fixed; width: 360px; max-height: 72vh; display: flex; flex-direction: column;
    background: var(--carpet); color: var(--tube); border: 1px solid var(--seam); border-radius: 12px;
    box-shadow: 0 10px 32px rgba(0,0,0,.6); font: 13px/1.55 var(--font); font-variant-numeric: tabular-nums; }
  .hidden { display: none !important; }

  /* 標題列：名稱、模式、工具 */
  .bar { display: flex; align-items: center; gap: 6px; padding: 7px 8px 7px 12px; cursor: move; user-select: none; }
  .bar b { flex: 1; min-width: 0; color: var(--paper); font-size: 13px; letter-spacing: .04em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  button { font: inherit; color: var(--tube); background: var(--wall2); border: 1px solid var(--seam); border-radius: 6px; padding: 3px 9px; cursor: pointer; }
  button:hover { border-color: var(--dust); }
  button:focus-visible, .inp:focus-visible, summary:focus-visible, .chip:focus-visible { outline: 2px solid var(--paper); outline-offset: 1px; }
  button.on { background: rgba(216,195,90,.16); border-color: var(--paper); color: var(--paper); }
  button.pri { background: var(--paper); border-color: var(--paper); color: #1b1905; font-weight: bold; }
  button.pri:hover { filter: brightness(1.08); }
  .bar .ib { background: transparent; border-color: transparent; padding: 2px 5px; border-radius: 6px; }
  .bar .ib:hover, .bar .ib.on { background: var(--wall2); border-color: var(--seam); }
  .modes { display: flex; background: var(--wall); border: 1px solid var(--seam); border-radius: 8px; padding: 2px; gap: 2px; }
  .modes button { border: 0; background: transparent; border-radius: 6px; padding: 2px 9px; color: var(--dust); white-space: nowrap; }
  .modes button:hover { color: var(--tube); }
  .modes button.on { background: var(--paper); color: #1b1905; font-weight: bold; }
  .modes #mAuto.on { background: var(--ok); }

  /* 頁籤：目前那一頁底下是一條發亮的燈管 */
  .tabs { display: flex; padding: 0 6px; border-bottom: 1px solid var(--seam); }
  .tabs button { flex: 1; position: relative; border: 0; border-radius: 0; background: transparent; color: var(--dust); padding: 6px 2px 8px; white-space: nowrap; }
  .tabs button:hover { color: var(--tube); border-color: transparent; }
  .tabs button.on { color: var(--tube); background: transparent; }
  .tabs button.on::after { content: ""; position: absolute; left: 14%; right: 14%; bottom: -1px; height: 2px; border-radius: 2px;
    background: var(--tube); box-shadow: 0 0 6px 1px rgba(244,241,216,.7), 0 0 14px 3px rgba(216,195,90,.45); }
  .tabs .dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--bad); margin-left: 3px; vertical-align: middle; }

  .body { overflow-y: auto; padding: 10px 12px; scrollbar-width: thin; scrollbar-color: var(--seam) transparent; }
  .foot { padding: 4px 12px 6px; border-top: 1px solid var(--seam); }
  .status { font-size: 11px; color: var(--dust); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .status.err { color: var(--bad); white-space: normal; }

  /* 文字的顏色 */
  .good { color: var(--ok); } .bad { color: var(--bad); } .mid { color: var(--warn); } .dim { color: var(--dust); } .gd { color: var(--info); }
  .p-hi { color: var(--ok); font-weight: bold; } .p-mid { color: var(--warn); font-weight: bold; } .p-lo { color: var(--bad); font-weight: bold; }
  .hint { font-size: 11px; color: var(--dust); line-height: 1.5; }
  .n { font-size: 12px; margin-top: 2px; }
  .line1 { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  ul { margin: 2px 0; padding-left: 18px; } li { margin: 1px 0; }
  pre { white-space: pre-wrap; font-size: 11px; color: var(--dust); background: #0f0e09; padding: 6px; border-radius: 6px; max-height: 200px; overflow: auto; }

  /* 區塊 */
  .sec { margin: 10px 0 0; }
  .sec h4 { margin: 0 0 4px; font-size: 12px; font-weight: bold; color: var(--dust); display: flex; align-items: center; gap: 6px; }
  .sum { background: var(--wall); border-left: 3px solid var(--paper); border-radius: 0 6px 6px 0; padding: 5px 9px; font-weight: bold; margin: 6px 0; }
  .playmsg { background: rgba(147,196,234,.1); border-left: 3px solid var(--info); border-radius: 0 6px 6px 0; padding: 5px 9px; margin-bottom: 6px; color: var(--info); font-size: 12px; }
  .warnbox { background: rgba(240,133,112,.1); border-left: 3px solid var(--bad); border-radius: 0 6px 6px 0; padding: 5px 9px; margin: 6px 0; color: #ffd0c5; font-size: 12px; }
  .goalbox { background: rgba(147,196,234,.1); border-left: 3px solid var(--info); border-radius: 0 6px 6px 0; padding: 5px 9px; margin: 6px 0; color: #d3e8f8; font-size: 12px; }
  .prog { height: 5px; background: var(--wall2); border-radius: 3px; overflow: hidden; margin-top: 3px; }
  .prog i { display: block; height: 100%; background: var(--paper); }

  /* 狀態列（樓層、體力、理智…） */
  .hud { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 8px; font-size: 12px; }
  .hud .fl { flex: 1 1 100%; display: flex; align-items: baseline; gap: 8px; color: var(--tube); font-weight: bold; font-size: 14px; }
  .hud .fl .line1 { flex: 1; min-width: 0; }
  .hud .who { flex: none; max-width: 40%; font-size: 12px; font-weight: normal; color: var(--dust); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .vb { display: inline-flex; align-items: center; gap: 3px; color: var(--dust); }
  .mb { display: inline-block; width: 26px; height: 5px; background: var(--wall2); border-radius: 3px; overflow: hidden; }
  .mb i { display: block; height: 100%; }
  .badge { font-size: 11px; border-radius: 4px; padding: 0 5px; margin-left: 6px; border: 1px solid currentColor; font-weight: normal; vertical-align: 1px; }

  /* 一列一個選項／商品：推薦的那一列左邊有黃線 */
  details.row, .opt { border-left: 3px solid transparent; border-radius: 0 6px 6px 0; margin: 3px 0; background: var(--wall); }
  details.row.best, .opt.best { border-left-color: var(--paper); background: var(--wall2); }
  details.row.avoid { border-left-color: var(--bad); }
  details.row > summary { display: flex; align-items: center; gap: 6px; padding: 4px 8px 4px 6px; cursor: pointer; list-style: none; }
  details.row > summary::-webkit-details-marker { display: none; }
  details.row > summary:hover { background: rgba(244,241,216,.04); }
  details.row .why { padding: 2px 9px 7px 30px; font-size: 12px; color: var(--dust); }
  details.row .why .n { margin-top: 1px; }
  .opt { padding: 5px 9px; } .opt .t { font-weight: bold; } .opt .c { font-size: 12px; margin-top: 2px; }
  .ic { width: 18px; text-align: center; flex: none; }
  .tt { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  details.row.best .tt { font-weight: bold; }
  .sp { font-size: 11px; color: var(--dust); flex: none; }
  .mk { font-size: 11px; flex: none; }
  .pill { position: relative; flex: none; display: inline-flex; align-items: center; justify-content: center; min-width: 44px; height: 16px;
    border-radius: 8px; background: var(--carpet); overflow: hidden; font-size: 11px; font-weight: normal; }
  .pill i { position: absolute; left: 0; top: 0; bottom: 0; }
  .pill b { position: relative; color: #fff; text-shadow: 0 0 2px #000, 0 0 2px #000; font-weight: normal; }
  .pill.p-hi i, .mb i.p-hi { background: #4f8a36; } .pill.p-mid i, .mb i.p-mid { background: #a07f1e; } .pill.p-lo i, .mb i.p-lo { background: #a8483a; }
  details.fold { margin-top: 4px; }
  details.fold > summary { cursor: pointer; font-size: 12px; color: var(--dust); }
  details.fold > summary:hover { color: var(--tube); }

  /* 卡片（路線、避開、習慣頁） */
  .card { background: var(--wall); border-radius: 8px; padding: 8px 10px; margin: 0 0 8px; }
  .card h5 { margin: 0 0 6px; font-size: 13px; color: var(--paper); display: flex; align-items: baseline; gap: 6px; }
  .card h5 .sub { font-weight: normal; color: var(--dust); font-size: 11px; margin-left: auto; text-align: right; }
  .inp, .set input[type=text], .set input[type=number], .set textarea, .set select {
    box-sizing: border-box; background: #0f0e09; color: var(--tube); border: 1px solid var(--seam); border-radius: 6px; padding: 4px 8px; font: inherit; }
  .inp { width: 100%; } .inp:focus, .set input:focus, .set textarea:focus, .set select:focus { outline: none; border-color: var(--paper); }
  .inp::placeholder, .set textarea::placeholder { color: #6f6a54; }
  .inrow { display: flex; gap: 6px; } .inrow .inp { flex: 1; min-width: 0; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
  .chip { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--seam); border-radius: 999px; padding: 1px 9px; font-size: 12px;
    background: var(--wall2); color: var(--tube); cursor: pointer; max-width: 100%; }
  .chip:hover { border-color: var(--dust); }
  .chip.red { border-color: rgba(240,133,112,.6); background: rgba(240,133,112,.12); color: #ffd0c5; }
  .chip.gold { border-color: var(--paper); background: rgba(216,195,90,.14); color: var(--paper); }
  .chip.on { border-color: var(--ok); background: rgba(147,207,110,.14); color: var(--ok); }
  .chip .x { color: var(--dust); } .chip .badge { margin-left: 2px; }
  .step { display: grid; grid-template-columns: 18px 1fr; gap: 0 8px; margin: 7px 0 0; }
  .step .no { width: 18px; height: 18px; border-radius: 50%; background: var(--wall2); color: var(--paper); font-size: 11px; display: flex; align-items: center; justify-content: center; margin-top: 2px; }
  .step .to { font-weight: bold; }
  .step .how { font-size: 12px; color: var(--info); }
  .step .bits, .bits { font-size: 11px; color: var(--dust); }
  .bar2 { display: flex; height: 8px; border-radius: 4px; overflow: hidden; background: var(--wall2); margin: 4px 0 6px; }
  .bar2 i { display: block; height: 100%; }
  .kv { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; font-size: 12px; margin: 2px 0; }
  .kv .sw { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 6px; }
  /* 失敗模式：名稱＋權重條 */
  .pt { margin: 7px 0 0; }
  .pt .ph { display: flex; align-items: baseline; gap: 8px; font-size: 12px; }
  .pt .ph b { flex: 1; min-width: 0; font-weight: normal; color: var(--tube); }
  .pt .ph span { color: var(--dust); font-size: 11px; white-space: nowrap; }
  .pt .pm { height: 4px; background: var(--wall2); border-radius: 2px; overflow: hidden; margin: 3px 0 2px; }
  .pt .pm i { display: block; height: 100%; background: var(--warn); }

  /* 設定頁 */
  .set details.grp { background: var(--wall); border-radius: 8px; margin: 0 0 6px; }
  .set details.grp > summary { cursor: pointer; padding: 6px 10px; color: var(--paper); font-weight: bold; list-style: none; display: flex; align-items: center; }
  .set details.grp > summary::-webkit-details-marker { display: none; }
  .set details.grp > summary::after { content: "＋"; margin-left: auto; color: var(--dust); font-weight: normal; }
  .set details.grp[open] > summary::after { content: "－"; }
  .set .gb { padding: 0 10px 9px; }
  .set label { display: block; margin: 7px 0 3px; color: var(--tube); }
  .set label.ck { display: flex; align-items: flex-start; gap: 6px; margin: 6px 0 0; cursor: pointer; }
  .set label.ck input { margin: 3px 0 0; accent-color: var(--paper); flex: none; }
  .set .sub { margin: 2px 0 0 20px; }
  .set input[type=text], .set textarea, .set select { width: 100%; }
  .set input[type=number] { width: 52px; padding: 2px 5px; }
  .set textarea { height: 70px; font-size: 12px; resize: vertical; }
  .set input[type=range] { width: 100%; accent-color: var(--paper); }
  .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px 8px; }
  .stats span { display: flex; align-items: center; justify-content: space-between; gap: 4px; }
  .acts { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 7px; }
  .savebar { position: sticky; bottom: -10px; display: flex; gap: 6px; padding: 8px 0 2px; background: linear-gradient(to top, var(--carpet) 70%, transparent); }
  input[type=checkbox] { accent-color: var(--paper); }

  /* 遊戲畫面上的標籤與懸浮窗 */
  .tag { position: fixed; pointer-events: none; transform: translateY(-50%); overflow: hidden;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; white-space: normal; word-break: break-all;
    font: 12px/1.4 var(--font); padding: 2px 9px; border-radius: 10px; color: var(--tube);
    background: rgba(23,22,15,.92); border: 1px solid var(--seam); box-shadow: 0 2px 8px rgba(0,0,0,.6); }
  .tag span { white-space: nowrap; } .tag span.long { white-space: normal; }
  .tag.one { -webkit-line-clamp: 1; }
  .tag.best { border-color: var(--paper); color: #fff3b8; }
  .tag.avoid { border-color: var(--bad); color: #ffd0c5; }
  .tag.goal { border-color: var(--info); color: #d3e8f8; }
  .tag.card { transform: none; }
  .float { position: fixed; width: 300px; max-height: 44vh; display: flex; flex-direction: column; background: var(--carpet); color: var(--tube);
    border: 1px solid var(--info); border-radius: 12px; box-shadow: 0 10px 32px rgba(0,0,0,.6); font: 12px/1.55 var(--font); }
  .float .fh { display: flex; align-items: center; gap: 6px; padding: 5px 6px 5px 11px; cursor: move; color: var(--info); font-weight: bold; user-select: none; border-bottom: 1px solid var(--seam); }
  .float .fh button { padding: 0 6px; background: transparent; border-color: transparent; color: var(--dust); }
  .float .fb { padding: 7px 11px 9px; overflow-y: auto; }
  .float .card { background: transparent; padding: 0; margin: 6px 0 0; } .float .card h5 { color: var(--tube); margin-bottom: 0; }
  @media (prefers-reduced-motion: no-preference) { .tabs button.on::after { transition: box-shadow .25s; } details.row, .chip, button { transition: border-color .12s, background-color .12s; } }
</style>
<div id="ov"></div>
<div class="float hidden" id="rf"><div class="fh" id="rfh"><span style="flex:1">往目標的路</span><button id="rfx" title="關掉（下次開背包再出現）">✕</button></div><div class="fb" id="rfb"></div></div>
<div class="panel">
  <div class="bar" id="bar">
    <b>後室小幫手</b>
    <span class="modes">
      <button id="mHint" title="提示：自動分析並在遊戲畫面上標出結果，不幫你點">提示</button>
      <button id="mAuto" title="全自動：幫你選選項、買東西、吃喝、合成，結束後開下一局">全自動</button>
    </span>
    <button class="ib" id="go" title="立即分析（Alt+Q）">🔍</button>
    <button class="ib" id="ref" title="查詢頁：委託、結局、怪物、配方">📚</button>
    <button class="ib" id="cfg" title="設定">⚙</button>
    <button class="ib" id="min" title="收合">—</button>
  </div>
  <div class="tabs" id="tabs">
    <button data-tab="main" title="目前畫面的選項與商店建議">分析</button>
    <button data-tab="route" title="想去哪個房間、怎麼走">路線</button>
    <button data-tab="avoid" title="不想去的房間或關鍵字">避開<span class="dot hidden" id="avoidDot"></span></button>
    <button data-tab="learn" title="從你的紀錄學到什麼">習慣</button>
  </div>
  <div class="body" id="body">
    <div id="vMain">
    <div class="playmsg hidden" id="playmsg"></div>
    <div class="hidden" id="syncBox" style="margin-bottom:6px"><button class="pri" id="syncBtn" style="width:100%" title="按 B 開背包，讀屬性和身上的東西，讀完關上">同步角色資訊</button></div>
    <div id="out"></div>
    </div>
    <div id="vRoute" class="hidden"></div>
    <div id="vAvoid" class="hidden"></div>
    <div id="vLearn" class="hidden"></div>
    <div class="set hidden" id="set">
      <details class="grp" open><summary>角色</summary><div class="gb">
        <label>名稱（自動偵測）</label>
        <input type="text" id="charName" placeholder="偵測中…">
        <label>屬性加值（空白＝自動學）</label>
        <div class="stats" id="stats"></div>
        <div class="hint" id="learnedTxt"></div>
        <div class="acts"><button id="readSheet" title="按 B 開背包讀，讀完關上">讀角色屬性</button><button id="spendStat" title="開背包，照玩法模式／流派的順序加一點屬性">加一點屬性</button><button id="clrLearn">清除學到的加值</button></div>
        <label class="ck"><input type="checkbox" id="autoSheet"><span>缺屬性時同步<div class="hint">全自動：自己開背包讀。提示：顯示「同步」按鈕。</div></span></label>
        <label>流派</label>
        <select id="build"><option value="solo">單人求生（敏捷→感知→智力）</option><option value="support">多人輔助（魅力→感知→智力）</option><option value="combat">戰鬥（力量→敏捷→體質）</option></select>
        <div class="hint">影響商店優先度、開局裝備、升級配點。</div>
      </div></details>
      <details class="grp"><summary>顯示</summary><div class="gb">
        <label class="ck"><input type="checkbox" id="offOn"><span>只在按 🔍 或 Alt+Q 時分析</span></label>
        <label class="ck"><input type="checkbox" id="compactOn"><span>精簡顯示（一行一項，點開看理由）</span></label>
        <label class="ck"><input type="checkbox" id="overlayOn"><span>在遊戲畫面上標出結果與推薦</span></label>
        <label class="ck"><input type="checkbox" id="notifyOn"><span>暫停或結束時發桌面通知</span></label>
      </div></details>
      <details class="grp" open><summary>玩法模式</summary><div class="gb">
        <select id="playstyle"><option value="balance">均衡（看當下狀況選最好的）</option><option value="flee">逃跑避戰（躲開敵人、點敏捷和感知）</option><option value="fight">戰鬥（主動打怪、點力量／敏捷／體質）</option></select>
        <div class="hint" id="playstyleTxt"></div></div>
      </details>
      <details class="grp"><summary>全自動</summary><div class="gb">
        <label class="ck"><input type="checkbox" id="autoBuy"><span>商店自動購買</span></label>
        <label class="ck"><input type="checkbox" id="autoCraft"><span>自動合成划算的配方</span></label>
        <label class="ck"><input type="checkbox" id="autoQte"><span>遇到 QTE 自動按（提示模式也會按）</span></label>
        <label class="ck"><input type="checkbox" id="autoLoop"><span>結束後自動開下一局</span></label>
        <label class="ck"><input type="checkbox" id="questAuto"><span>自動解委託<div class="hint">看到委託就接、往委託的樓層走、做完優先選「回去找○○（交付）」。</div></span></label>
        <label class="ck"><input type="checkbox" id="combatManual"><span>戰鬥時切回手動<div class="hint">戰鬥中不幫你點，照樣顯示建議；打完回到一般畫面就自動接著玩。</div></span></label>
        <label class="ck"><input type="checkbox" id="dangerPause"><span>危險時暫停，切回提示</span></label>
        <div class="hint sub">體力 ≤ <input type="number" id="dangerHp" min="0" max="90">%　理智 ≤ <input type="number" id="dangerSan" min="0" max="90">%　畫面 <input type="number" id="stuckSec" min="30" max="1800" step="30"> 秒沒變</div>
        <label class="ck"><input type="checkbox" id="autoUse"><span>自動吃喝、用道具</span></label>
        <div class="hint sub">體力 ≤ <input type="number" id="useHp" min="0" max="95">%　理智 ≤ <input type="number" id="useSan" min="0" max="95">%<br>飢餓 ≤ <input type="number" id="useFood" min="0" max="95">%　口渴 ≤ <input type="number" id="useWater" min="0" max="95">%</div>
        <label>點選前倒數 <input type="number" id="playDelay" min="0" max="10" step="0.5"> 秒</label>
      </div></details>
      <details class="grp"><summary>文字辨識</summary><div class="gb">
        <label>引擎</label>
        <select id="ocrEngine"><option value="tesseract">Tesseract（預設）</option><option value="paddle">PaddleOCR（較準；有顯示卡時最快）</option><option value="paddle-cpu">PaddleOCR 只用 CPU（顯示卡版卡頓時）</option></select>
        <label>辨識範圍上緣 <span id="topVal"></span></label>
        <input type="range" id="top" min="0.15" max="0.75" step="0.01">
        <div class="hint">讀不到選項時調小。</div>
        <label class="ck"><input type="checkbox" id="lowMemOn"><span>省記憶體模式<div class="hint" id="lowMemTxt">辨識常失敗、或電腦記憶體小時勾這個：只開 1 個辨識 worker、截圖縮小、攻略資料只載目前這一層、PaddleOCR 只用顯示卡版。重新整理遊戲頁後完全生效。</div></span></label>
        <label class="ck"><input type="checkbox" id="raw"><span>顯示辨識原文（除錯）</span></label>
        <div class="acts"><button id="reloadExt" title="改了小幫手的程式後按這裡：重新載入擴充功能，並直接接回這個遊戲分頁（不用按 F5）">重新載入小幫手</button></div>
      </div></details>
      <details class="grp"><summary>自訂規則</summary><div class="gb">
        <div class="hint">一行一條：關鍵字1,關鍵字2 | 分數 | 說明</div>
        <textarea id="rules" placeholder="施工中 | -1 | 上次進去被困住&#10;販賣機,商店 | 1 | 可以補給"></textarea>
        <div class="hint">不想去的房間請到「避開」頁籤設定。</div>
      </div></details>
      <details class="grp"><summary>紀錄</summary><div class="gb">
        <div class="acts"><button id="showRuns">掛機紀錄</button><span class="hint" id="runsTxt"></span></div>
        <div id="runsBox" class="hidden"></div>
        <div class="acts"><button id="readInv">讀背包</button><span class="hint" id="invTxt"></span></div>
      </div></details>
      <div class="savebar"><button class="pri" id="saveCfg" style="flex:1">儲存設定</button></div>
    </div>
  </div>
  <div class="foot" id="foot"><div class="status" id="status"></div></div>
</div>`;

  const $ = id => shadow.getElementById(id);
  const panel = shadow.querySelector('.panel');

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function pcls(p) { return p >= 0.7 ? 'p-hi' : p >= 0.4 ? 'p-mid' : 'p-lo'; }
  function pct(p) { return Math.round(p * 100) + '%'; }

  function applyLayout() {
    host.classList.toggle('hidden', !S.visible);
    host.style.display = S.visible ? '' : 'none';
    panel.style.right = S.pos.right + 'px';
    panel.style.top = S.pos.top + 'px';
    $('body').classList.toggle('hidden', S.collapsed);
    $('tabs').classList.toggle('hidden', S.collapsed);
    $('foot').classList.toggle('hidden', S.collapsed);
    $('min').textContent = S.collapsed ? '＋' : '—';
    const tab = setOpen ? 'set' : S.tab;
    for (const [v, t] of [['vMain', 'main'], ['vRoute', 'route'], ['vAvoid', 'avoid'], ['vLearn', 'learn'], ['set', 'set']]) $(v).classList.toggle('hidden', tab !== t);
    shadow.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    $('cfg').classList.toggle('on', setOpen);
    $('mHint').classList.toggle('on', S.mode === 'hint');
    $('mAuto').classList.toggle('on', S.mode === 'auto');
    $('offOn').checked = S.mode === 'off';
  }

  // ---------- 頁籤 ----------
  let setOpen = false;
  function showTab(t) {
    setOpen = t === 'set';
    if (!setOpen) { S.tab = t; save(); }
    applyLayout();
    if (t === 'set') renderSettings();
    renderTab();
  }
  function renderTab() {
    if (setOpen || S.collapsed) return;
    try {
      if (S.tab === 'route') renderRoute();
      else if (S.tab === 'avoid') renderAvoid();
      else if (S.tab === 'learn') renderLearn();
    } catch (e) { console.warn('[後室小幫手] 頁籤', e); }
  }
  const lvBadge = lv => (lv && lv.danger ? `<span class="badge ${/高/.test(lv.danger) ? 'bad' : /中/.test(lv.danger) ? 'mid' : 'good'}">${esc(lv.danger.replace('极', '極'))}</span>` : '');
  // 一步路線的 HTML（頁籤和懸浮窗共用）
  function stepHtml(st, i, brief) {
    const R = Route(), d = R.describe(st.edge), lv = R.level(st.to);
    const bits = d.bits.slice();
    if (d.sign && !brief) bits.unshift('看到：' + cut(d.sign, 34));
    if (R.isAvoided(lv, S.badLevels)) bits.unshift('🚫 在避開清單上');
    let alts = '';
    if (!brief && st.alts.length) alts = `<details class="fold"><summary>其他走法 ${st.alts.length} 種</summary>${st.alts.map(a => { const x = R.describe(a); return `<div class="bits">・${esc(x.how)}${x.bits.length ? '（' + esc(x.bits.join('；')) + '）' : ''}</div>`; }).join('')}</details>`;
    return `<div class="step"><span class="no">${i + 1}</span><div><div class="to">→ ${esc(lv.label)}${lvBadge(lv)}</div><div class="how">${esc(d.how)}</div>` +
      (bits.length ? `<div class="bits">${esc(bits.join('；'))}</div>` : '') + alts + '</div></div>';
  }
  const sameRoute = (a, b) => a && b && a.steps.length === b.steps.length && a.steps.every((x, i) => x.to === b.steps[i].to && x.edge.ev === b.steps[i].edge.ev && x.edge.oi === b.steps[i].edge.oi);
  function routesNow() {
    const R = Route(), from = fromLevel(), to = effTarget();
    if (!R || !from || !to || !R.level(from) || !R.level(to)) return null;
    return { from, to, fast: R.route(from, to, Object.assign({ mode: 'fast' }, routeOpts())), safe: R.route(from, to, Object.assign({ mode: 'safe' }, routeOpts())) };
  }
  function routeCards(brief) {
    const R = Route(), x = routesNow();
    if (!x) return '';
    if (x.from === x.to) return '<div class="goalbox">🎯 已經到了。</div>';
    if (!x.fast && !x.safe) return '<div class="warnbox">攻略裡找不到從這一層過去的路。</div>';
    const card = (ic, name, r, note) => `<div class="card"><h5>${ic} ${name}<span class="sub">換 ${r.hops} 層${note || ''}</span></h5>${r.steps.slice(0, brief ? 3 : 99).map((st, i) => stepHtml(st, i, brief)).join('')}${brief && r.steps.length > 3 ? `<div class="bits">…還有 ${r.steps.length - 3} 步，看「路線」頁籤</div>` : ''}</div>`;
    if (sameRoute(x.fast, x.safe)) return card('⚡', '最快也最穩', x.fast);
    let h = '';
    if (x.safe) h += card('🛡', '最穩', x.safe, '，少靠運氣、避開危險層');
    if (x.fast) h += brief && x.safe ? `<div class="bits">⚡ 最快（換 ${x.fast.hops} 次）：${esc(x.fast.steps.map(st => R.level(st.to).label.replace(/^Level\s*/, 'L')).join(' → '))}</div>` : card('⚡', '最快', x.fast);
    return h;
  }
  function setTarget(id, quest) {
    S.routeTarget = id || ''; S.routeQuest = quest || ''; floatShut = false;
    if (id) S.questRoute = false;   // 手動設了目標：委託路線先關掉
    save();
    if (lastRaw) { lastRes = Adv.analyze(lastRaw.main, lastRaw.header, advCtx()); render(); }
    renderTab(); updateFloat();
  }
  const lvShortId = id => { const R = Route(), lv = R && R.level(id); return lv ? lv.label.replace(/^Level\s*/, 'L').replace(/\s*·.*$/, '') : id; };
  // 路線頁的委託區：手上的委託（階段可以點來打勾）、加入委託的清單
  function renderQuests(R) {
    const Q = Quest();
    $('rtQGo').classList.toggle('pri', !!S.questRoute);
    $('rtQGo').textContent = S.questRoute ? '任務目標樓層：開' : '任務目標樓層';
    if (!Q) { $('rtQList').innerHTML = '<div class="hint">委託資料載入中…</div>'; return; }
    const L = questList(), names = Object.keys(L);
    $('rtQSub').textContent = names.length ? `${names.length} 個` : '';
    $('rtQList').innerHTML = names.length ? names.map(t => {
      const q = Q.get(t), v = L[t];
      if (!q) return '';
      const done = v.done || [];
      const st = q.stages.map(x => `<span class="chip${done.includes(x.i) ? ' gold' : ''}" data-qt="${esc(t)}" data-qs="${x.i}" title="${esc(x.text)}（點一下切換做完／沒做完）">${done.includes(x.i) ? '✔' : '○'} ${esc(x.label.replace(/^\d+\s*·\s*/, ''))}${x.levels.length ? '：' + esc(x.levels.map(lvShortId).join('／')) : ''}</span>`).join('');
      return `<div class="qrow" style="margin:6px 0"><div><b>${esc(t)}</b> <span class="chip${v.acc ? '' : ' red'}" data-qacc="${esc(t)}" title="點一下切換">${v.acc ? '已接' : '還沒接'}</span> <span class="chip" data-qx="${esc(t)}" title="移除這個委託">✕</span></div><div class="chips">${st}</div></div>`;
    }).join('') : `<div class="hint">還沒有委託。${S.questAuto !== false ? '全自動會自動接；' : ''}也可以從下面加入，或按「從背包讀委託」。</div>`;
    if (!$('rtQAdd').firstChild) $('rtQAdd').innerHTML = Q.all().map(q => `<span class="chip" data-qadd="${esc(q.t)}" title="${esc(q.goal)}">${'★'.repeat(Math.min(5, q.stars))} ${esc(q.t)}</span>`).join('');
  }
  // 委託路線：每一站在哪一層、做什麼；第一段怎麼走（下面接 routeCards）
  function questPlanHtml(R) {
    const Q = Quest();
    if (!Q) return '';
    if (!questItems().length) return '<div class="hint">「任務目標樓層」開著，但手上沒有委託：從上面加入，或按「從背包讀委託」。</div>';
    if (!fromLevel()) return '<div class="warnbox">還不知道你在哪一層。進遊戲分析一次，或手動填出發的樓層。</div>';
    const p = questPlanNow(), cur = questStop();
    if (!p) return '';
    const IC = { accept: '📜', stage: '🎯', deliver: '📦' };
    let h = `<div class="card"><h5>🗺 委託路線<span class="sub">${p.stops.length} 站</span></h5>`;
    p.stops.forEach((s, k) => {
      const q = Q.get(s.t), lv = R.level(s.level);
      const what = s.kind === 'accept' ? `接「${s.t}」：${q.accept.event ? `事件「${q.accept.event}」` : `找${q.giver}`}`
        : s.kind === 'deliver' ? `交付「${s.t}」：遇到「${s.back || '回去找委託人'}」就選，沒遇到就走回這一層`
        : `「${s.t}」${s.stage.label}：${cut(s.stage.text.replace(/；?執行事件尚未接入.*$/, '').replace(/；?相關事件為.*$/, ''), 40)}`;
      const bits = [];
      if (s.alts.length) bits.push('也可以在 ' + s.alts.map(lvShortId).join('、'));
      if (s.noRoute) bits.push('⚠ 攻略裡找不到過去的路');
      else bits.push(k === 0 && s.cost === 0 ? '就在這一層' : `路程 ${s.cost}`);
      h += `<div class="step"><span class="no">${k + 1}</span><div><div class="to">${IC[s.kind]} ${esc(lv ? lv.label : s.level)}${lvBadge(lv)}${cur === s ? ' <span class="chip gold">下一站</span>' : ''}</div><div class="how">${esc(what)}</div><div class="bits">${esc(bits.join('；'))}</div></div></div>`;
    });
    for (const n of p.notes) h += `<div class="bits">・${esc(n)}</div>`;
    h += '<div class="bits">階段不限順序，每段挑最近的那一層。這一層待了 4 分鐘還沒做完，會先去下一站。</div></div>';
    if (cur && cur.level !== fromLevel()) h += routeCards(false);
    return h;
  }
  // 路線頁：輸入框只建一次（重畫時不會掉游標），其他部分重畫
  function renderRoute() {
    const v = $('vRoute'), R = Route();
    if (!R) { v.innerHTML = `<div class="hint">${guideErr ? '攻略資料庫載入失敗：' + esc(guideErr) : '攻略資料庫載入中…'}</div>`; return; }
    if (!$('rtTo')) {
      v.innerHTML = `<div class="card"><h5>📜 委託<span class="sub" id="rtQSub"></span></h5>
        <div class="acts"><button id="rtQGo" title="依手上的委託和目前的樓層，排出把委託做完的路線">任務目標樓層</button><button id="rtQBag" title="按 B 開背包，讀左邊人物屬性區的委託">從背包讀委託</button></div>
        <div id="rtQList"></div>
        <details class="fold" data-k="qadd"><summary>＋ 加入委託（還沒接的會先排去接）</summary><div class="chips" id="rtQAdd"></div></details></div>
        <div class="card"><h5>想去哪裡</h5>
        <input class="inp" id="rtTo" placeholder="層號或名稱：37、0.5、停車">
        <div class="chips" id="rtSug"></div><div id="rtGoal"></div></div>
        <div class="card"><h5>從哪裡出發<span class="sub" id="rtAuto"></span></h5>
        <input class="inp" id="rtFrom" placeholder="空白＝目前的樓層"><div class="chips" id="rtFromSug"></div></div>
        <div id="rtOut"></div>
        <label class="hint" style="display:flex;gap:6px;margin:2px 0 6px"><input type="checkbox" id="rtFloat"><span>開背包時，在遊戲畫面上顯示路線</span></label>
        <div class="hint">用攻略資料算（2026-11-09）。轉層／出口要出口進度滿才出現，其他事件要剛好遇到。通往目標的選項會標 🎯。</div>`;
      const sug = (inp, box, pick) => {
        const draw = () => { box.innerHTML = R.findLevels(inp.value, 6).map(l => `<span class="chip" data-id="${esc(l.id)}">${esc(l.label)}${lvBadge(l)}</span>`).join(''); };
        inp.oninput = draw;
        inp.onkeydown = e => { if (e.key === 'Enter') { const l = R.findLevels(inp.value, 1)[0]; if (l) { pick(l.id); inp.value = ''; box.innerHTML = ''; } } };
        box.onclick = e => { const c = e.target.closest('.chip'); if (c) { pick(c.dataset.id); inp.value = ''; box.innerHTML = ''; } };
      };
      sug($('rtTo'), $('rtSug'), id => setTarget(id));
      sug($('rtFrom'), $('rtFromSug'), id => { S.routeFrom = id; save(); setTarget(S.routeTarget, S.routeQuest); });
      $('rtFloat').onchange = () => { S.routeFloat = $('rtFloat').checked; save(); updateFloat(); };
      $('rtGoal').onclick = e => { if (e.target.closest('[data-clear]')) setTarget(''); };
      $('rtAuto').parentNode.parentNode.addEventListener('click', e => { if (e.target.closest('[data-auto]')) { S.routeFrom = ''; save(); setTarget(S.routeTarget, S.routeQuest); } });
      const questChanged = () => { planCache.k = ''; nextCache.k = ''; save(); if (lastRaw) { lastRes = Adv.analyze(lastRaw.main, lastRaw.header, advCtx()); render(); } renderTab(); updateFloat(); };
      $('rtQGo').onclick = () => { S.questRoute = !S.questRoute; if (S.questRoute) { S.routeTarget = ''; S.routeQuest = ''; } questChanged(); };
      $('rtQBag').onclick = () => readSheetNow(true);
      $('rtQAdd').onclick = e => {
        const c = e.target.closest('[data-qadd]'); if (!c) return;
        const L = questList();
        if (!L[c.dataset.qadd]) L[c.dataset.qadd] = { acc: false, done: [], src: 'manual', at: Date.now() };
        S.questRoute = true; S.routeTarget = ''; S.routeQuest = '';
        questChanged();
      };
      $('rtQList').onclick = e => {
        const L = questList();
        const x = e.target.closest('[data-qx]'), a = e.target.closest('[data-qacc]'), st = e.target.closest('[data-qs]');
        if (x) { delete L[x.dataset.qx]; questRemoved.add(x.dataset.qx); }
        else if (a && L[a.dataset.qacc]) L[a.dataset.qacc].acc = !L[a.dataset.qacc].acc;
        else if (st && L[st.dataset.qt]) {
          const d = L[st.dataset.qt].done || (L[st.dataset.qt].done = []), i = Number(st.dataset.qs), k = d.indexOf(i);
          if (k >= 0) d.splice(k, 1); else d.push(i);
          L[st.dataset.qt].acc = true;
        } else return;
        questChanged();
      };
    }
    $('rtFloat').checked = S.routeFloat !== false;
    const cur = R.level(curLevelId), man = R.level(S.routeFrom);
    $('rtAuto').innerHTML = man ? `${esc(man.label)} <span class="chip" data-auto="1">改回自動</span>` : cur ? `目前：${esc(cur.label)}` : '還沒讀到樓層';
    const tg = R.level(S.routeTarget);
    $('rtGoal').innerHTML = tg ? `<div class="chips"><span class="chip gold" data-clear="1" title="點一下取消目標">🎯 ${esc(tg.label)}${lvBadge(tg)}${S.routeQuest ? `　<span class="dim">委託「${esc(S.routeQuest)}」</span>` : ''} <span class="x">✕</span></span></div>` : '<div class="hint" style="margin-top:5px">輸入後按 Enter，或點建議。</div>';
    renderQuests(R);
    let h = '';
    if (!S.routeTarget && (S.questRoute || questOn())) h += questPlanHtml(R);
    if (tg && !fromLevel()) h = '<div class="warnbox">還不知道你在哪一層。進遊戲分析一次，或手動填出發的樓層。</div>';
    else if (tg) h = routeCards(false);
    if (tg) {
      const ins = R.entrances(S.routeTarget, routeOpts()).slice(0, 10);
      h += `<div class="card"><h5>直達「${esc(tg.name)}」的入口<span class="sub">${ins.length} 層</span></h5>` +
        (ins.length ? ins.map(x => { const d = R.describe(x.best); return `<details class="fold"><summary>${esc(x.level.label)}${lvBadge(x.level)}　<span class="dim">${x.count} 種走法</span></summary><div class="bits">${esc(d.how)}${d.bits.length ? '（' + esc(d.bits.join('；')) + '）' : ''}</div></details>`; }).join('') : '<div class="hint">攻略裡沒有直達的入口。</div>') + '</div>';
    }
    $('rtOut').innerHTML = h;
  }

  // 避開頁
  function renderAvoid() {
    const v = $('vAvoid'), R = Route();
    if (!$('avIn')) {
      v.innerHTML = `<div class="card"><h5>不想去的房間、不想碰的字</h5>
        <div class="inrow"><input class="inp" id="avIn" placeholder="37、管道夢境、鏡子"><button class="pri" id="avAdd">加入</button></div>
        <div class="chips" id="avSug"></div><div class="chips" id="avList"></div>
        <label class="hint" style="display:flex;gap:6px;margin-top:8px"><input type="checkbox" id="avDec"><span>也避開小數點層（0.01 這類支線）</span></label></div>
        <div id="avNow"></div>
        <div class="hint">層號、樓層名稱比對「會去哪一層」；其他字比對選項、事件名稱和攻略結果。<br>命中會標 🚫 並扣分，全自動盡量不選，路線也會繞開。</div>`;
      const add = t => { t = String(t || '').trim(); if (!t) return; S.badLevels = (S.badLevels || []).filter(x => x !== t).concat(t); avoidChanged(); $('avIn').value = ''; $('avSug').innerHTML = ''; };
      $('avAdd').onclick = () => add($('avIn').value);
      $('avIn').onkeydown = e => { if (e.key === 'Enter') add($('avIn').value); };
      $('avIn').oninput = () => { const R2 = Route(); $('avSug').innerHTML = R2 ? R2.findLevels($('avIn').value, 5).map(l => `<span class="chip" data-v="${esc(l.name)}">＋ ${esc(l.label)}</span>`).join('') : ''; };
      $('avSug').onclick = e => { const c = e.target.closest('.chip'); if (c) add(c.dataset.v); };
      $('avList').onclick = e => { const c = e.target.closest('.chip'); if (c) { S.badLevels = (S.badLevels || []).filter(x => x !== c.dataset.v); avoidChanged(); } };
      $('avDec').onchange = () => { S.avoidDecimal = $('avDec').checked; avoidChanged(); };
    }
    $('avDec').checked = S.avoidDecimal !== false;
    const list = S.badLevels || [];
    $('avList').innerHTML = list.length ? list.map(x => `<span class="chip red" data-v="${esc(x)}" title="點一下移除">${esc(x)} <span class="x">✕</span></span>`).join('') : '<span class="hint">還沒有項目。</span>';
    const w = (lastRes && lastRes.avoidWarn) || [];
    $('avNow').innerHTML = w.length ? `<div class="warnbox">這個畫面命中 ${w.length} 個：${w.map(x => `<div>・${esc(cut(x.title, 20))}：${esc(x.why)}</div>`).join('')}</div>` : '';
  }
  function avoidChanged() {
    save(); nextCache.k = '';
    if (lastRaw) { lastRes = Adv.analyze(lastRaw.main, lastRaw.header, advCtx()); render(); }
    renderTab(); updateFloat();
  }

  // 習慣頁
  const CAUSE_UI = { hp: ['體力歸零', '#d0604c'], san: ['理智歸零', '#6f9fdb'], water: ['口渴', '#4fb8c9'], food: ['飢餓', '#d1a84a'], other: ['其他', '#8a8170'] };
  function renderLearn() {
    const v = $('vLearn'), L = Learn();
    if (!L || !LM) { v.innerHTML = '<div class="hint">習慣學習還沒準備好。</div>'; return; }
    const H = globalThis.HulinShop, on = S.learnOn !== false;
    const pats = L.patterns(LM), pn = id => (pats.find(p => p.id === id) || { name: id }).name;
    let h = `<div class="card"><h5>從你的紀錄學<span class="sub">${LM.total} 局</span></h5>
      <label style="display:flex;gap:6px"><input type="checkbox" id="lnOn" ${on ? 'checked' : ''}><span>用學到的結果調整推薦</span></label>
      <div class="hint">每一局結束時回頭看：做過下面哪些事、最後有沒有出事。有就把那一項調高，沒事就慢慢調回來。只存在這台電腦。</div></div>`;
    // 上一局
    if (LM.last) {
      const la = LM.last;
      h += `<div class="card"><h5>上一局<span class="sub">${la.guess ? '猜的，可以改' : '已確認'}</span></h5><div class="chips" id="lnFix" style="margin-top:0">` +
        Object.keys(CAUSE_UI).map(k => `<span class="chip${la.cause === k ? ' on' : ''}" data-c="${k}">${esc(CAUSE_UI[k][0])}</span>`).join('') + `<span class="chip${!la.cause ? ' on' : ''}" data-c="">沒倒下</span></div>`;
      if (la.top && la.top.length) h += '<div class="hint" style="margin-top:7px">回頭看，責任最大的幾步：</div>' + la.top.map(x => `<div class="kv"><span>第 ${x.i} 步「${esc(cut(x.title, 12))}」${x.hurt ? ' <span class="bad">受傷</span>' : ''}</span><span class="dim">${esc(x.ids.map(pn).join('、'))}</span></div>`).join('');
      else h += `<div class="hint" style="margin-top:7px">${la.steps && la.steps.length ? '這一局沒有做清單上的事。' : '這一局沒有選擇紀錄（要在提示或全自動模式下玩）。'}</div>`;
      h += '</div>';
    }
    // 失敗模式
    const act = pats.filter(p => p.seen > 0), idle = pats.filter(p => !p.seen);
    h += `<div class="card"><h5>你常這樣出事<span class="sub">${act.length}/${pats.length} 種發生過</span></h5>`;
    if (!act.length) h += '<div class="hint">還沒有紀錄。玩完一局就會開始。</div>';
    for (const p of act) h += `<div class="pt" title="${esc(p.src)}"><div class="ph"><b>${esc(p.name)}</b><span>${p.seen} 局做過，${p.bad} 局出事</span></div><div class="pm"><i style="width:${Math.round(p.w * 100)}%"></i></div><div class="bits">${p.w >= 0.05 ? '→ ' + esc(p.fix) : '影響還很小'}</div></div>`;
    if (idle.length) h += `<details class="fold" data-k="idle"><summary>還沒發生的 ${idle.length} 種</summary>${idle.map(p => `<div class="bits" title="${esc(p.src)}">・${esc(p.name)}　→ ${esc(p.fix)}</div>`).join('')}</details>`;
    const fa = L.fleeAt(LM), ub = L.useBoost(LM);
    if (on && (fa > 0.36 || ub > 0)) h += `<div class="hint" style="margin-top:7px">${fa > 0.36 ? `戰鬥中體力 ≤ ${Math.round(fa * 100)}% 就逃（原本 35%）。` : ''}${ub > 0 ? `全自動用道具的門檻 +${ub}%。` : ''}</div>`;
    h += '</div>';
    // 每一局怎麼結束
    const parts = Object.keys(CAUSE_UI).map(k => [k, LM.deaths[k] || 0]).concat([['alive', LM.alive || 0]]);
    const tot = parts.reduce((a, x) => a + x[1], 0);
    if (tot >= 0.5) {
      h += '<div class="card"><h5>每一局怎麼結束</h5><div class="bar2">' + parts.map(([k, n]) => `<i style="width:${n / tot * 100}%;background:${k === 'alive' ? '#4f8a36' : CAUSE_UI[k][1]}"></i>`).join('') + '</div>';
      for (const [k, n] of parts) if (n >= 0.05) h += `<div class="kv"><span><span class="sw" style="background:${k === 'alive' ? '#4f8a36' : CAUSE_UI[k][1]}"></span>${k === 'alive' ? '沒倒下' : CAUSE_UI[k][0]}</span><span>${Math.round(n / tot * 100)}%</span></div>`;
      h += '</div>';
    }
    // 商店
    if (H && H.ready) {
      const ids = [...new Set(['almond_water', 'bottled_water', 'canned_food', 'bandage', 'first_aid', 'sedative', 'antibiotics', 'duct_tape'].concat(Object.keys(LM.items)))];
      const rows = ids.map(id => ({ id, m: L.itemMult(on ? LM : null, id, H.item(id), {}) })).filter(x => H.item(x.id) && x.m.k !== 1).sort((a, b) => b.m.k - a.m.k);
      if (rows.length) h += '<div class="card"><h5>商店優先度的變化</h5>' + rows.map(x => `<div class="kv"><span>${itemIcon(x.id)} ${esc(itemName(x.id))}</span><span class="${x.m.k > 1 ? 'good' : 'bad'}">×${x.m.k.toFixed(2)}</span></div><div class="bits">${esc(String(x.m.why || '').replace(/^📈 /, '').replace(/（×[\d.]+）$/, ''))}</div>`).join('') + '</div>';
    }
    const its = Object.entries(LM.items).filter(([, x]) => x.buy + x.use + x.left >= 0.3).sort((a, b) => b[1].buy - a[1].buy).slice(0, 10);
    if (its.length) h += '<div class="card"><h5>買了、用了<span class="sub">近期加權</span></h5>' + its.map(([id, x]) => `<div class="kv"><span>${itemIcon(id)} ${esc(itemName(id))}</span><span class="dim">買 ${x.buy.toFixed(1)}　用 ${x.use.toFixed(1)}　剩 ${x.left.toFixed(1)}</span></div>`).join('') + '</div>';
    const pk = LM.picks, pt = pk.follow + pk.differ;
    if (pt) {
      const ks = Object.entries(pk.kinds).filter(([, o]) => o.seen >= 3).sort((a, b) => b[1].seen - a[1].seen).slice(0, 8);
      h += `<div class="card"><h5>你自己點的<span class="sub">${pt} 次，${Math.round(pk.follow / pt * 100)}% 跟推薦一樣</span></h5>` +
        ks.map(([k, o]) => { const a = L.kindAdjust(LM, k); return `<div class="kv"><span>${esc(k.replace('檢定:', '') + (k.startsWith('檢定:') ? '檢定' : ''))}</span><span class="dim">${o.pick}/${o.seen}${a ? `　<span class="${a.adj > 0 ? 'good' : 'bad'}">${a.adj > 0 ? '+' : ''}${a.adj}</span>` : ''}</span></div>`; }).join('') +
        '<div class="hint">同一類看過 8 次才影響，最多 ±0.3 分。</div></div>';
    }
    const Sn = Seen(), sc = Sn ? Sn.count(SEEN) : 0;
    h += `<div class="card"><h5>實戰紀錄<span class="sub">${sc} 個選項</span></h5>` + (sc ? Sn.recent(SEEN, 6).map(x => `<div class="kv"><span class="line1" title="${esc(x.title)}">${esc(cut(x.title, 14))}</span><span class="dim">${esc(cut(Sn.summarize(x).text, 22))}</span></div>`).join('') : '') +
      '<div class="hint">選了之後實際發生的事跟攻略不一樣（或攻略沒寫）就會記。下次同一層同一個選項，後面會多一段 [實戰]。</div>' + (sc ? '<div class="acts"><button id="snReset">清除實戰紀錄</button></div>' : '') + '</div>';
    const Sx = Sense(), nc = Sx && NOVEL ? Sx.count(NOVEL) : 0;
    if (Sx && NOVEL) {
      const ws = Object.entries(NOVEL.words).filter(([, x]) => x.n >= 2).sort((a, b) => Math.abs(b[1].s / b[1].n) - Math.abs(a[1].s / a[1].n)).slice(0, 6);
      h += `<div class="card"><h5>新房間紀錄<span class="sub">${nc} 間</span></h5>` +
        (nc ? Sx.recent(NOVEL, 6).map(x => `<details class="fold" data-k="nv:${kAttr(Sx.roomKey(x))}"><summary>${esc(cut((x.lvLabel ? x.lvLabel + ' ' : '') + (x.ev ? '【' + x.ev + '】' : x.header || ''), 24))}<span class="dim">　${x.n} 次</span></summary>` +
          `<div class="bits">選項：${esc(x.opts.map(o => o.t).join('／'))}</div><div class="bits">${esc(Sx.brief(x))}</div></details>`).join('') : '') +
        (ws.length ? '<div class="bits">經驗：' + ws.map(([w, x]) => { const m = x.s / x.n; return `<span class="${m >= 0 ? 'good' : 'bad'}">「${esc(w)}」${m >= 0 ? '+' : ''}${(Math.round(m * 10) / 10)}</span>`; }).join('　') + '</div>' : '') +
        '<div class="hint">攻略和實戰紀錄都沒有的房間，小幫手改照後室常識（🧭）和以前新房間的經驗（📚）選，並記下所有選項和結果。</div>' +
        (nc ? '<div class="acts"><button id="nvExport">匯出 JSON</button><button id="nvReset">清除新房間紀錄</button></div>' : '') + '</div>';
    }
    h += '<div class="acts"><button id="lnReset">重設學習紀錄</button></div>';
    const open = new Set([...v.querySelectorAll('details[open]')].map(d => d.dataset.k));
    v.innerHTML = h;
    v.querySelectorAll('details').forEach(d => { if (open.has(d.dataset.k)) d.open = true; });
    $('lnOn').onchange = () => { S.learnOn = $('lnOn').checked; avoidChanged(); };
    $('lnReset').onclick = () => { if (!confirm('清除所有習慣學習紀錄？不能復原。')) return; LM = L.create(); saveLearn(); avoidChanged(); };
    const sr = $('snReset');
    if (sr) sr.onclick = () => { if (!confirm('清除所有實戰紀錄？不能復原。')) return; SEEN = {}; saveSeen(); avoidChanged(); };
    const nr = $('nvReset');
    if (nr) nr.onclick = () => { if (!confirm('清除所有新房間紀錄？不能復原。')) return; NOVEL = Sense().create(); saveNovel(); avoidChanged(); };
    const ne = $('nvExport');
    if (ne) ne.onclick = () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(NOVEL, null, 1)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = `hulin-novel-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    };
    const fx = $('lnFix');
    if (fx) fx.onclick = e => { const c = e.target.closest('.chip'); if (!c) return; L.fixLast(LM, c.dataset.c || null); saveLearn(); avoidChanged(); };
  }

  // ---------- 開背包時的懸浮窗：往目標怎麼走 ----------
  function updateFloat() {
    const el = $('rf');
    const show = invOpen && !floatShut && S.visible && S.routeFloat !== false && !!Route() && !!effTarget();
    if (!show) { el.classList.add('hidden'); return; }
    const R = Route(), tg = R.level(effTarget()), fr = R.level(fromLevel()), qs = S.routeTarget ? null : questStop();
    const qWhat = qs ? `　<span class="dim">委託「${esc(qs.t)}」${qs.kind === 'accept' ? '接取' : qs.kind === 'deliver' ? '交付' : esc(qs.stage.label)}</span>` : '';
    let h = `<div>🎯 <b>${esc(tg ? tg.label : '')}</b>${qWhat || (S.routeQuest ? `　<span class="dim">委託「${esc(S.routeQuest)}」</span>` : '')}</div>`;
    h += fr ? `<div class="dim">📍 現在：${esc(fr.label)}</div>` + routeCards(true) : '<div class="warnbox">還不知道你在哪一層，關掉背包分析一次。</div>';
    $('rfb').innerHTML = h;
    const C = layout().canvas, pos = S.floatPos;
    const x = pos ? pos.x : C.x + C.w * 0.665, y = pos ? pos.y : C.y + C.h * 0.6;
    el.style.left = Math.round(Math.max(0, Math.min(innerWidth - 310, x))) + 'px';
    el.style.top = Math.round(Math.max(0, Math.min(innerHeight - 120, y))) + 'px';
    el.style.maxHeight = Math.max(120, Math.round(innerHeight - Math.max(0, Math.min(innerHeight - 120, y)) - 8)) + 'px';
    el.classList.remove('hidden');
  }

  function showPlay(msg) {
    playMsg = msg || '';
    const el = $('playmsg');
    el.textContent = playMsg;
    el.classList.toggle('hidden', !playMsg);
  }

  function setSync(show) { $('syncBox').classList.toggle('hidden', !show); }

  function setStatus(msg, kind) { statusMsg = msg; statusKind = kind || ''; const el = $('status'); el.textContent = msg; el.className = 'status' + (kind === 'err' ? ' err' : ''); }

  function checkHtml(c) {
    if (!c) return '';
    if (c.special) return `<div class="c mid">★ 特殊選項：${esc(c.stat)} ${esc(c.req)}（符合條件才出現，通常值得一試）</div>`;
    const label = c.stat === '命中' ? '命中' : `${esc(c.stat || '檢定')} ${c.mod >= 0 ? '+' : ''}${c.mod}`;
    return `<div class="c">${label} 對難度 ${c.dc} → <span class="${pcls(c.p)}">${pct(c.p)}</span>` +
      (c.p > 0 && c.p < 1 ? `（d20 擲 ${c.need} 以上）` : c.p >= 1 ? '（必定成功）' : '（不可能成功）') +
      (c.source ? ` <span class="dim">[${esc(c.source)}]</span>` : '') + '</div>';
  }

  // 目前知道的加值：自動學到的優先，其次是手動填的
  function statsHtml() {
    const L = S.learned || {};
    const parts = [];
    for (const st of [...STATS, '攻擊']) {
      const v = st in L ? L[st] : (st !== '攻擊' && S.stats[st] !== '' && S.stats[st] != null ? Number(S.stats[st]) : null);
      if (v == null) continue;
      parts.push(`${st} ${v >= 0 ? '+' : ''}${v}${st in L ? '' : '*'}`);
    }
    const who = S.charName ? esc(S.charName) : '（還沒認出角色）';
    const src = S.sheet && S.sheetFor === S.charName ? '（已讀到角色屬性）' : '';
    const H = globalThis.HulinShop, B = H && H.BUILDS && H.BUILDS[statKey()];
    const up = levelUpPending && B ? `<div class="n good">⬆ 升級有屬性點可以配：建議加「${esc(H.nextStatPoint(S.sheet, statKey()))}」（${esc(B.name)}：${esc(B.stats.join('→'))}）</div>` : '';
    const vc = v => v == null ? '?' : `<span class="${v <= 0.3 ? 'bad' : v <= 0.6 ? 'mid' : 'good'}">${Math.round(v * 100)}%</span>`;
    const vit = vitals && (vitals.hp != null || vitals.san != null) ? `<div class="n">❤ HP ${vc(vitals.hp)}　🧠 理智 ${vc(vitals.san)}${vitals.food != null ? `　🍞 ${vc(vitals.food)}` : ''}${vitals.water != null ? `　💧 ${vc(vitals.water)}` : ''}</div>` : '';
    return up + vit + `<div class="n dim">👤 ${who}：${parts.length ? esc(parts.join('、')) : '還沒有擲骰紀錄，加值先當 +0'}${parts.some(p => p.endsWith('*')) ? '（* 手動填的）' : ''}${src}</div>`;
  }

  function render() {
    const out = $('out');
    const r = lastRes;
    $('avoidDot').classList.toggle('hidden', !(r && r.avoidWarn && r.avoidWarn.length));
    if (S.tab !== 'main') renderTab();
    if (!r) { out.innerHTML = '<div class="hint">按 Alt+Q 或工具列的小幫手圖示開始。第一次要按圖示授權截圖。</div>'; return; }
    if (S.compact !== false) {
      // 重畫時保留使用者點開的項目；精簡版畫壞了就退回詳細版
      let ch = null;
      try { ch = compactHtml(r); } catch (e) { console.warn('[後室小幫手] 精簡模式出錯，改用詳細模式', e); }
      if (ch != null) {
        const open = new Set([...out.querySelectorAll('details[open]')].map(d => d.dataset.k));
        out.innerHTML = ch;
        out.querySelectorAll('details').forEach(d => { if (open.has(d.dataset.k)) d.open = true; });
        renderOverlay();
        return;
      }
    }
    let h = '';
    if (r.summary) h += `<div class="sum">💡 ${esc(r.summary)}</div>`;
    h += prefBanners(r);
    h += statsHtml();

    const gl = r.guide && r.guide.level;
    if (!r.craft && (r.level || r.exit || gl)) {
      h += '<div class="sec"><h4>📍 ' + esc(gl ? gl.label : r.level ? r.level.name : '目前樓層') + (gl && gl.danger ? `　<span class="${/高/.test(gl.danger) ? 'bad' : /中/.test(gl.danger) ? 'mid' : 'good'}">危險度 ${esc(gl.danger)}</span>` : '') + '</h4>';
      if (r.exit) h += `<div class="dim">出口進度 ${r.exit.cur}/${r.exit.max}</div><div class="prog"><i style="width:${Math.min(100, r.exit.cur / r.exit.max * 100)}%"></i></div>`;
      const tips = (r.level ? r.level.tips.slice() : []);
      if (gl && gl.tips) tips.push('📖 ' + gl.tips);
      if (gl && gl.route) tips.push('📖 出口路線：' + gl.route);
      if (tips.length) h += '<ul>' + tips.map(t => `<li>${esc(t)}</li>`).join('') + '</ul>';
      h += wikiHtml(r);
      h += '</div>';
    }
    if (r.guide && r.guide.event) {
      const e = r.guide.event;
      h += `<div class="n gd">📖 攻略認出：${esc(e.kind)}「${esc(e.title.replace(/\{[a-z]+\}/g, '…'))}」<span class="dim">（${esc(e.levelLabel === 'Common' ? '各層通用' : e.levelLabel)}）</span></div>`;
    }
    if (r.guide && r.guide.hints.length) {
      h += '<div class="sec"><h4>🔮 提示句</h4><ul>' + r.guide.hints.map(x => `<li><span class="${/戰鬥/.test(x.kind) ? 'bad' : /休息|商店/.test(x.kind) ? 'good' : 'mid'}">${esc(x.text)}</span><div class="dim">${esc(x.line)}</div></li>`).join('') + '</ul></div>';
    }

    if (r.combat) {
      const c = r.combat;
      h += `<div class="sec"><h4>⚔️ 戰鬥${c.enemy ? '：' + esc(c.enemy) : ''}</h4>`;
      if (c.tips.length) h += '<ul>' + c.tips.map(t => `<li>${esc(t)}</li>`).join('') + '</ul>';
      for (const w of c.warn) h += `<div class="n bad">⚠️ ${esc(w)}</div>`;
      if (c.steps) h += c.steps.map(t => `<div class="n">${esc(t)}</div>`).join('');
      h += '</div>';
    }

    if (r.shop) h += shopHtml(r.shop);
    if (r.craft) h += craftHtml(r.craft);
    if (lastGear && !r.shop && !r.level) {
      h += `<div class="sec"><h4>🎒 開局裝備（${lastGear.left}/${lastGear.total} 點）</h4>`;
      h += `<div class="n">${lastGear.picks.length ? '挑：' + esc(lastGear.picks.map(p => p.item).join('、')) : '沒有值得挑的'}</div>`;
      h += '<ul>' + lastGear.items.slice(0, 12).map(x => `<li>${esc(x.item || x.name)}　<span class="${x.score >= 3 ? 'good' : x.score >= 1 ? 'mid' : 'dim'}">${x.score}</span> <span class="dim">${esc((x.why || []).join('；'))}</span></li>`).join('') + '</ul></div>';
    }
    if (r.options.length && !r.shop) {
      const title = r.kind === 'vote' ? '🗳️ 誰來做檢定' : r.kind === 'combat' ? '🎯 行動' : '🎯 選項分析';
      h += `<div class="sec"><h4>${title}</h4>`;
      r.options.forEach((o, i) => {
        h += `<div class="opt${i === r.best ? ' best' : ''}"><div class="t">${i === r.best ? '⭐ ' : ''}${esc(o.title)}</div>`;
        if (o.detail && !o.check) h += `<div class="c dim">${esc(o.detail)}</div>`;
        h += checkHtml(o.check);
        const g = o.guide;
        if (g && g.path) h += `<div class="n gd">📖 ${esc(g.path.text)}${g.next ? `<span class="dim">（到了以後最好的選擇「${esc(g.next.text.replace(/\{[a-z]+\}/g, '…'))}」預期 ${g.next.ev > 0 ? '+' : ''}${g.next.ev.toFixed(1)}）</span>` : ''}</div>`;
        else if (g) {
          h += `<div class="n gd">📖 ${g.check ? esc(g.check) : '免檢定'}${g.req ? '｜' + esc(g.req) : ''}${g.ev != null ? `｜預期 <span class="${g.ev > 0.3 ? 'good' : g.ev < -0.3 ? 'bad' : 'mid'}">${g.ev > 0 ? '+' : ''}${g.ev.toFixed(1)}</span>` : ''}</div>`;
          if (g.success) h += `<div class="n good">　✔ ${esc(g.success)}</div>`;
          if (g.failure) h += `<div class="n bad">　✘ ${esc(g.failure)}</div>`;
          if (g.extra) h += `<div class="n dim">　${esc(g.extra)}</div>`;
        }
        for (const hit of o.hits) h += `<div class="n ${hitCls(hit)}">${esc(hitText(hit, true))}</div>`;
        h += '</div>';
      });
      h += '</div>';
    } else if (r.kind === 'unknown') {
      h += '<div class="sec dim">看不到選項框（可能是過場、選單，或視窗比例不同）。可以在 ⚙ 把「OCR 範圍上緣」調小。</div>';
    }

    if (r.notes.length) h += '<div class="sec"><h4>📜 劇情提醒</h4><ul>' + r.notes.map(n => `<li>${esc(n)}</li>`).join('') + '</ul></div>';
    if (S.showRaw && lastRaw) {
      const j = a => Array.isArray(a) ? a.map(l => (l.h ? `[${l.h}] ` : '') + l.text).join('\n') : String(a || '');
      h += `<div class="sec"><h4>🔍 OCR 原文</h4><pre>${esc(j(lastRaw.header))}\n----\n${esc(j(lastRaw.main))}</pre></div>`;
    }
    h += '<div class="hint">成功率＝d20＋加值 ≥ 難度。📖＝攻略資料（2026-11-09，可能過時）。' +
      (globalThis.HulinGuide && globalThis.HulinGuide.ready ? '' : (guideErr ? `<span class="bad">攻略資料載入失敗：${esc(guideErr)}</span>` : '攻略資料載入中…')) + '</div>';
    out.innerHTML = h;
    renderOverlay();
  }

  // 合成畫面：做得出來的組合（划算的在前、左邊有黃線），和只差一樣材料的
  function craftHtml(c) {
    let h = `<div class="sec"><h4>現在做得出來<span style="margin-left:auto">${c.can.length} 種</span></h4>`;
    if (!c.can.length) h += '<div class="hint">背包裡的東西湊不出配方。</div>';
    for (const x of c.can) h += `<div class="opt${x.good ? ' best' : ''}"><div class="t">${itemIcon(x.out)} ${esc(x.name)}${x.good ? ' <span class="badge good">划算</span>' : ''}</div>` +
      `<div class="c">${esc(x.parts)}</div>${x.effect ? `<div class="c dim">${esc(x.effect)}</div>` : ''}</div>`;
    h += '</div>';
    if (c.near.length) h += `<details class="fold" data-k="near"><summary>只差一樣材料 ${c.near.length} 種</summary>${c.near.map(x => `<div class="n"><b>${esc(x.name)}</b> <span class="dim">${esc(x.parts)}</span> <span class="bad">缺 ${esc(x.miss)}</span></div>`).join('')}</details>`;
    const notes = [];
    if (!c.full) notes.push('清單要捲動才看得完，沒讀到的用上次讀的背包補。');
    if (c.unknown && c.unknown.length) notes.push(`認不出：${c.unknown.slice(0, 3).join('、')}`);
    notes.push('「划算」＝做出來的比材料值錢。工具不會消耗。');
    return h + `<div class="hint" style="margin-top:6px">${esc(notes.join(' '))}</div>`;
  }

  // 玩家 wiki 對這一層寫了什麼：開頭的提醒直接顯示，筆記和出口收在下面
  function wikiHtml(r) {
    const W = globalThis.HulinWiki;
    const wk = W && W.ready ? W.level(r.levelText || (r.guide && r.guide.level ? r.guide.level.label : '')) : null;
    if (!wk) return '';
    let h = '';
    for (const a of (wk.advice || []).slice(0, 2)) h += `<div class="n mid">📝 ${esc(a)}</div>`;
    const notes = (wk.notes || []), nn = notes.filter(n => !n.h).length, ex = wk.exits || [];
    if (!nn && !ex.length) return h;
    h += `<details class="fold" data-k="wiki"><summary>wiki：${wk.safety ? esc(wk.safety) + '　' : ''}${nn ? `筆記 ${nn} 條` : ''}${nn && ex.length ? '、' : ''}${ex.length ? `出口 ${ex.length} 個` : ''}</summary>`;
    for (const n of notes) h += `<div class="n${n.h ? ' dim' : ''}" style="margin-left:${Math.max(0, (n.d || 1) - 1) * 12}px">${n.h ? '' : '・'}${esc(n.t)}</div>`;
    if (ex.length) h += '<div class="n dim" style="margin-top:4px">出口</div>' + ex.map(x => `<div class="n">→ <b>${esc(W.lvShort(x.to, x.name))}</b>：${esc(x.ways.map(w => w.t).join(' ／ '))}</div>`).join('');
    return h + `<div class="hint" style="margin-top:4px">來源：Hulin Backrooms RPG Wiki（CC-BY-SA）${wk.dc ? '、官方 Discord 路線大全' : ''}，${esc(wk.edited || '')} 更新。</div></details>`;
  }

  // 避開清單命中的警示、目標房間的提示（分析頁最上面）
  function prefBanners(r) {
    let h = '';
    const w = r.avoidWarn || [];
    if (w.length) h += `<div class="warnbox">🚫 ${w.map(x => `「${esc(cut(x.title, 14))}」：${esc(x.why.replace(/「|」/g, '').replace(/Level\s*/g, 'L').replace(/\s*·\s*/g, ' '))}`).join('<br>')}</div>`;
    const R = Route(), tg = R && S.routeTarget ? R.level(S.routeTarget) : null;
    if (tg && r.kind !== 'unknown') {
      const hit = (r.routeHit || []).map(i => r.options[i]).filter(Boolean);
      const nx = routeNextNow();
      if (fromLevel() === S.routeTarget) h += `<div class="goalbox">🎯 已經到「${esc(tg.label)}」。</div>`;
      else if (hit.length) h += `<div class="goalbox">🎯 往「${esc(tg.label)}」：選「${esc(cut(hit[0].title, 16))}」</div>`;
      else if (nx && nx.hops != null) h += `<div class="goalbox">🎯 「${esc(tg.label)}」還要換 ${nx.hops} 層，這個畫面沒有往那邊的選項。</div>`;
    }
    return h;
  }

  // ---------- 精簡模式 ----------
  const STAT_IC = { 力量: '💪', 敏捷: '🏃', 體質: '🫀', 感知: '👁️', 智力: '📚', 魅力: '💬', 命中: '🎯' };
  const SLOT_IC = { 1: '🔧', 2: '🎯', 3: '🗡️', 4: '🪖', 5: '🧥', 6: '👟', 7: '💍', 8: '🎒', 9: '🧤', 10: '🧣', 11: '👝' };
  function itemIcon(id, name) {
    const H = globalThis.HulinShop;
    const x = H && H.ready && (id ? H.item(id) : (H.findItem(name) && H.item(H.findItem(name).id)));
    if (!x) return '📦';
    if (x.slot === 0) return x.heal ? '🩹' : x.calm ? '🍵' : x.food ? '🍞' : x.water ? '💧' : x.cures ? '💊' : '🧪';
    return SLOT_IC[x.slot] || '📦';
  }
  const kAttr = s => esc(String(s).slice(0, 40));
  function pill(p, txt) {
    const c = pcls(p);
    return `<span class="pill ${c}"><i style="width:${Math.round(Math.max(0, Math.min(1, p)) * 100)}%"></i><b>${txt}</b></span>`;
  }
  function vitalHtml(ic, v, label) {
    if (v == null) return `<span class="vb" title="${label}">${ic} ?</span>`;
    const c = v <= 0.3 ? 'p-lo' : v <= 0.6 ? 'p-mid' : 'p-hi';
    return `<span class="vb" title="${label} ${Math.round(v * 100)}%">${ic}<span class="mb"><i class="${c}" style="width:${Math.round(v * 100)}%"></i></span>${Math.round(v * 100)}%</span>`;
  }
  function compactHtml(r) {
    let h = '';
    // 第一列：樓層＋危險度；第二列：HP、理智、出口進度、角色
    const gl = r.guide && r.guide.level;
    const floor = gl ? gl.label : r.level ? r.level.name : '';
    const L = S.learned || {};
    const statTip = STATS.map(st => { const v = st in L ? L[st] : (S.stats[st] !== '' && S.stats[st] != null ? Number(S.stats[st]) : null); return v == null ? null : `${st} ${v >= 0 ? '+' : ''}${v}`; }).filter(Boolean).join('、') || '還沒有加值資料';
    h += '<div class="hud">';
    const who = `<span class="who" title="${esc(statTip)}">${esc(S.charName || '')}</span>`;
    h += `<span class="fl"><span class="line1">${esc(floor || '還沒讀到樓層')}${gl && gl.danger ? `<span class="badge ${/高/.test(gl.danger) ? 'bad' : /中/.test(gl.danger) ? 'mid' : 'good'}" title="危險度">${esc(gl.danger.replace('极', '極'))}</span>` : ''}</span>${r.exit ? `<span class="who" title="出口進度">出口 ${r.exit.cur}/${r.exit.max}</span>` : ''}${who}</span>`;
    if (vitals) h += vitalHtml('❤', vitals.hp, 'HP') + vitalHtml('🧠', vitals.san, '理智') +
      (vitals.food != null ? vitalHtml('🍞', vitals.food, '飢餓（飽足度，約略）') : '') + (vitals.water != null ? vitalHtml('💧', vitals.water, '口渴（約略）') : '');
    h += '</div>';
    const H = globalThis.HulinShop, B = H && H.BUILDS && H.BUILDS[statKey()];
    if (levelUpPending && B) h += `<div class="sum">⬆ 升級：加「${esc(H.nextStatPoint(S.sheet, statKey()))}」</div>`;
    if (r.summary) h += `<div class="sum line1" title="${esc(r.summary)}">${esc(r.summary)}</div>`;
    h += prefBanners(r);
    const tips = (r.level ? r.level.tips.slice() : []);
    if (gl && gl.tips) tips.push('📖 ' + gl.tips);
    if (gl && gl.route) tips.push('📖 出口路線：' + gl.route);
    if (tips.length && !r.craft) h += `<details class="fold" data-k="tips"><summary>樓層提示 ${tips.length} 條</summary><ul>${tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul></details>`;
    if (!r.craft) h += wikiHtml(r);
    if (r.guide && r.guide.event) h += `<div class="n gd line1">📖 ${esc(r.guide.event.kind)}「${esc(r.guide.event.title.replace(/\{[a-z]+\}/g, '…'))}」</div>`;
    if (r.guide && r.guide.hints.length) for (const x of r.guide.hints) h += `<div class="n line1 ${/戰鬥/.test(x.kind) ? 'bad' : /休息|商店/.test(x.kind) ? 'good' : 'mid'}" title="${esc(x.line)}">🔮 ${esc(x.text)}</div>`;

    if (r.combat) {
      const c = r.combat;
      h += `<div class="sec"><h4>戰鬥${c.enemy ? '：' + esc(c.enemy) : ''}</h4>`;
      for (const w of c.warn) h += `<div class="n bad">⚠️ ${esc(w)}</div>`;
      if (c.steps) h += c.steps.map(t => `<div class="n line1" title="${esc(t)}">${esc(t)}</div>`).join('');
      if (c.tips.length) h += `<details class="fold" data-k="ctips"><summary>對策 ${c.tips.length} 條</summary><ul>${c.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul></details>`;
      h += '</div>';
    }

    if (r.shop) {
      const sh = r.shop, planIds = sh.plan.map(p => p.name);
      h += `<div class="sec"><h4>${esc(sh.title || '商店')}<span style="margin-left:auto">🪙 ${sh.coins != null ? sh.coins : '?'}${sh.cap ? `　🎒 ${sh.used}/${sh.cap}` : ''}</span></h4>`;
      if (!sh.invKnown) h += '<div class="n dim">還沒讀過背包，裝備類先給中間分數</div>';
      if (sh.note) h += `<div class="n bad">${esc(sh.note)}</div>`;
      for (const x of sh.ranked) {
        const k = planIds.indexOf(x.name);
        h += `<details class="row${k >= 0 ? ' best' : ''}" data-k="s:${kAttr(x.name)}"><summary><span class="ic">${itemIcon(x.id, x.item || x.name)}</span>` +
          `<span class="tt">${k >= 0 ? `⭐${k + 1} ` : ''}${esc(x.item || x.name)}</span><span class="sp">${x.price != null ? x.price + '🪙' : ''}${x.canBuy === false ? '✖' : ''}</span>` +
          `${pill(x.score / 8, x.score)}</summary><div class="why dim">${esc((x.why || []).join('；') || '—')}</div></details>`;
      }
      h += `<div class="n">${sh.plan.length ? '建議買：' + esc(sh.plan.map(p => p.item).join(' → ')) : '沒有值得買的'}</div>`;
      if (boughtLog.length) h += `<div class="n good">✔ 已買：${esc(boughtLog.join('、'))}</div>`;
      h += '</div>';
    }
    if (lastGear && !r.shop && !r.level) {
      h += `<div class="sec"><h4>開局裝備<span style="margin-left:auto">剩 ${lastGear.left}/${lastGear.total} 點</span></h4>`;
      const pk = lastGear.picks.map(p => p.item);
      for (const x of lastGear.items.slice(0, 12)) {
        const k = pk.indexOf(x.item);
        h += `<details class="row${k >= 0 ? ' best' : ''}" data-k="g:${kAttr(x.item || x.name)}"><summary><span class="ic">${itemIcon(x.id, x.item || x.name)}</span><span class="tt">${k >= 0 ? '⭐ ' : ''}${esc(x.item || x.name)}</span>${pill(x.score / 8, x.score)}</summary><div class="why dim">${esc((x.why || []).join('；') || '—')}</div></details>`;
      }
      h += '</div>';
    }

    if (r.craft) h += craftHtml(r.craft);
    if (r.options.length && !r.shop) {
      const title = r.kind === 'vote' ? '誰來做檢定' : r.kind === 'combat' ? '行動' : '選項';
      h += `<div class="sec"><h4>${title}</h4>`;
      r.options.forEach((o, i) => {
        const c = o.check, g = o.guide;
        // 一行：⭐ 標題　屬性圖示　攻略結果小記號　成功率色條
        let mk = '';
        if (g && g.path) mk += '<span class="mk gd" title="攻略有去向">📖➜</span>';
        else if (g) {
          if (g.ev != null) mk += `<span class="mk ${g.ev > 0.3 ? 'good' : g.ev < -0.3 ? 'bad' : 'mid'}" title="攻略預期分數">📖${g.ev > 0 ? '+' : ''}${g.ev.toFixed(1)}</span>`;
          else if (g.success || g.failure) mk += '<span class="mk gd">📖</span>';
        }
        if (o.avoid) mk += `<span class="mk bad" title="避開清單：${esc(o.avoid.join('、'))}">🚫</span>`;
        if (o.route) mk += '<span class="mk" title="往目標房間的路上">🎯</span>';
        if (o.quest && o.quest.score > 0) mk += `<span class="mk" title="${esc(o.quest.note)}">${o.quest.act === 'deliver' ? '📦' : '📜'}</span>`;
        const hit = (o.hits || []).filter(x => !x.avoid && !x.route).sort((a, b) => (b.seen ? 9 : b.wiki ? 8 : Math.abs(b.score)) - (a.seen ? 9 : a.wiki ? 8 : Math.abs(a.score)))[0];
        if (hit) mk += `<span class="mk" title="${esc(hitText(hit))}">${hit.seen ? '📝' : hit.wiki ? '📘' : hit.learn ? '📈' : hit.dest ? '🚪' : hit.score > 0 ? '✅' : '⚠️'}</span>`;
        let right = '';
        if (c && c.special) right = '<span class="pill p-mid"><i style="width:100%"></i><b>★特殊</b></span>';
        else if (c) right = `<span class="ic" title="${esc(c.stat || '檢定')}">${STAT_IC[c.stat] || '🎲'}</span>${pill(c.p, pct(c.p))}`;
        let det = '';
        if (o.detail && !c) det += `<div class="dim">${esc(o.detail)}</div>`;
        det += checkHtml(c);
        if (g && g.path) det += `<div class="n gd">📖 ${esc(g.path.text)}${g.next ? `<span class="dim">（到了以後最好的選擇「${esc(g.next.text.replace(/\{[a-z]+\}/g, '…'))}」）</span>` : ''}</div>`;
        else if (g) {
          if (g.check || g.req) det += `<div class="n gd">📖 ${g.check ? esc(g.check) : '免檢定'}${g.req ? '｜' + esc(g.req) : ''}</div>`;
          if (g.success) det += `<div class="n good">✔ ${esc(g.success)}</div>`;
          if (g.failure) det += `<div class="n bad">✘ ${esc(g.failure)}</div>`;
          if (g.extra) det += `<div class="n dim">${esc(g.extra)}</div>`;
        }
        for (const ht of o.hits) det += `<div class="n ${hitCls(ht)}">${esc(hitText(ht, true))}</div>`;
        h += `<details class="row${i === r.best ? ' best' : ''}${o.avoid ? ' avoid' : ''}" data-k="o:${kAttr(o.title)}"><summary>${i === r.best ? '<span class="ic">⭐</span>' : '<span class="ic dim">·</span>'}` +
          `<span class="tt" title="${esc(o.title)}">${esc(o.title)}</span>${mk}${right}</summary><div class="why">${det || '<span class="dim">沒有更多資料</span>'}</div></details>`;
      });
      h += '</div>';
    } else if (r.kind === 'unknown') {
      h += '<div class="hint">這個畫面沒有選項（過場或選單）。</div>';
    }
    if (r.notes.length) h += `<details class="fold" data-k="notes"><summary>劇情提醒 ${r.notes.length} 條</summary><ul>${r.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></details>`;
    if (S.showRaw && lastRaw) {
      const j = a => Array.isArray(a) ? a.map(l => l.text).join('\n') : String(a || '');
      h += `<details class="fold" data-k="raw"><summary>辨識原文</summary><pre>${esc(j(lastRaw.header))}\n----\n${esc(j(lastRaw.main))}</pre></details>`;
    }
    if (!(globalThis.HulinGuide && globalThis.HulinGuide.ready)) h += `<div class="hint">${guideErr ? `<span class="bad">攻略資料載入失敗：${esc(guideErr)}</span>` : '攻略資料載入中…'}</div>`;
    h += '<details class="fold hint" data-k="help"><summary>圖示說明</summary>⭐ 推薦　色條＝成功率　📖 攻略（＋／－＝預期好壞）　✅⚠️ 知識庫　📘 玩家 wiki／手繪地圖　📝 你的實戰紀錄　🚫 避開清單　🎯 往目標　📈 習慣學習<br>💪力量 🏃敏捷 🫀體質 👁️感知 📚智力 💬魅力。點任一列看理由。</details>';
    return h;
  }

  // ---------- 遊戲畫面上的標籤（提示）----------
  // 選項：標在選項文字後面（同一列裡）；商品：標在卡片右上角。
  // 標籤會被截圖截進去 → 截圖後把標籤那一塊塗成旁邊的底色再辨識（不用每次截圖都藏起來，畫面不會閃）
  function clearOverlay() { const ov = $('ov'); if (ov.firstChild) ov.innerHTML = ''; }
  const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
  // 說明前面的來源：知識庫的寫成 [實戰]；樓層／避開／路線／習慣的說明自己有圖示
  const hitText = (h, full) => (['樓層', '避開', '路線', '習慣', '特殊', ''].includes(h.src || '') ? '' : `[${h.src}] `) + (full && h.full ? h.full : h.note);
  const hitCls = h => (h.score > 0 ? 'good' : h.score < 0 ? 'bad' : 'mid');
  // 一個選項的標籤：⭐ 🚫 🎯 成功率 ✔成功結果 ✘失敗結果 [來源] 知識庫。文字用短版，不硬切（太長會折成兩行）
  function optTag(o, best, r) {
    const parts = [], G = globalThis.HulinGuide, bf = t => (G && G.brief ? G.brief(t) : String(t || ''));
    const sp = (cls, text) => `<span class="${cls}${[...text].length > 26 ? ' long' : ''}">${esc(text)}</span>`;
    const c = o.check;
    for (const h of (o.hits || []).filter(x => x.avoid || x.route)) parts.push(sp(h.avoid ? 'bad' : 'gd', h.note));
    if (c && c.special) parts.push('<span class="mid">★特殊</span>');
    else if (c) parts.push(`<span class="${pcls(c.p)}">${pct(c.p)}</span>`);
    const g = o.guide;
    if (g && g.path) parts.push(sp('gd', '📖 ' + (g.path.short || g.path.text)));
    else if (g) {
      if (g.success) parts.push(sp('good', '✔ ' + bf(g.success)));
      if (g.failure) parts.push(sp('bad', '✘ ' + bf(g.failure)));
      if (!g.success && !g.failure && g.extra) parts.push(sp('gd', bf(g.extra)));
    }
    // 其他說明各放最重要的一條：樓層只放要緊的（避開清單、小數點層、危險度極高；一般的「危險度高」在面板裡看）；
    // 知識庫的猜測在攻略已經有確定結果時，分數小的（±0.5）不放
    const rest = (o.hits || []).filter(x => !x.avoid && !x.route && x.src !== '特殊');
    const known = !!(g && (g.success || g.failure));
    const kb = rest.filter(x => !x.dest && !x.learn && !x.seen && !x.wiki && !(known && Math.abs(x.score) < 1)).sort((a, b) => Math.abs(b.score) - Math.abs(a.score))[0];
    // 玩家 wiki 對這個選項寫的（最多兩條）；你自己的實戰紀錄一定放，寫在最後面
    const pick = [rest.find(x => x.dest && x.strong), ...rest.filter(x => x.wiki).slice(0, 2), kb, rest.find(x => x.learn), rest.find(x => x.seen)].filter(Boolean);
    for (const h of pick) parts.push(sp(hitCls(h), hitText(h)));
    if (!parts.length && !(best && r.options.length > 1)) return '';
    return (best ? '⭐ ' + (parts.length ? '' : '推薦') : '') + parts.join('　');
  }
  // 選項文字的右端：OCR 行的右緣常被背景雜訊顆粒拉長 → 用「字數×字寬（≈行高）」估，取兩者較小的
  // 標籤的位置要穩：每次辨識量到的行高、左右緣都會差幾個像素（背景雜訊、標籤自己被塗掉的地方），
  // 直接拿來算，標籤就會跳來跳去。做法：
  //   ① 字寬用「這個畫面所有選項行高的中位數」，同一個視窗大小只會變大不會變小；左緣用所有選項共同的左緣
  //   ② 不用 OCR 量到的右緣（最不穩）
  //   ③ 同一列（位置差不多、字數一樣）算過就沿用上次的位置，畫面換了才重算
  const titleLen = o => [...String(o.title || '')].reduce((a, ch) => a + (/\s/.test(ch) ? 0.4 : /[!-~]/.test(ch) ? 0.55 : 1), 0);
  let tagCw = { h: 0, cw: 0 }, tagPos = { key: '', rows: [] };
  function tagLayout(opts, C) {
    const key = [Math.round(C.x), Math.round(C.y), Math.round(C.w), Math.round(C.h)].join(',');
    if (tagPos.key !== key) tagPos = { key, rows: [] };
    if (tagCw.h !== Math.round(C.h)) tagCw = { h: Math.round(C.h), cw: 0 };
    const med = a => { const v = a.slice().sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };
    const hs = opts.filter(o => o.yb != null && o.yt != null).map(o => o.yb - o.yt);
    const cwNow = hs.length ? Math.max(C.h * 0.015, Math.min(C.h * 0.036, med(hs) * 1.08)) : 18;
    tagCw.cw = Math.max(tagCw.cw, cwNow);
    const cw = tagCw.cw, xl0 = med(opts.filter(o => o.xl != null).map(o => o.xl));
    const rows = opts.map(o => {
      if (o.y == null) return null;
      const n = titleLen(o);
      // 沿用上次的位置；除非字寬後來量到明顯比較大（一開始估太小，標籤會壓到字）
      const old = tagPos.rows.find(p => p && Math.abs(p.y - o.y) <= 8 && Math.abs(p.n - n) <= 1.2);
      if (old && cw <= old.cw * 1.1) return old;
      const xl = o.xl != null && xl0 != null && Math.abs(o.xl - xl0) <= cw ? o.xl : xl0;
      return { y: o.y, n, cw, left: xl != null ? Math.round(xl + n * cw + 18) : null, top: Math.round(o.y) };
    });
    tagPos.rows = rows.filter(Boolean);
    return rows;
  }
  function renderOverlay() {
    const ov = $('ov');
    const r = lastRes;
    if (S.mode === 'off' || S.overlay === false || !r) { clearOverlay(); return; }
    const C = layout().canvas;
    let h = '';
    if (r.shop && r.shop.cards && r.shop.cards.length) {
      const sh = r.shop, planNames = sh.plan.map(p => p.name);
      for (const x of sh.ranked) {
        const c = x.card || sh.cards.find(k => k.name === x.name);
        if (!c || !c.box) continue;
        const k = planNames.indexOf(x.name);
        const cls = x.score >= 3 ? 'good' : x.score >= 1 ? 'mid' : 'dim';
        const why = x.why && x.why.length ? '　<span class="dim">' + esc(x.why[0]) + '</span>' : '';
        h += `<div class="tag card${k >= 0 ? ' best' : ''}" style="right:${Math.round(innerWidth - c.box.x1 + 6)}px;top:${Math.round(c.box.y0 + 6)}px;max-width:${Math.round((c.box.x1 - c.box.x0) * 0.62)}px">` +
          `${k >= 0 ? `⭐${k + 1} 推薦　` : ''}<span class="${cls}">優先度 ${x.score}</span>${x.canBuy === false ? '（買不起）' : ''}${why}</div>`;
      }
    } else if (r.options && r.options.length && r.kind !== 'unknown') {
      // 選項列右緣約在畫布寬 63%；標籤接在選項文字後面，太擠就靠右
      const rowRight = C.x + 0.632 * C.w - 10 - 0.075 * C.w;
      // 選項列很擠（小視窗）時標籤只放一行，不然會蓋到上下的選項
      const ys = r.options.map(o => o.y).filter(y => y != null).sort((a, b) => a - b);
      const pitch = ys.length > 1 ? Math.min(...ys.slice(1).map((y, k) => y - ys[k])) : 99;
      const pos = tagLayout(r.options, C);
      r.options.forEach((o, i) => {
        if (o.y == null || !pos[i]) return;
        const t = optTag(o, i === r.best, r);
        if (!t) return;
        let left = pos[i].left != null ? pos[i].left : rowRight - 320;
        if (rowRight - left < 200) left = rowRight - 320;
        h += `<div class="tag${i === r.best ? ' best' : ''}${o.avoid ? ' avoid' : o.route ? ' goal' : ''}${pitch < 46 ? ' one' : ''}" style="left:${Math.round(left)}px;top:${pos[i].top}px;max-width:${Math.round(rowRight - left)}px">${t}</div>`;
      });
    }
    ov.innerHTML = h;
  }
  // 截圖裡的標籤塗掉：每個標籤的範圍（含陰影）填上它左邊一點的底色
  async function maskOverlay(bmp) {
    const ov = $('ov');
    const els = [...ov.children];
    if (!$('rf').classList.contains('hidden')) els.push($('rf'));
    if (!els.length) return bmp;
    const k = bmp.width / innerWidth;
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    for (const t of els) {
      const r = t.getBoundingClientRect();
      if (!r.width) continue;
      const x0 = Math.max(0, Math.floor((r.left - 6) * k)), y0 = Math.max(0, Math.floor((r.top - 4) * k));
      const x1 = Math.min(bmp.width, Math.ceil((r.right + 6) * k)), y1 = Math.min(bmp.height, Math.ceil((r.bottom + 7) * k));
      const sx = Math.max(0, x0 - Math.round(6 * k)), sy = Math.max(0, Math.min(bmp.height - 1, Math.round((y0 + y1) / 2)));
      const px = g.getImageData(sx, sy, Math.max(1, Math.round(4 * k)), 1).data;
      let R = 0, G = 0, B = 0, n = 0;
      for (let i = 0; i < px.length; i += 4) { R += px[i]; G += px[i + 1]; B += px[i + 2]; n++; }
      g.fillStyle = `rgb(${Math.round(R / n)},${Math.round(G / n)},${Math.round(B / n)})`;
      g.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    bmp.close();
    return createImageBitmap(c);
  }
  // 你自己點了遊戲畫面（或 🤖 點了）→ 畫面要變了，先把舊標籤拿掉
  window.addEventListener('pointerdown', e => { if (!e.composedPath().includes(host)) { try { noteUserPick(e); } catch (err) {} try { noteQuestPick(e); } catch (err) {} clearOverlay(); } }, true);
  // 自己點了委託選項（接委託、推進、交付）：記到委託清單
  function noteQuestPick(e) {
    const r = lastRes;
    if (!e.isTrusted || !r || !r.options || !r.options.length || ['vote', 'continue', 'shop', 'unknown', 'combat'].includes(r.kind)) return;
    const C = layout().canvas;
    if (e.clientX > C.x + C.w * 0.66) return;
    const o = r.options.find(x => x.yt != null && e.clientY >= x.yt - 6 && e.clientY <= x.yb + 6);
    if (o && o.quest) questAct(o.quest, 'manual');
  }
  // 你自己點了哪個選項（全自動送的點擊不是 isTrusted，不會算進來）：同一個畫面只記一次
  function noteUserPick(e) {
    const L = Learn(), r = lastRes;
    if (!L || !LM || !e.isTrusted || S.mode === 'auto' || !r || !r.options || !r.options.length) return;
    if (['vote', 'continue', 'shop', 'unknown'].includes(r.kind)) return;
    const C = layout().canvas;
    if (e.clientX > C.x + C.w * 0.66) return;
    const i = r.options.findIndex(o => o.yt != null && e.clientY >= o.yt - 6 && e.clientY <= o.yb + 6);
    if (i < 0) return;
    const sig = sigOf(r);
    if (sig === lastPickSig) return;
    lastPickSig = sig;
    logStep(i); startObs(i);
    if (r.kind === 'combat' || r.options.length < 2) return;
    L.picked(LM, r.options.map(o => o.pkind || ''), i, r.best);
    saveLearn();
  }

  // 🛒 商店：每樣商品的優先度與理由；⭐＝依背包狀態建議買的（依序）
  function shopHtml(sh) {
    let h = `<div class="sec"><h4>🛒 ${esc(sh.title || '商店')}　<span class="dim">硬幣 ${sh.coins != null ? sh.coins : '?'}${sh.cap ? `、背包 ${sh.used != null ? sh.used : "?"}/${sh.cap} 格` : ''}</span></h4>`;
    h += `<div class="n dim">🎒 ${sh.invKnown ? esc(invText(S.inv)) : '還沒讀到背包（不知道身上裝備，裝備類先給中間分數）；🤖 開著時會自動開背包看'}</div>`;
    if (sh.note) h += `<div class="n bad">${esc(sh.note)}</div>`;
    const planIds = sh.plan.map(p => p.name);
    for (const x of sh.ranked) {
      const k = planIds.indexOf(x.name);
      const cls = x.score >= 3 ? 'good' : x.score >= 1 ? 'mid' : 'dim';
      h += `<div class="opt${k >= 0 ? ' best' : ''}"><div class="t">${k >= 0 ? `⭐${k + 1} ` : ''}${esc(x.item || x.name)}　<span class="${cls}">優先度 ${x.score}</span>　<span class="dim">${x.price != null ? x.price + ' 硬幣' : ''}${x.canBuy === false ? '（買不起）' : ''}</span></div>`;
      if (x.why && x.why.length) h += `<div class="n dim">${esc(x.why.join('；'))}</div>`;
      h += '</div>';
    }
    h += `<div class="n">${sh.plan.length ? '建議依序買：' + esc(sh.plan.map(p => `${p.item}（${p.price}）`).join(' → ')) : '沒有值得買的（優先度都低於 3 或買不起）'}</div>`;
    if (boughtLog.length) h += `<div class="n good">🤖 這次已買：${esc(boughtLog.join('、'))}</div>`;
    return h + '</div>';
  }

  function renderSettings() {
    $('charName').value = S.charName || '';
    $('stats').innerHTML = STATS.map(st => `<span>${st}<input type="number" data-st="${st}" placeholder="?" value="${S.stats[st] === '' || S.stats[st] == null ? '' : Number(S.stats[st])}"></span>`).join('');
    const L = Object.entries(S.learned || {});
    $('learnedTxt').textContent = L.length ? '已學到：' + L.map(([k, v]) => `${k} ${v >= 0 ? '+' : ''}${v}`).join('、') : '';
    $('rules').value = S.customRules || '';
    $('top').value = S.mainTop; $('topVal').textContent = Math.round(S.mainTop * 100) + '%';
    $('raw').checked = !!S.showRaw;
    $('lowMemOn').checked = !!S.lowMem;
    { const ei = globalThis.HulinOcr.engineInfo(); if (ei.lowMem && !S.lowMem) $('lowMemTxt').textContent = `已自動開啟（${ei.lowMemWhy}）：只開 1 個辨識 worker、截圖縮小、攻略資料只載目前這一層、PaddleOCR 只用顯示卡版。`; }
    $('autoSheet').checked = !!S.autoSheet;
    $('autoBuy').checked = S.autoBuy !== false;
    $('overlayOn').checked = S.overlay !== false;
    $('compactOn').checked = S.compact !== false;
    $('autoLoop').checked = S.autoLoop !== false;
    $('build').value = S.build || 'solo';
    $('playstyle').value = ['flee', 'fight'].includes(S.playstyle) ? S.playstyle : 'balance';
    $('playstyleTxt').textContent = STYLE_TXT[$('playstyle').value];
    $('ocrEngine').value = ['paddle', 'paddle-cpu'].includes(S.ocrEngine) ? S.ocrEngine : 'tesseract';
    $('invTxt').textContent = S.inv ? invText(S.inv) : '還沒讀過（逛商店時會自動讀）';
    $('playDelay').value = S.playDelay;
    $('dangerPause').checked = S.dangerPause !== false;
    $('dangerHp').value = S.dangerHp; $('dangerSan').value = S.dangerSan; $('stuckSec').value = S.stuckSec;
    $('notifyOn').checked = S.notify !== false;
    $('autoUse').checked = S.autoUse !== false;
    $('autoCraft').checked = S.autoCraft !== false;
    $('autoQte').checked = S.autoQte !== false;
    $('combatManual').checked = !!S.combatManual;
    $('questAuto').checked = S.questAuto !== false;
    for (const k of ['useHp', 'useSan', 'useFood', 'useWater']) $(k).value = S[k];
    $('runsTxt').textContent = runs.length ? `${runs.length} 局` : '還沒有紀錄';
  }

  // ---------- 分析 ----------
  function layout() {
    const cv = document.querySelector('#game') || document.querySelector('canvas');
    const r = cv ? cv.getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight };
    const main = Object.assign({}, REG.DEFAULT.main, { y0: S.mainTop });
    return { vw: innerWidth, vh: innerHeight, canvas: { x: r.left, y: r.top, w: r.width, h: r.height }, regions: { main, header: REG.DEFAULT.header, party: REG.DEFAULT.party } };
  }

  // 升級偵測：隊伍卡「名字 Lv2（你）」的等級變大（連續兩次讀到同一個數字才算，免得 OCR 讀錯）
  let levelUpPending = false, lvSeen = 0, lvCand = 0, lvCandN = 0, starN = 0;
  function checkLevel(party) {
    const l = (party || []).map(o => o.text).find(t => /[（(][^）)]{0,2}你/.test(t));
    const m = l && l.match(/[LlI1|][vVy]\s*(\d{1,2})[A-Za-z|!]{0,2}\s*[★☆*]?\s*[（(]/);
    if (!m) return;
    // 「Lv2★」：還有升級點沒配（連續兩次讀到才算）
    if (/[LlI1|][vVy]\s*\d{1,2}[A-Za-z|!]{0,2}\s*[★☆]/.test(l)) { if (++starN >= 2 && !levelUpPending) { levelUpPending = true; statTryAt = Math.min(statTryAt, Date.now() - 100000); } }
    else starN = 0;
    const lv = Number(m[1]);
    if (lv === lvCand) lvCandN++; else { lvCand = lv; lvCandN = 1; }
    if (lvCandN < 2 || lv === lvSeen) return;
    if (lvSeen && lv === lvSeen + 1) {
      levelUpPending = true;
      const H = globalThis.HulinShop;
      if (H && H.nextStatPoint) showPlay(`⬆ 升到 Lv${lv}：建議把屬性點加在「${H.nextStatPoint(S.sheet, statKey())}」（流派：${H.BUILDS[statKey()].name}）`);
      setTimeout(() => { levelUpPending = false; }, 180000);
    }
    lvSeen = lv;
  }

  // 隊伍卡上「（你）」的名字：連續兩次認到同一個才採用；換了角色就清掉舊的加值
  // 名字後面黏到的「Lv1」「Lv1l」「1v2★」之類（隊伍卡的等級）
  // 「Lv2」也常讀成「L2」「l2」（少了 v）：接在中文字後面的才去掉
  const cleanName = n => { if (!n) return n; const c = n.replace(/[LlI1|][vVy]\d{1,2}[A-Za-z★☆*|!]{0,2}$/, '').replace(/([㐀-鿿])[A-Za-z|]{0,2}\d{1,2}[A-Za-z★☆*|!]{0,2}$/, '$1').replace(/([㐀-鿿])[LlI|][vVyi]?$/, '$1'); return c.length >= 2 ? c : n; };
  function updateName(name) {
    name = cleanName(name);
    if (S.charName && cleanName(S.charName) !== S.charName) { S.charName = cleanName(S.charName); save(); }
    if (!name) return;
    if (!/[㐀-鿿]/.test(name) && name.length < 4) return;   // 「v1」「Lv」這種是等級標記的碎片，不是名字
    if (name === S.charName) { nameCand = null; nameCandN = 0; return; }   // 中間又認回原本的名字：不算「連續」
    // 同一個名字的誤讀（差一個字，或後面多黏了「Lv1」之類的字）：後面多黏字才留比較短的那個，不當成換角色
    // （前面少字是頭像把第一個字蓋掉了：「浣全法克」→「全法克」→「法克」，不能越削越短）
    if (S.charName && similarName(S.charName, name)) {
      nameCand = null; nameCandN = 0;
      if (name.length < S.charName.length && S.charName.startsWith(name)) {
        if (S.sheetFor === S.charName) S.sheetFor = name;
        if (S.learnedFor === S.charName) S.learnedFor = name;
        S.charName = name; save();
      } else if (name.length > S.charName.length && name.endsWith(S.charName) && /^[㐀-鿿]+$/.test(name.slice(0, name.length - S.charName.length))) {
        // 之前被削短了（「法克」），現在讀到完整的「浣全法克」：換回完整的
        if (S.sheetFor === S.charName) S.sheetFor = name;
        if (S.learnedFor === S.charName) S.learnedFor = name;
        S.charName = name; save();
      }
      return;
    }
    // 還沒有名字就直接採用；要「換」名字（可能是換角色）才需要連續兩次認到同一個
    // 一局之中角色不會換人：已經讀過屬性時，要連續 4 次認到同一個新名字才算（換一局會在大廳清掉，不靠這裡）
    if (S.charName) {
      if (name !== nameCand) { nameCand = name; nameCandN = 1; return; }
      if (++nameCandN < (S.sheet ? 4 : 2)) return;
    }
    const sameChar = S.learnedFor && similarName(S.learnedFor, name);
    try { const a = JSON.parse(host.dataset.nameChg || '[]'); a.push(new Date().toTimeString().slice(0, 8) + ' ' + S.charName + '→' + name + (sameChar ? '' : '（換角色）')); host.dataset.nameChg = JSON.stringify(a.slice(-8)); } catch (e) {}
    if (!sameChar) { S.learned = {}; S.sheet = null; S.sheetFor = ''; S.bought = {}; }
    S.charName = name; S.learnedFor = name;
    if (sameChar && S.sheet) S.sheetFor = name; // 同一個角色只是名字認法不同：不用重讀
    save();
  }
  function similarName(a, b) {
    if (!a || !b) return false;
    a = cleanName(a); b = cleanName(b);
    if (a === b) return true;
    const [s, l] = a.length <= b.length ? [a, b] : [b, a];
    if (s.length >= 2 && l.length - s.length <= 2 && l.endsWith(s)) return true;   // 前面被頭像蓋掉一兩個字
    if (Math.min(a.length, b.length) < 3) return false;
    if (l.startsWith(s) && l.length - s.length <= 3) return true;
    return levenshtein(a, b) <= 1;
  }
  function levenshtein(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }

  // ---------- 操作遊戲（模擬滑鼠／鍵盤；Unity 不檢查事件是不是真人產生的）----------
  const gameCanvas = () => document.querySelector('#game') || document.querySelector('canvas');
  // 遊戲視窗不在前景（例如切去別的視窗）時，Unity 會把滑鼠／鍵盤輸入全部擱著不處理，
  // 所以每次操作前先送一個「視窗拿到焦點」事件讓它恢復接收輸入。
  async function wakeGame() {
    if (document.hasFocus()) return;
    window.dispatchEvent(new FocusEvent('focus'));
    await sleep(80);
  }
  async function gameClick(x, y) {
    const cv = gameCanvas();
    if (!cv) return;
    clearOverlay();
    await wakeGame();
    const o = b => ({ bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: b, view: window });
    const p = { pointerId: 1, pointerType: 'mouse', isPrimary: true };
    cv.dispatchEvent(new PointerEvent('pointermove', { ...o(0), ...p }));
    cv.dispatchEvent(new MouseEvent('mousemove', o(0)));
    await sleep(60);
    cv.dispatchEvent(new PointerEvent('pointerdown', { ...o(1), ...p }));
    cv.dispatchEvent(new MouseEvent('mousedown', o(1)));
    await sleep(90);
    cv.dispatchEvent(new PointerEvent('pointerup', { ...o(0), ...p }));
    cv.dispatchEvent(new MouseEvent('mouseup', o(0)));
    cv.dispatchEvent(new MouseEvent('click', o(0)));
  }
  async function gameKey(key, code, keyCode) {
    const cv = gameCanvas();
    if (!cv) return;
    clearOverlay();
    await wakeGame();
    try { cv.focus({ preventScroll: true }); } catch (e) {}
    for (const type of ['keydown', 'keyup']) {
      const e = new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true, composed: true, view: window });
      for (const k of ['keyCode', 'which']) Object.defineProperty(e, k, { get: () => keyCode });
      cv.dispatchEvent(e);
    }
  }

  // 滾輪：Unity 的清單（背包、商店）用滾輪捲動；ticks > 0 往下
  async function gameScroll(x, y, ticks) {
    const cv = gameCanvas();
    if (!cv) return;
    await wakeGame();
    const o = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: window };
    // Unity 用 pointermove 記滑鼠位置（只送 mousemove 的話，滾輪會捲到真正滑鼠所在的地方）
    cv.dispatchEvent(new PointerEvent('pointermove', { ...o, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    cv.dispatchEvent(new MouseEvent('mousemove', o));
    await sleep(40);
    for (let i = 0; i < Math.abs(ticks); i++) {
      cv.dispatchEvent(new WheelEvent('wheel', { ...o, deltaY: ticks > 0 ? 120 : -120, deltaMode: 0 }));
      await sleep(35);
    }
  }

  // ---------- QTE：畫面上一排 WASD／方向鍵，限時從左到右按 ----------
  // QTE 的畫面還沒實際看過：用文字辨識找「整行只有 WASD 和箭頭」的那一行（同一高度的幾個格子合成一行），照左到右的順序送出按鍵。
  // 箭頭要用 PaddleOCR 才讀得出來（Tesseract 的字庫沒有箭頭）。
  const QTE_KEY = { W: ['w', 'KeyW', 87], A: ['a', 'KeyA', 65], S: ['s', 'KeyS', 83], D: ['d', 'KeyD', 68],
    '↑': ['ArrowUp', 'ArrowUp', 38], '↓': ['ArrowDown', 'ArrowDown', 40], '←': ['ArrowLeft', 'ArrowLeft', 37], '→': ['ArrowRight', 'ArrowRight', 39] };
  const QTE_ARROW = { '↑': '↑', '⬆': '↑', '▲': '↑', '∧': '↑', '↓': '↓', '⬇': '↓', '▼': '↓', '∨': '↓', '←': '←', '⬅': '←', '◀': '←', '<': '←', '→': '→', '➡': '→', '▶': '→', '>': '→' };
  let qteHintSig = '', qteHintAt = 0;
  const QTE_HINT = /QTE|照順序按|要立刻反應|快按|快點按|按下|依序|連打|連按|快速反應|反應過來|來不及|快躲|閃避！|倒數|⚠|快[！!]|快跑|要裂|要塌|要倒/i;
  let qteLog = [], qteSig = '', qteAt = 0, qteScanAt = 0, peekSkips = 0;
  function qteSeq(text) {
    const t = String(text || '').replace(/[\s,，、|·.。:：\[\]【】()（）「」]/g, '');
    if (t.length < 2 || t.length > 12) return null;
    const out = [];
    for (const ch of t) {
      const u = ch.toUpperCase();
      if ('WASD'.includes(u)) out.push(u);
      else if (QTE_ARROW[ch]) out.push(QTE_ARROW[ch]);
      else return null;
    }
    return out;
  }
  // 同一高度的格子（一格一個字，OCR 可能拆成好幾行）合起來，左到右
  function qteFind(lines) {
    const ls = (lines || []).filter(l => l && l.text && String(l.text).trim());
    const rows = [];
    for (const l of ls.slice().sort((a, b) => a.y - b.y)) {
      const h = Math.max(10, (l.yb || l.y + 10) - (l.yt || l.y - 10));
      const r = rows.find(r => Math.abs(r.y - l.y) < h * 0.6);
      if (r) r.ls.push(l); else rows.push({ y: l.y, ls: [l] });
    }
    for (const r of rows) {
      const parts = r.ls.sort((a, b) => (a.xl != null ? a.xl : a.x) - (b.xl != null ? b.xl : b.x));
      const seq = qteSeq(parts.map(l => l.text).join(''));
      if (seq) return { seq, text: parts.map(l => l.text).join(' ') };
    }
    return null;
  }
  async function qteScan(bmp, lay, why) {
    qteScanAt = Date.now();
    const ls = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.05, x1: 0.95, y0: 0.08, y1: 0.92 }, { base: chrome.runtime.getURL(''), maxLines: 30 });
    const f = qteFind(ls);
    if (!f) { qteLog.push('沒找到按鍵：' + ls.map(l => l.text).join('｜').slice(0, 240)); if (qteLog.length > 20) qteLog.shift(); }
    return f;
  }
  // 「照順序按！」：畫面中間一排方格（目前那格是黃色），格子裡是大箭頭或 WASD。箭頭是圖、文字辨識讀不出來，
  // 所以直接看像素（lib/preprocess.js 的 qteTiles）找方格和箭頭方向；看起來像字母的格子再用文字辨識讀。格數不限。
  let qteImgAt = 0;
  async function qteFromImage(bmp, lay) {
    qteImgAt = Date.now();
    const C = lay.canvas, k = bmp.width / innerWidth;
    const R = { x0: 0.18, x1: 0.82, y0: 0.22, y1: 0.78 };
    const sx = Math.max(0, Math.round((C.x + R.x0 * C.w) * k)), sy = Math.max(0, Math.round((C.y + R.y0 * C.h) * k));
    const sw = Math.min(bmp.width - sx, Math.round((R.x1 - R.x0) * C.w * k)), sh = Math.min(bmp.height - sy, Math.round((R.y1 - R.y0) * C.h * k));
    if (sw < 50 || sh < 50) return null;
    const f = Math.min(1, 720 / sw), w = Math.round(sw * f), h = Math.round(sh * f);
    const cv = new OffscreenCanvas(w, h), cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
    const r = globalThis.HulinPre.qteTiles(cx.getImageData(0, 0, w, h));
    if (!r || r.start < 0) return null;
    const todo = r.tiles.slice(r.start);
    // 方格座標 → 遊戲畫面的比例（給文字辨識讀字母用）
    const frac = t => ({ x0: R.x0 + (t.x0 / w) * (R.x1 - R.x0), x1: R.x0 + (t.x1 / w) * (R.x1 - R.x0), y0: R.y0 + (t.y0 / h) * (R.y1 - R.y0), y1: R.y0 + (t.y1 / h) * (R.y1 - R.y0) });
    const seq = [];
    for (const t of todo) {
      if (t.key) { seq.push(t.key); continue; }
      let got = null;
      try {
        const ls = await globalThis.HulinOcr.ocrRegion(bmp, lay, frac(t), { base: chrome.runtime.getURL(''), maxLines: 2 });
        const txt = ls.map(l => l.text).join('').replace(/\s/g, '');
        const u = txt.toUpperCase();
        got = /^[WASD]$/.test(u) ? u : QTE_ARROW[txt] || (u.length === 1 && 'WASD'.includes(u) ? u : null);
        if (!got) qteLog.push(`方格讀不出來：「${txt}」`);
      } catch (e) {}
      if (!got) { if (qteLog.length > 20) qteLog.shift(); return null; }   // 有一格不確定就不按（按錯一樣失敗）
      seq.push(got);
    }
    return seq.length ? { seq, text: `方格 ${r.tiles.length} 格，從第 ${r.start + 1} 格` } : null;
  }
  async function qteFire(f, src) {
    const sig = f.seq.join('');
    if (sig === qteSig && Date.now() - qteAt < 4000) return false;   // 同一組剛按過
    qteSig = sig; qteAt = Date.now();
    for (const k of f.seq) {
      const [key, code, kc] = QTE_KEY[k];
      await gameKey(key, code, kc);
      await sleep(110);
    }
    qteLog.push(`${new Date().toLocaleTimeString('zh-TW', { hour12: false })} ${src}：按了 ${f.seq.join(' ')}（讀到「${f.text}」）`);
    if (qteLog.length > 20) qteLog.shift();
    try { host.dataset.qte = JSON.stringify({ t: Date.now(), src, seq: f.seq, text: f.text }); } catch (e) {}
    logEvent('qte', f.seq.join(' '));
    showPlay(`⌨ QTE：按了 ${f.seq.join(' ')}`);
    setTimeout(() => { if (/^⌨ QTE/.test(playMsg)) showPlay(''); }, 5000);
    return true;
  }

  // 截一張目前畫面 → ImageBitmap（失敗時顯示原因並回傳 null）
  function panelCovers(regions) {
    if (!S.visible) return false;
    const pr = host.shadowRoot ? (shadow.querySelector('.panel') || host).getBoundingClientRect() : host.getBoundingClientRect();
    if (!pr.width || !pr.height) return false;
    const C = layout().canvas;
    return regions.some(r => r && pr.left < C.x + r.x1 * C.w && pr.right > C.x + r.x0 * C.w && pr.top < C.y + r.y1 * C.h && pr.bottom > C.y + r.y0 * C.h);
  }
  const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
  // 連續好幾次截圖的動作（讀屬性、讀背包、挑開局裝備）：整段藏一次就好，不要每張截圖都藏一下又出現（會一閃一閃）
  let hideHold = 0;
  async function withPanelHidden(fn) {
    if (hideHold++ === 0) { host.style.visibility = 'hidden'; await nextFrame(); await nextFrame(); await sleep(30); }
    try { return await fn(); }
    finally { if (--hideHold === 0) host.style.visibility = ''; }
  }
  // format：預設 'png'（辨識文字、量顏色）；'jpeg' 只拿來看畫面有沒有變（截圖、解碼都快很多）
  // 截圖解碼：高解析度螢幕的截圖很大（4K 一張解開約 33 MB），超過上限就在解碼時直接縮小。
  // 省記憶體模式上限 1920 寬，平常 2880 寬（字還是夠清楚）。座標換算都是用截圖寬度÷視窗寬度，縮小不影響點的位置
  async function decodeCapture(dataUrl) {
    const blob = await (await fetch(dataUrl)).blob();
    const maxW = globalThis.HulinOcr.lowMem() ? 1920 : 2880;
    const dpr = devicePixelRatio || 1, w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
    if (w <= maxW) return createImageBitmap(blob);
    return createImageBitmap(blob, { resizeWidth: maxW, resizeHeight: Math.round(h * maxW / w), resizeQuality: 'high' });
  }
  async function captureBitmap(hidePanel, format) {
    let cap;
    const msg = { type: 'capture', format: format || 'png' };
    if (hidePanel && !hideHold) {
      host.style.visibility = 'hidden';
      try { await nextFrame(); await nextFrame(); await sleep(30); cap = await chrome.runtime.sendMessage(msg); }
      finally { host.style.visibility = ''; }
    } else cap = await chrome.runtime.sendMessage(msg);
    if (!cap) throw new Error('沒有回應');
    if (cap.error) {
      needGrant = !!cap.needGrant;
      if (cap.needGrant) setStatus('要先授權截圖：按工具列的小幫手圖示，或 Alt+Q。', 'err');
      else setStatus(cap.error, 'err');
      return null;
    }
    needGrant = false;
    if (cap.skipped) return null;
    const bm = await decodeCapture(cap.dataUrl);
    return (hidePanel || hideHold) ? bm : maskOverlay(bm);
  }
  // 不藏面板的快速檢查：截圖後把面板蓋到的地方塗黑，只算讀取範圍的亮字縮圖（看畫面有沒有變）
  async function quickThumb(bmp, L) {
    const C = L.canvas, k = bmp.width / innerWidth, r = L.regions.main;
    const x0 = Math.round((C.x + r.x0 * C.w) * k), y0 = Math.round((C.y + r.y0 * C.h) * k);
    const w = Math.max(8, Math.round((r.x1 - r.x0) * C.w * k)), h = Math.max(8, Math.round((r.y1 - r.y0) * C.h * k));
    const sc = Math.min(1, 480 / w), cw = Math.max(8, Math.round(w * sc)), ch = Math.max(8, Math.round(h * sc));
    const c = new OffscreenCanvas(cw, ch), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, x0, y0, w, h, 0, 0, cw, ch);
    const pr = (shadow.querySelector('.panel') || host).getBoundingClientRect();
    if (S.visible && pr.width) {
      g.fillStyle = '#000';
      g.fillRect((pr.left * k - x0) * sc - 4, (pr.top * k - y0) * sc - 4, pr.width * k * sc + 8, pr.height * k * sc + 8);
    }
    const id = g.getImageData(0, 0, cw, ch);
    return globalThis.HulinPre.thumbHash({ data: id.data, width: cw, height: ch });
  }

  // ---------- 升級：開背包加一點屬性 ----------
  // 升級的加點畫面還沒實際看過：照常理在背包的屬性區找「＋」（同一列數字右邊的加號，或寫著剩幾點的那一行），找不到就不點、請使用者截圖。
  let statTryAt = 0, statLog = [];
  // 背包右上角的「升級點 N　還沒到 5 的屬性 1 點 +1；已經 5 以上的要 2 點」：
  //   力量 1　敏捷 4　體質 0　[力量+1][敏捷+1][體質+1]
  //   感知 4　智力 4　魅力 0　[感知+1][智力+1][魅力+1]
  // 讀出剩幾點、每項原始數值，照流派挑一項點它的「X+1」；點數夠就連點（最多 4 次）
  const STAT6 = ['力量', '敏捷', '體質', '感知', '智力', '魅力'];
  function readStatAlloc(ls, bls) {
    const all = ls.map(l => l.text).join(' ');
    const pm = all.match(/升級[點黑]\s*(\d+)/);
    const raw = {};
    for (const a of STAT6) { const m = all.match(new RegExp(a + '\\s*(\\d+)(?![\\d+＋])')); if (m) raw[a] = Number(m[1]); }
    // 按鈕位置優先用「只讀按鈕區」那一次的結果（整行「力量 1 敏捷 4 體質 0　力量+1 敏捷+1 體質+1」中間空隙很大，按字數推算會歪）
    const btn = a => { const re = new RegExp(a + '\\s*[+＋]\\s*1'); const l = (bls || []).find(x => re.test(x.text)) || ls.find(x => re.test(x.text)); return l ? { x: wordX(l, re), y: l.y } : null; };
    return { pts: pm ? Number(pm[1]) : 0, raw, btn };
  }
  async function spendStatPoint(manual) {
    if (busy) { await sleep(300); if (busy) return; }
    busy = true;
    cancelPending();
    const H = globalThis.HulinShop, O = globalThis.HulinOcr, base = chrome.runtime.getURL('');
    const B = H.BUILDS[statKey()] || H.BUILDS.solo;
    let opened = false, info = '', spent = [], noPts = false, short = '', lastClick = null, misses = 0;
    try {
      showPlay(`⬆ 加屬性點：打開背包…`);
      await gameKey('b', 'KeyB', 66);
      await sleep(800);
      // 背包會記住上次捲到哪：先捲回最上面（升級點在右邊欄的最上方）
      { const lay = layout(); await gameScroll(lay.canvas.x + 0.65 * lay.canvas.w, lay.canvas.y + 0.6 * lay.canvas.h, -40); await sleep(350); }
      await withPanelHidden(async () => {
        for (let attempt = 0; attempt < 6 && spent.length < 4; attempt++) {
          if (attempt) await sleep(600);
          const bmp = await captureBitmap(true);
          if (!bmp) continue;
          let ls, bls = [];
          try {
            ls = await O.ocrRegion(bmp, layout(), { x0: 0.37, x1: 0.93, y0: 0.12, y1: 0.48 }, { base, maxLines: 20 });
            if (/升級[點黑]/.test(ls.map(l => l.text).join(' '))) bls = await O.ocrRegion(bmp, layout(), { x0: 0.72, x1: 0.93, y0: 0.12, y1: 0.48 }, { base, maxLines: 12 });
          } finally { bmp.close(); }
          info = ls.map(l => l.text).join('｜').slice(0, 200);
          if (/背包|身上的裝備|硬幣|升級/.test(info)) opened = true;
          const st = readStatAlloc(ls, bls);
          // 上一次點的有沒有生效：升級點要變少才算（以前沒確認，同一顆點了 4 次都說「已加」）
          if (lastClick) {
            if (st.pts < lastClick.pts) { spent.push(lastClick.want); if (S.sheet && S.sheet[lastClick.want] != null) S.sheet[lastClick.want] += 1; misses = 0; }
            else if (++misses >= 2) { short = `點了「${lastClick.want}+1」兩次，升級點都沒變（可能事件進行中不能配點，或沒點到按鈕）`; lastClick = null; break; }
            lastClick = null;
          }
          if (!st.pts) { if (opened) { noPts = true; break; } continue; }
          // 照流派的順序挑：先 nextStatPoint，點數不夠（5 以上要 2 點）就換下一個還沒到 5 的
          const sheet = Object.assign({}, S.sheet || {}, st.raw);
          const first = H.nextStatPoint(sheet, statKey());
          const cost = a => (st.raw[a] != null && st.raw[a] >= 5 ? 2 : 1);
          const order = [first].concat(B.stats.filter(a => a !== first));
          const want = order.find(a => cost(a) <= st.pts && st.btn(a));
          if (!want) { short = `剩 ${st.pts} 點，「${first}」要 ${cost(first)} 點`; break; }
          const b = st.btn(want);
          await gameClick(b.x, b.y);
          statLog.push(`${new Date().toLocaleTimeString('zh-TW', { hour12: false })} ${want}（剩 ${st.pts} 點）：點 (${Math.round(b.x)},${Math.round(b.y)})`);
          lastClick = { want, pts: st.pts };
          await sleep(700);
        }
      });
      if (opened) { await gameKey('b', 'KeyB', 66); await sleep(500); }
      if (spent.length || noPts) levelUpPending = false;
      if (spent.length) {
        save();
        logEvent('stat', spent.join('、'));
        showPlay(`⬆ 已加屬性點：${spent.join('、')}（${B.name}：${B.stats.join('→')}）`);
        setTimeout(() => { if (/^⬆ 已加/.test(playMsg)) showPlay(''); }, 6000);
      } else if (noPts) {
        showPlay(''); statLog.push('沒有升級點');
      } else if (short) {
        // 點了沒生效（多半是事件進行中）：2 分鐘後再試；點數不夠：等下一級
        const clickFail = /兩次/.test(short);
        if (!clickFail) levelUpPending = false;
        statLog.push(short);
        showPlay(`⬆ ${short}，${clickFail ? '等一下再試' : '等下一級再加'}`);
      } else {
        statLog.push('找不到：' + info);
        showPlay(opened ? `⬆ 背包裡找不到「X+1」的加點按鈕，這次先不點。請自己加，並在背包開著時截圖給我。` : '⬆ 背包沒有打開，這次先不加點。');
      }
    } catch (e) {
      showPlay('⬆ 加屬性點失敗：' + String((e && e.message) || e));
    } finally { busy = false; }
  }

  // ---------- 讀角色屬性：按 B 開背包 → 讀左邊的屬性區 → 再按 B 關掉 ----------
  async function readSheetNow(manual) {
    if (busy) { await sleep(300); if (busy) return; }
    busy = true;
    cancelPending();
    let rows = null, questNote = '';
    try {
      showPlay('📋 讀取角色屬性：打開背包…');
      await gameKey('b', 'KeyB', 66);
      await sleep(700);
      let opened = false;
      await withPanelHidden(async () => {
      // 背包打開有淡入動畫；用屬性條的黃色方塊找到屬性區（不管視窗比例），讀不到就再等一下重試
      for (let attempt = 0; attempt < 4 && !rows; attempt++) {
        if (attempt) await sleep(600);
        const bmp = await captureBitmap(true); // 面板先藏起來，免得蓋到背包
        if (!bmp) { if (needGrant) break; continue; }   // 截圖暫時失敗（例如每秒次數上限）：等一下再試，不要整個放棄
        let ls, reg = null;
        try {
          const lay = layout();
          reg = globalThis.HulinOcr.findSheetRegion(bmp, lay);
          if (reg) opened = true;
          else if (attempt < 3) continue;
          ls = await globalThis.HulinOcr.readSheet(bmp, lay, reg || REG.DEFAULT.sheet, { base: chrome.runtime.getURL('') });
          // 除錯：最後一次還是讀不到，把這張截圖留在頁面上（document.getElementById('hulin-helper-host').dataset.dbgShot）
          if (attempt === 3 && !Adv.parseSheet(ls)) await keepDebugShot(bmp);
        } finally { bmp.close(); }
        if (ls.some(l => /背包|裝備|經驗|等級|攻擊|先攻|防禦|屬性/.test(l.text))) opened = true;
        rows = Adv.parseSheet(ls);
        try { host.dataset.sheet = JSON.stringify({ t: Date.now(), attempt, reg: !!reg, lines: ls.map(l => l.squares + '|' + l.text), ok: !!rows }); } catch (e) {}
      }
      // 背包開著：順便讀左邊人物屬性區的委託（整個左半邊多讀一次）
      if (opened && Quest()) {
        try {
          const bq = await captureBitmap(true);
          if (bq) { try { questNote = questFromBag(await globalThis.HulinOcr.ocrRegion(bq, layout(), { x0: 0.02, x1: 0.42, y0: 0.06, y1: 0.98 }, { base: chrome.runtime.getURL(''), maxLines: 60 })); } finally { bq.close(); } }
        } catch (e) { console.warn('[後室小幫手] 讀委託', e); }
      }
      // 背包開著：順便讀身上的裝備和背包裡的東西（商店優先度要用）
      if (opened && globalThis.HulinShop && globalThis.HulinShop.ready) {
        try { const inv = await readInvWhileOpen(); if (inv) { const keep = Object.assign({}, inv); delete keep.rowsAt; noteInv(S.inv && similarName(S.invFor, S.charName) ? S.inv : null, keep); S.inv = keep; S.invAt = Date.now(); S.invFor = S.charName || ''; save(); } } catch (e) {}
      }
      });
      // 只有確定背包有打開才再按一次 B（不然反而會把它打開）
      if (opened || rows) { await gameKey('b', 'KeyB', 66); await sleep(600); }
      if (!rows && !manual) sheetFailAt = Date.now();
      if (rows) {
        S.sheet = rows; S.sheetFor = S.charName || '';
        S.learned = Object.assign({}, S.learned, rows);
        if (S.charName) S.learnedFor = S.charName;
        save();
        showPlay('📋 已從背包讀到屬性：' + STATS.map(k => `${k}${rows[k] >= 0 ? '+' : ''}${rows[k]}`).join(' ') + (questNote ? '。📜 ' + questNote : ''));
        setTimeout(() => { if (/^📋 已從背包/.test(playMsg)) showPlay(''); }, 5000);
      } else {
        showPlay('📋 讀不到屬性' + (opened ? '（背包有開，但看不清楚）' : '（背包沒有打開；聊天框在打字時按 B 不會開背包）') + '。可以在 ⚙ 按「讀取角色屬性」再試一次。' + (questNote ? '📜 ' + questNote : ''));
      }
    } catch (e) {
      showPlay('📋 讀取屬性失敗：' + String((e && e.message) || e));
    } finally { busy = false; }
    if (rows && lastRaw) { lastRes = Adv.analyze(lastRaw.main, lastRaw.header, advCtx()); render(); }
    if (manual || rows) analyzeNow(true);
  }

  async function keepDebugShot(bmp) {
    try {
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      c.getContext('2d').drawImage(bmp, 0, 0);
      const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
      host.dataset.dbgShot = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
    } catch (e) {}
  }

  // ---------- 讀背包內容（背包視窗已經打開時）----------
  // 右側清單：上面 11 列是身上的裝備，捲到下面是「背包裡」的物品（名稱一行＋說明一行）
  const INV_BG = [71, 68, 56];
  function invColumn(bmp, lay) {
    // 物品列的說明文字很長時，一列裡底色不到一半 → rowFrac 放寬，再把貼得很近的段落併回同一列
    const cols = globalThis.HulinOcr.findBoxColumns(bmp, lay, { x0: 0.3, y0: 0.15, x1: 0.99, y1: 0.98 }, INV_BG, 7, { rowFrac: 0.15 });
    const col = cols.sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0))[0] || null;
    if (col) {
      // 只併「很矮的碎段」：正常的物品列之間縫隙也可能只有 0.3%（視窗比較矮時），不能只看縫隙大小
      const hs = col.rows.map(r => r.y1 - r.y0).sort((x, y) => x - y);
      const typ = hs[Math.floor(hs.length * 0.75)] || 0;
      const rows = [];
      for (const r of col.rows) {
        const last = rows[rows.length - 1];
        const short = typ && ((r.y1 - r.y0) < typ * 0.6 || (last && (last.y1 - last.y0) < typ * 0.6));
        if (last && r.y0 - last.y1 < 0.004 && short) last.y1 = r.y1; else rows.push(Object.assign({}, r));
      }
      col.rows = rows;
    }
    return col;
  }
  // 物品要穿在哪一格（只挑空著的格子）；不是裝備或格子都滿了就回傳 null
  const SLOT_KEY = { 3: ['右手', '左手'], 4: ['頭部'], 5: ['身體'], 6: ['腳部'], 7: ['飾品', '飾品2'], 8: ['背包'], 9: ['手套'], 10: ['斗篷'], 11: ['腰間'] };
  function emptySlotFor(inv, it) {
    if (!it || !inv || !inv.equip || !SLOT_KEY[it.slot]) return null;
    const keys = SLOT_KEY[it.slot];
    if (it.slot === 3) {
      // 武器：右手空著（空手）才穿
      return inv.equip['右手'] === null ? '右手' : null;
    }
    return keys.find(k => inv.equip[k] === null) || null;
  }
  async function readInvWhileOpen(opts) {
    opts = opts || {};
    const O = globalThis.HulinOcr, H = globalThis.HulinShop, base = chrome.runtime.getURL('');
    if (!H || !H.ready) return null;
    const lay = layout();
    // 先捲回最上面（上次可能停在下面）
    await gameScroll(lay.canvas.x + 0.65 * lay.canvas.w, lay.canvas.y + 0.6 * lay.canvas.h, -40);
    await sleep(350);
    // 背包是慢慢淡入的（約 1～3 秒），淡入時顏色比較暗、認不出物品列：等到認得出來為止（最多約 4 秒）
    let bmp = null, col = null, equipLines;
    for (let t = 0; t < 8; t++) {
      if (t) await sleep(500);
      bmp = await captureBitmap(true);
      if (!bmp) { if (needGrant) break; continue; }
      col = invColumn(bmp, lay);
      if (col && col.rows.length >= 4) break;
      bmp.close(); bmp = null;
    }
    if (!bmp) { invFail = col ? 'column:' + col.rows.length : 'column:none'; return null; }
    try {
      equipLines = await O.ocrRegion(bmp, lay, { x0: col.x0, x1: col.x0 + (col.x1 - col.x0) * 0.72, y0: 0.1, y1: 0.98 }, { base, maxLines: 40 });
    } finally { bmp.close(); }
    const inv = H.parseInventory(equipLines);
    if (!inv.seen) { invFail = 'parse:' + equipLines.map(l => l.text).join('/').slice(0, 300); return null; }
    invFail = '';
    const C = lay.canvas, w = col.x1 - col.x0;
    const cx = C.x + (col.x0 + w / 2) * C.w, cy = C.y + 0.6 * C.h;
    // 物品列：捲到下面，一列一列讀「名稱＋說明」；捲不動（內容一樣）就停
    let bag = {}, seen = new Set(), rowsAt = [], dbg = [];
    let prevKey = '';
    // 掛機時：背包裡有能穿的裝備、而那個欄位空著 → 直接按那一列的「裝備」鍵（穿上後清單會變，從頭重讀）
    const canEquip = opts.equip !== false && S.autoPlay && S.autoBuy !== false;
    const equipTried = new Set(), equipped = [], equipIds = [];
    let equipAgain = false;
    // 自動用道具：needs＝['heal','calm','food','water'] 裡還沒解決的；用掉一樣就從頭重讀（清單會變）
    const needs = Array.isArray(opts.use) ? opts.use.slice() : [];
    const useTried = new Set(), used = [];
    const dropList = Array.isArray(opts.drop) ? opts.drop : [], dropped = [];
    for (let pass = 0; pass < 6; pass++) {
      await gameScroll(cx, cy, 12);
      await sleep(450);
      bmp = await captureBitmap(true);
      if (!bmp) break;
      const texts = [];
      try {
        // 左右邊界用最上面裝備列量到的（物品列左邊有把手和「?」圖示，把手變灰時會把左緣量歪）；只取這次的列高
        const c2 = col, found = invColumn(bmp, lay) || col;
        for (const r of found.rows) {
          if (r.y1 - r.y0 < 0.025) continue;
          const ls = await O.ocrRegion(bmp, lay, { x0: c2.x0 + 0.105 * w, x1: c2.x0 + 0.81 * w, y0: r.y0, y1: r.y1 }, { base, maxLines: 3 });
          dbg.push(pass + ':' + Math.round(r.y0 * 1000) + '-' + Math.round(r.y1 * 1000) + ':' + ls.map(l => l.text).join('/'));
          if (ls.length < 2) continue;                 // 裝備列只有一行；物品列有名稱＋說明兩行
          // 「身上的裝備」那幾列（「[右手] 撬開的鋼筋」＋說明、右邊是「卸下」）也是兩行：不是背包裡的東西，跳過
          // （以前當成背包物品，又以為右手空著，點了「穿上」的位置＝「卸下」，把手上的武器卸掉了）
          if (/^\s*.{0,3}?[\[［【]\s*[㐀-鿿]{2}\s*[\]］】]|^\s*.{0,3}?[㐀-鿿][\]］】]/.test(ls[0].text) || /卸下/.test(ls.map(l => l.text).join(' '))) continue;
          const raw = ls[0].text.replace(/\s+(消耗品|工具|道具|武器|彈藥|頭部|身體|腳部|飾品|背包|手套|斗篷|腰間).*$/, '').trim();
          const desc = ls.slice(1).map(l => l.text).join(' ');
          texts.push(raw);
          if (seen.has(raw)) continue;
          seen.add(raw);
          // 名稱那一行再用幾種放大倍數讀，挑跟資料庫最像的
          const nm = await ocrItemName(bmp, lay, { x0: c2.x0 + 0.105 * w, x1: c2.x0 + 0.6 * w, y0: r.y0 + 0.04 * (r.y1 - r.y0), y1: r.y0 + 0.55 * (r.y1 - r.y0) }, desc, [raw]);
          const f = nm.id ? nm : H.findItem(raw, 0.5, desc);
          dbg.push('  → ' + (nm.text || '') + ' = ' + (f ? f.name : '？'));
          if (!f) continue;
          // 裝備列被裁掉「[飾」只剩「品壓乾的藍花」：開頭是欄位名的第二個字、而且這件正穿在身上 → 是裝備列，不是背包裡的
          if (Object.values(inv.equip || {}).includes(f.id) && /^[^㐀-鿿]{0,3}[手部體品包套篷間]\s*[\]］】]?/.test(ls[0].text) && !ls[0].text.replace(/^[^㐀-鿿]+/, '').startsWith(f.name)) { dbg.push('  （裝備列，跳過）'); continue; }
          const name = raw;
          const n = Number((name.match(/[x×X]\s*(\d+)/) || [])[1] || 1);
          const xi = H.item(f.id);
          const covers = needs.length && used.length < 3 && xi && xi.slot === 0 && !useTried.has(f.id) && (!opts.useIds || opts.useIds.includes(f.id)) ? needs.filter(nd => (xi[nd] || 0) > 0) : [];
          if (covers.length) {
            useTried.add(f.id);
            const bl = await O.ocrRegion(bmp, lay, { x0: c2.x0 + 0.76 * w, x1: c2.x0 + 0.92 * w, y0: r.y0, y1: r.y1 }, { base, maxLines: 1, targetWidth: 200 });
            // 消耗品右邊是「吃／喝／使用」和「丟掉」；第一顆鍵的位置跟裝備的「穿上」一樣
            const b = bl.find(l => /吃|喝|使|用|服|食/.test(l.text) && !/丟|卸/.test(l.text));
            dbg.push('  使用鍵？' + bl.map(l => l.text).join('/'));
            if (b) {
              await gameClick(C.x + (c2.x0 + 0.86 * w) * C.w, b.y);
              await sleep(900);
              used.push(itemName(f.id));
              for (const nd of covers) needs.splice(needs.indexOf(nd), 1);
              equipAgain = true;
              break;
            }
          }
          const up = canEquip && !equipTried.has(f.id) ? (emptySlotFor(inv, H.item(f.id)) ? { slot: emptySlotFor(inv, H.item(f.id)), why: '空著' } : H.upgradeSlot(inv, f.id)) : null;
          const key = up ? up.slot : null;
          if (key) {
            equipTried.add(f.id);
            const isW = H.item(f.id) && H.item(f.id).slot === 3;
            const bl = await O.ocrRegion(bmp, lay, { x0: c2.x0 + (isW ? 0.66 : 0.76) * w, x1: c2.x0 + 0.92 * w, y0: r.y0, y1: r.y1 }, { base, maxLines: 2, targetWidth: 260 });
            // 裝備類右邊是「穿上」「丟掉」；武器是「右手」「左手」「丟掉」。看到「卸下」＝已經穿著，不要點
            // 武器：點讀到的「右手」；其他：讀到「穿上」就點它，小字讀錯（「穿上」→「還」）時才點固定位置
            const txt = bl.map(l => l.text).join(' ');
            const named = bl.find(l => (isW ? /右/ : /穿|戴|裝/).test(l.text) && !/卸|丟/.test(l.text));
            const b = /卸/.test(txt) ? null : named || (!isW && bl.find(l => l.text.trim() && !/丟|使用|喝|吃|卸|左手|右手/.test(l.text)));
            dbg.push('  裝備鍵？' + txt);
            if (b) {
              // 「右手 左手」常被讀成同一行：點「右」那個字的位置（點整行的中間會落在兩顆鍵之間）
              await gameClick(named ? wordX(named, isW ? /右手?/ : /穿上?|戴上?|裝上?/) : C.x + (c2.x0 + 0.86 * w) * C.w, b.y);
              await sleep(700);
              const label = itemName(f.id) + (up.why && up.why !== '空著' ? `（${up.why}）` : '');
              equipIds.push({ id: f.id, key, prev: inv.equip[key] || null, n, label });
              inv.equip[key] = f.id;
              equipped.push(label);
              equipAgain = true;
              break;
            }
          }
          // 整理背包：丟掉計畫裡的那一樣（每次最多一樣）；「丟掉」鍵在使用／穿上鍵的右邊，讀得到才點
          if (dropList.includes(f.id) && !dropped.length) {
            const bl = await O.ocrRegion(bmp, lay, { x0: c2.x0 + 0.86 * w, x1: Math.min(0.99, c2.x0 + 1.04 * w), y0: r.y0, y1: r.y1 }, { base, maxLines: 1, targetWidth: 240 });
            const b = bl.find(l => /丟|扔/.test(l.text));
            dbg.push('  丟掉鍵？' + bl.map(l => l.text).join('/'));
            if (b) {
              await gameClick(b.x, b.y);
              await sleep(700);
              await confirmDrop(lay);
              dropped.push(itemName(f.id));
              equipAgain = true;
              break;
            }
          }
          bag[f.id] = (bag[f.id] || 0) + n;
          rowsAt.push({ id: f.id, y: C.y + (r.y0 + (r.y1 - r.y0) * 0.3) * C.h, x1: C.x + c2.x1 * C.w, w: w * C.w });
        }
      } finally { bmp.close(); }
      if (equipAgain) {
        // 剛穿上一件：清單變了，捲回最上面重新讀物品
        equipAgain = false;
        bag = {}; seen.clear(); rowsAt.length = 0; prevKey = '';
        await gameScroll(cx, cy, -40); await sleep(350);
        continue;
      }
      const k = texts.join('/');
      if (k === prevKey) break;
      prevKey = k;
    }
    await gameScroll(cx, cy, -40);
    // 確認真的穿上了：點完會重讀一次清單，東西還在背包裡（數量沒少）＝沒穿上（例如事件進行中不能整理背包、點歪了）
    const eqFail = [];
    for (const e of equipIds) {
      if ((bag[e.id] || 0) < e.n) continue;
      inv.equip[e.key] = e.prev;
      equipped.splice(equipped.indexOf(e.label), 1);
      eqFail.push(itemName(e.id));
    }
    if (eqFail.length) {
      inv.equipFail = eqFail;
      equipFails++;
      dbg.push('沒穿上：' + eqFail.join('、'));
      // 等一下（多半是事件結束後）再試，最多試 3 輪
      if (equipFails < 3) setTimeout(() => { equipPending = true; }, 90000);
    } else if (equipIds.length) equipFails = 0;
    // 穿上了東西：最上面讀到的「N/M 格」已經不準（少了那幾格，換背包連上限都變了），先當成不知道，下次讀背包再更新
    // （曾經穿上登山背包後還以為 11/11 滿了，「整理背包」把杏仁水和能量棒吃掉）
    if (equipped.length) { inv.equipped = equipped; inv.used = null; inv.cap = null; showPlay('🎒 穿上了：' + equipped.join('、')); }
    if (used.length) { inv.usedItems = used; if (inv.used != null) inv.used = Math.max(0, inv.used - used.length); }   // inv.used 是「用了幾格」，不要拿來放吃掉的道具（以前會蓋掉格數）
    if (dropped.length) inv.dropped = dropped;
    inv.bag = bag;
    inv.rowsAt = rowsAt;
    lastInvDebug = dbg;
    try { document.getElementById('hulin-helper-host').dataset.inv = JSON.stringify({ t: Date.now(), equip: inv.equip, ok: equipped, fail: inv.equipFail || [], dbg: dbg.slice(-25) }); } catch (e) {}
    return inv;
  }

  // 按 B 開背包 → 讀裝備與物品 → 再按 B 關掉；結果存在 S.inv
  // 按了「丟掉」之後如果跳出確認框：只點很短的「確定／丟掉／是」鍵
  async function confirmDrop(lay) {
    const bmp = await captureBitmap(true);
    if (!bmp) return;
    try {
      const ls = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.25, x1: 0.75, y0: 0.3, y1: 0.78 }, { base: chrome.runtime.getURL(''), maxLines: 8 });
      if (!ls.some(l => /丟|確定|確認/.test(l.text))) return;
      const ok = ls.find(l => l.text.trim().length <= 6 && /^(確定|確認|丟掉|丟吧|是|好)/.test(l.text.trim()));
      if (ok) { await gameClick(ok.x, ok.y); await sleep(600); }
    } finally { bmp.close(); }
  }
  // 背包滿了：先用掉缺的（挑便宜的），再丟掉一樣最沒用的
  let tidyAt = 0, gotSig = '';
  async function tidyBag(why) {
    tidyAt = Date.now();
    const H = globalThis.HulinShop;
    if (!H || !H.ready) return;
    const known = S.inv && (S.invFor === (S.charName || '') || similarName(S.invFor, S.charName)) && Date.now() - S.invAt < 300000 ? S.inv : await readInvNow('背包滿了，先看看裡面');
    if (!known) return;
    const pl = H.tidyPlan(known, vitals || {});
    if (!pl.use.length && !pl.drop.length) { showPlay('🎒 背包滿了，但沒有可以用掉或丟掉的東西'); return; }
    showPlay(`🎒 ${why}：${[pl.use.length ? '用掉 ' + pl.use.map(itemName).join('、') : '', pl.drop.length ? '丟掉 ' + pl.drop.map(itemName).join('、') : ''].filter(Boolean).join('；')}`);
    const inv = await readInvNow(why, { use: pl.needs, useIds: pl.use, drop: pl.drop });
    if (inv) {
      const msg = [(inv.usedItems || []).length ? "用了 " + inv.usedItems.join('、') : '', (inv.dropped || []).length ? '丟了 ' + inv.dropped.join('、') : ''].filter(Boolean).join('；');
      if (msg) { showPlay('🎒 整理背包：' + msg); logEvent('use', '整理背包 → ' + msg); }
      else if (pl.drop.length) showPlay('🎒 整理背包：找不到「丟掉」鍵，這次沒丟（請截圖背包畫面給我）');
    }
  }
  async function readInvNow(reason, opts) {
    if (busy) { await sleep(300); if (busy) return null; }
    busy = true;
    cancelPending();
    let inv = null;
    try {
      showPlay('🎒 ' + (reason || '讀背包') + '：打開背包…');
      await gameKey('b', 'KeyB', 66);
      await sleep(900);
      await withPanelHidden(async () => {
        for (let attempt = 0; attempt < 3 && !inv; attempt++) {
          if (attempt) await sleep(600);
          inv = await readInvWhileOpen(opts);
        }
      });
      // 讀不到內容也要確認背包是不是開著：開著就關掉，不然全自動會一直對著背包亂點
      let open = !!inv;
      if (!inv) {
        const bmp = await captureBitmap(true);
        if (bmp) { try { open = !!globalThis.HulinOcr.findSheetRegion(bmp, layout()); } finally { bmp.close(); } }
      }
      if (open) { await gameKey('b', 'KeyB', 66); await sleep(600); }
      vitals = null; needN = 0;   // 背包蓋住隊伍卡時量到的不算
      if (inv) { storeInv(inv); if (inv.dropped && S.inv && S.inv.used != null) { S.inv.used = Math.max(0, S.inv.used - inv.dropped.length); save(); } }
      else showPlay('🎒 讀不到背包內容' + (open ? '（背包已關上）' : '（背包可能沒打開）'));
    } catch (e) {
      showPlay('🎒 讀背包失敗：' + String((e && e.message) || e));
    } finally { busy = false; }
    return inv;
  }
  // 比對前後兩次讀到的背包：多出來的（中間逛過商店）＝自己買的、少掉的消耗品＝用掉了、手上的武器不見了＝用壞了
  function noteInv(prev, next) {
    const L = Learn(), H = globalThis.HulinShop;
    invSnap = next;
    const mark = invShopMark; invShopMark = shopVisit;
    if (!L || !LM || !prev || !next || !curRun || !H || !H.ready) return;
    const d = L.invDiff(prev, next, id => { const x = H.item(id); return !!(x && x.slot === 3 && x.durability); });
    if (shopVisit !== mark) for (const [id, n] of Object.entries(d.gained)) L.bought(LM, id, n);
    for (const [id, n] of Object.entries(d.lost)) { const x = H.item(id); if (x && (x.slot === 0 || id === 'duct_tape' || H.mods().some(m => m.item === id))) L.used(LM, id, n); }
    for (const w of d.broke) {
      L.weaponBroke(LM); logEvent('break', itemName(w)); if (S.modsDone) delete S.modsDone[w];
      curRun.steps = L.pushStep(curRun.steps || [], { evt: 'broke', t: Date.now(), title: `「${itemName(w)}」壞了`, v: {}, has: L.haves(prev, H.item) });
    }
    saveLearn();
  }
  function storeInv(inv) {
    const keep = Object.assign({}, inv);
    delete keep.rowsAt; delete keep.equipped; delete keep.usedItems;
    noteInv(S.inv && (S.invFor === (S.charName || '') || similarName(S.invFor, S.charName)) ? S.inv : null, keep);
    if (S.invFor !== (S.charName || '') && !similarName(S.invFor, S.charName)) S.modsDone = {};   // 換角色：強化紀錄重來
    S.inv = keep; S.invAt = Date.now(); S.invFor = S.charName || '';
    save();
    showPlay('🎒 ' + (inv.equipped ? '穿上了 ' + inv.equipped.join('、') + '。' : '') + (inv.equipFail ? '⚠ 沒穿上 ' + inv.equipFail.join('、') + '（可能事件進行中，等一下再試）。' : '') + '背包：' + invText(keep));
    setTimeout(() => { if (/^🎒 (穿上了|背包：)/.test(playMsg)) showPlay(''); }, 6000);
  }
  const itemName = id => { const x = globalThis.HulinShop && globalThis.HulinShop.ready ? globalThis.HulinShop.item(id) : null; return x ? x.n : String(id).replace(/^\?/, ''); };
  function invText(inv) {
    if (!inv) return '還沒讀過';
    const eq = Object.entries(inv.equip || {});
    const empty = eq.filter(([, v]) => v === null).map(([k]) => k.replace('2', ''));
    const worn = eq.filter(([, v]) => v).map(([k, v]) => `${k.replace('2', '')} ${itemName(v)}`);
    const bag = Object.entries(inv.bag || {}).map(([id, n]) => itemName(id) + (n > 1 ? '×' + n : ''));
    return [inv.coins != null ? `硬幣 ${inv.coins}` : '', inv.cap ? `背包 ${inv.used != null ? inv.used : "?"}/${inv.cap} 格` : '',
      worn.length ? '穿著：' + worn.join('、') : '', empty.length ? '空欄位：' + empty.join('、') : '',
      bag.length ? '背包裡：' + bag.join('、') : '背包裡：（沒有）'].filter(Boolean).join('；');
  }

  // ---------- 販賣機／商店 ----------
  // 商品卡片：灰底（選中的那張變黃）兩欄；卡片上有名稱、說明、「N 硬幣」和購買／買不了按鈕
  const CARD_BG = [[73, 70, 59], [108, 96, 40], [72, 63, 22]];
  // 物品名稱是粗體字，放大倍數不同時 OCR 錯的字不一樣：兩種大小各讀一次，取跟資料庫最像的
  // extra：別的地方已經讀到的名稱（例如整列 OCR 的第一行），一起比
  async function ocrItemName(bmp, lay, region, hint, extra) {
    const O = globalThis.HulinOcr, H = globalThis.HulinShop, base = chrome.runtime.getURL('');
    let best = null, first = '';
    const clean = t => String(t || '').replace(/\s+(消耗品|工具|道具|武器|彈藥|頭部|身體|腳部|飾品|背包|手套|斗篷|腰間).*$/, '').split(/\s{2,}/)[0].trim();
    for (const t0 of extra || []) {
      const t = clean(t0);
      const f = t && H && H.ready ? H.findItem(t, 0.5, hint) : null;
      if (f && (!best || f.sim > best.sim)) best = Object.assign({ text: t }, f);
    }
    if (best && best.sim >= 0.99) return best;
    for (const tw of [1200, 700, 450]) {
      const ls = await O.ocrRegion(bmp, lay, region, { base, maxLines: 3, targetWidth: tw });
      const t = ls.length ? clean(ls[0].text) : '';
      if (!first) first = t;
      const f = t && H && H.ready ? H.findItem(t, 0.5, hint) : null;
      if (f && (!best || f.sim > best.sim)) best = Object.assign({ text: t }, f);
      if (best && best.sim >= 0.99) break;
    }
    return best || { text: first, id: undefined, name: first, sim: 0 };
  }
  async function readShop(bmp, lay) {
    const O = globalThis.HulinOcr, base = chrome.runtime.getURL('');
    const cols = O.findBoxColumns(bmp, lay, { x0: 0.05, y0: 0.15, x1: 0.66, y1: 0.9 }, CARD_BG, 8, { colFrac: 0.08, rowFrac: 0.2 });
    if (!cols.length) return null;
    const C = lay.canvas;
    const cards = [];
    let top = 1, bottom = 0;
    for (const c of cols.slice(0, 3)) {
      const rows = [];
      for (const r of c.rows) {
        const last = rows[rows.length - 1];
        if (last && r.y0 - last.y1 < 0.007) last.y1 = r.y1; else rows.push(Object.assign({}, r));
      }
      for (const r of rows) {
        if (r.y1 - r.y0 < 0.07) continue;
        const ls = await O.ocrRegion(bmp, lay, { x0: c.x0, x1: c.x1, y0: r.y0, y1: r.y1 }, { base, maxLines: 6 });
        let pl = ls.find(l => /\d+\s*硬[幣弊]/.test(l.text));
        let price = pl ? Number(pl.text.match(/(\d+)\s*硬[幣弊]/)[1]) : null;
        if (!pl) {
          // 選中的卡片是金底白字，價格數字常被吃掉（只讀到「硬幣」）：只把價格那一小塊放大再讀
          const ql = ls.find(l => /硬[幣弊]/.test(l.text) && l.y != null);
          if (ql) {
            const yc = (ql.y - C.y) / C.h;
            const pr = await O.ocrRegion(bmp, lay, { x0: c.x0, x1: c.x0 + 0.32 * (c.x1 - c.x0), y0: yc - 0.025, y1: yc + 0.025 }, { base, maxLines: 1, targetWidth: 320 });
            const m = pr.map(l => l.text).join(' ').match(/(\d+)\s*硬?/);
            if (m) { pl = ql; price = Number(m[1]); }
          }
        }
        if (!ls.length || !pl) continue;
        top = Math.min(top, r.y0); bottom = Math.max(bottom, r.y1);
        const desc = ls.slice(1).filter(l => l !== pl).map(l => l.text).join(' ');
        // 名稱在卡片左上（約上 30%、左 65%）
        const nm = await ocrItemName(bmp, lay, { x0: c.x0 + 0.01 * (c.x1 - c.x0), x1: c.x0 + 0.65 * (c.x1 - c.x0), y0: r.y0, y1: r.y0 + 0.3 * (r.y1 - r.y0) }, desc, [ls[0].text]);
        const name = nm.id ? nm.name : (nm.text || ls[0].text.split(/\s{2,}/)[0].trim());
        cards.push({
          name, id: nm.id, desc, price,
          cant: /買不了|不夠/.test(pl.text),
          x: Math.round(C.x + (c.x1 - (c.x1 - c.x0) * 0.18) * C.w), y: pl.y,
          box: { x0: C.x + c.x0 * C.w, x1: C.x + c.x1 * C.w, y0: C.y + r.y0 * C.h, y1: C.y + r.y1 * C.h },
        });
      }
    }
    if (!cards.length) return null;
    // 上方「硬幣 6 背包 3/10 格」、下方「買好了，繼續探索」
    const head = await O.ocrRegion(bmp, lay, { x0: Math.max(0, cols[0].x0 - 0.03), x1: 0.99, y0: Math.max(0, top - 0.15), y1: top - 0.01 }, { base, maxLines: 4 });
    const ht = head.map(l => l.text).join(' ');
    const sh = { cards, coins: null, used: null, cap: null, done: null, title: head.length ? head[0].text.split(/\s{2,}/)[0].replace(/^\S\s+(?=\S{2,})/, '').trim() : '' };
    let m;
    if ((m = ht.match(/硬[幣弊]\s*(\d+)/))) sh.coins = Number(m[1]);
    if ((m = ht.match(/(\d+)\s*\/\s*(\d+)\s*格/))) { sh.used = Number(m[1]); sh.cap = Number(m[2]); }
    const foot = await O.ocrRegion(bmp, lay, { x0: Math.max(0, cols[0].x0 - 0.03), x1: 0.75, y0: Math.min(0.9, bottom + 0.01), y1: 0.97 }, { base, maxLines: 8 });
    const dl = foot.find(l => /買好了|繼續探索/.test(l.text));
    if (dl) sh.done = { x: dl.x, y: dl.y };
    return sh;
  }

  // ---------- 開局裝備（建角色時用點數挑，一列一樣：名稱、說明、「N 點」、－／＋）----------
  async function gearRows(bmp, lay) {
    const O = globalThis.HulinOcr, base = chrome.runtime.getURL('');
    const cols = O.findBoxColumns(bmp, lay, { x0: 0.06, y0: 0.15, x1: 0.62, y1: 0.93 }, CARD_BG, 8, { colFrac: 0.08, rowFrac: 0.2 });
    const c = cols.sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0))[0];
    if (!c) return [];
    const w = c.x1 - c.x0, C = lay.canvas, out = [];
    for (const r of c.rows) {
      if (r.y1 - r.y0 < 0.05) continue;
      let m = null;
      for (const tw of [160, 300]) {
        const cost = await O.ocrRegion(bmp, lay, { x0: c.x0 + 0.66 * w, x1: c.x0 + 0.77 * w, y0: r.y0, y1: r.y1 }, { base, maxLines: 1, targetWidth: tw });
        m = cost.length && cost[0].text.match(/(\d+)\s*[點黑默]?/);
        if (m) break;
      }
      if (!m) continue;
      const body = await O.ocrRegion(bmp, lay, { x0: c.x0 + 0.01 * w, x1: c.x0 + 0.66 * w, y0: r.y0, y1: r.y1 }, { base, maxLines: 3 });
      const desc = body.slice(1).map(l => l.text).join(' ');
      // 名稱那一行大約在列高的 15%～55%（切太緊會把字切掉）
      const nm = await ocrItemName(bmp, lay, { x0: c.x0 + 0.01 * w, x1: c.x0 + 0.45 * w, y0: r.y0 + 0.08 * (r.y1 - r.y0), y1: r.y0 + 0.6 * (r.y1 - r.y0) }, desc, body.length ? [body[0].text] : []);
      out.push({ name: nm.id ? nm.name : nm.text, id: nm.id, desc, cost: Number(m[1]),
        plus: { x: Math.round(C.x + (c.x0 + 0.952 * w) * C.w), y: Math.round(C.y + (r.y0 + r.y1) / 2 * C.h) } });
    }
    return out;
  }
  async function gearHeader(bmp, lay) {
    const O = globalThis.HulinOcr, base = chrome.runtime.getURL('');
    const a = await O.ocrRegion(bmp, lay, { x0: 0.6, x1: 0.97, y0: 0.05, y1: 0.17 }, { base, maxLines: 2 });
    const t = a.map(l => l.text).join(' ');
    const m = t.match(/(\d+)\s*\/\s*(\d+)\s*點/);
    const d = await O.ocrRegion(bmp, lay, { x0: 0.82, x1: 0.93, y0: 0.05, y1: 0.17 }, { base, maxLines: 1, targetWidth: 300 });
    const done = d.find(l => /完成|成/.test(l.text));
    return { left: m ? Number(m[1]) : null, total: m ? Number(m[2]) : null, done: done ? { x: done.x, y: done.y } : null };
  }
  let gearDoneFor = '';
  // 建角色畫面的「挑選開局裝備（還剩 N 點）」按鈕：只在按鈕附近（右下）找字，免得跟左邊的字黏成一行而點歪
  async function openGearPicker() {
    if (busy) return;
    busy = true;
    try {
      const lay = layout();
      const bmp = await captureBitmap(panelCovers([{ x0: 0.33, x1: 0.645, y0: 0.72, y1: 0.95 }]));
      if (!bmp) return;
      let ls;
      try { ls = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.33, x1: 0.645, y0: 0.72, y1: 0.95 }, { base: chrome.runtime.getURL(''), maxLines: 4 }); }
      finally { bmp.close(); }
      const l = ls.find(x => /開局裝備|局裝/.test(x.text));
      if (l) { showPlay('🎒 打開「挑選開局裝備」'); await gameClick(l.x + 40, l.y); }
    } finally { busy = false; }
  }
  // 一行 OCR 裡常黏了好幾個按鈕（「看完整紀錄 回到大廳」）：用字寬（≈行高）從比較近的那一端推算某幾個字的中心
  function wordX(l, re) {
    const t = l.text, m = t.match(re);
    if (!m || l.xl == null) return l.x;
    const wt = ch => /\s/.test(ch) ? 0.4 : /[!-~]/.test(ch) ? 0.55 : 1;
    const chars = [...t];
    let before = 0, total = 0, mw = 0;
    const mi = [...t.slice(0, m.index)].length, ml = [...m[0]].length;
    chars.forEach((ch, i) => { const w = wt(ch); total += w; if (i < mi) before += w; else if (i < mi + ml) mw += w; });
    const cw = l.yb != null ? (l.yb - l.yt) * 0.95 : (l.xr - l.xl) / total;
    const mid = before + mw / 2;
    return mid <= total / 2 ? l.xl + mid * cw : l.xr - (total - mid) * cw;
  }

  // 過場／結局的多頁文字（右下有「點一下：下一頁」與「跳過 »」）：掛機時直接按「跳過」
  // 結算畫面（「看完整紀錄」「回到大廳」）：全自動而且要連續玩時按「回到大廳」
  let skipAt = 0;
  async function trySkipPages() {
    if (busy || Date.now() - skipAt < 4000) return;
    skipAt = Date.now();
    busy = true;
    try {
      const lay = layout(), base = chrome.runtime.getURL('');
      const bmp = await captureBitmap(panelCovers([{ x0: 0.5, x1: 1, y0: 0.82, y1: 1 }]));
      if (!bmp) return;
      let ls, res = [];
      try {
        ls = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.68, x1: 1, y0: 0.9, y1: 1 }, { base, maxLines: 2 });
        if (S.autoLoop !== false && !ls.some(l => /跳|下一[頁页]|點一下/.test(l.text)))
          res = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.5, x1: 0.95, y0: 0.82, y1: 0.97 }, { base, maxLines: 3 });
        // 結算畫面左下的「這次冒險留下了記憶碎片…這一趟一共走過 N 個不同的層」：記進掛機紀錄
        if (res.some(l => /回到大[廳厅]|到大[廳厅]/.test(l.text)) && curRun && !curRun.end) {
          const rl = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.1, x1: 0.6, y0: 0.84, y1: 0.96 }, { base, maxLines: 3 });
          endRun('結算', rl.map(l => l.text).join(' '));
        }
      } finally { bmp.close(); }
      const all = ls.map(l => l.text).join(' ');
      const sk = ls.find(x => /跳/.test(x.text) && !/下一[頁页]/.test(x.text));
      const back = res.find(l => /回到大[廳厅]|到大[廳厅]/.test(l.text));
      if (back) {
        showPlay('🤖 這一局結束了：回到大廳，準備下一局');
        await gameClick(wordX(back, /回到大[廳厅]|到大[廳厅]/), back.y);
      } else if (/下一[頁页]|點一下/.test(all) || sk) {
        const r = lay.canvas;
        // 「跳過」按鈕在最右下角；讀不到位置時改點畫面中間（＝下一頁）
        // 「跳過 »」按鈕固定在右下角（約畫布寬 86%～98%）；行的右緣常被雜訊拉長，不用推算
        if (sk) { showPlay('🤖 已點「跳過」'); await gameClick(r.x + 0.92 * r.w, sk.y); }
        else { showPlay('🤖 已點一下（下一頁）'); await gameClick(r.x + r.w / 2, r.y + r.h / 2); }
      }
    } finally { busy = false; }
  }

  // 主選單：按鈕那一列另外讀（「接著上次中斷的冒險」在主要讀取範圍的右邊緣，常被切掉）。
  // 三顆按鈕（一個人冒險／開房間／接著上次中斷的冒險）會被讀成同一行，按字數推算位置會被按鈕間的空隙帶歪（曾點到「開房間」），
  // 所以左右兩顆分開讀：選單面板固定寬、置中，兩顆按鈕大約在畫面中心往左、往右 100～300 px
  let menuAt = 0;
  async function menuStep() {
    if (busy || Date.now() - menuAt < 6000) return;
    menuAt = Date.now();
    busy = true;
    try {
      const lay = layout(), base = chrome.runtime.getURL(''), C = lay.canvas;
      const fx = px => Math.min(1, Math.max(0, px / C.w + 0.5));
      const right = { x0: fx(95), x1: fx(310), y0: 0.4, y1: 0.58 }, left = { x0: fx(-310), x1: fx(-95), y0: 0.4, y1: 0.58 };
      const bmp = await captureBitmap(panelCovers([{ x0: left.x0, x1: right.x1, y0: 0.4, y1: 0.58 }]));
      if (!bmp) return;
      let rl, ll;
      try {
        rl = await globalThis.HulinOcr.ocrRegion(bmp, lay, right, { base, maxLines: 3 });
        ll = await globalThis.HulinOcr.ocrRegion(bmp, lay, left, { base, maxLines: 3 });
      } finally { bmp.close(); }
      const resume = rl.find(l => /接著|接者|上次|中斷/.test(l.text));
      const solo = ll.find(l => /一個人|個人冒|人冒險/.test(l.text));
      const cxOf = R => C.x + (R.x0 + R.x1) / 2 * C.w;
      if (resume) { showPlay('🤖 主選單：接著上次中斷的冒險'); await gameClick(cxOf(right), resume.y); }
      else if (solo) { showPlay('🤖 主選單：一個人冒險'); await gameClick(cxOf(left), solo.y); }
      else showPlay('🤖 主選單：找不到「一個人冒險」');
    } finally { busy = false; }
  }

  // 大廳（建角色畫面）：開局裝備挑完後按「準備好了」，上面變成「開始冒險 (1/1)」就按它
  let lobbyAt = 0, readyAt = 0;
  async function lobbyStep() {
    if (busy || Date.now() - lobbyAt < 4000) return;
    lobbyAt = Date.now();
    busy = true;
    try {
      const lay = layout(), base = chrome.runtime.getURL('');
      const bmp = await captureBitmap(panelCovers([{ x0: 0.4, x1: 0.99, y0: 0, y1: 0.075 }]));
      if (!bmp) return;
      let top;
      try { top = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.4, x1: 0.99, y0: 0, y1: 0.075 }, { base, maxLines: 1 }); }
      finally { bmp.close(); }
      const tl = top.find(l => /開始冒|始冒險|冒險/.test(l.text));
      const m = tl && tl.text.match(/(\d+)\s*[\/／]\s*(\d+)/);
      if (tl && m && Number(m[2]) > 0 && Number(m[1]) >= Number(m[2])) {
        showPlay('🤖 開始冒險（下一局）');
        await gameClick(wordX(tl, /開始冒險|始冒險|開始冒|冒險/), tl.y);
        return;
      }
      // 按過「準備好了」20 秒內不再按（再按可能變成取消準備）
      const isReady = l => /準備好了|備好了/.test(l.text) && !/已經準備好了|等其他人/.test(l.text);
      let ml = (lastRaw && lastRaw.main || []).find(isReady);
      // 主畫面那次辨識偶爾漏掉最下面那排按鈕（換頭貼／記憶商店／準備好了）：只讀那一排再找一次
      if (!ml && tl && Date.now() - readyAt > 20000) {
        const R = { x0: 0.33, x1: 0.64, y0: 0.89, y1: 0.99 };
        const b2 = await captureBitmap(panelCovers([R]));
        if (b2) {
          try {
            ml = (await globalThis.HulinOcr.ocrRegion(b2, lay, R, { base, maxLines: 2 })).find(isReady);
            if (!ml && !host.dataset.dbgShot) await keepDebugShot(b2);
          } finally { b2.close(); }
        }
      }
      if (ml && Date.now() - readyAt > 20000) {
        readyAt = Date.now();
        showPlay('🤖 已按「準備好了」');
        await gameClick(wordX(ml, /準備好了|備好了/), ml.y);
      } else if (!ml && !tl) showPlay('🤖 在大廳，找不到「準備好了」／「開始冒險」');
      try { host.dataset.lobbyStep = JSON.stringify({ t: Date.now(), tl: tl && tl.text, ml: ml && ml.text, readyAgo: Date.now() - readyAt }); } catch (e) {}
    } finally { busy = false; }
  }
  async function closeGearPicker() {
    if (busy) return;
    busy = true;
    try {
      const bmp = await captureBitmap(panelCovers([{ x0: 0.6, x1: 0.97, y0: 0.05, y1: 0.17 }]));
      if (!bmp) return;
      let hd;
      try { hd = await gearHeader(bmp, layout()); } finally { bmp.close(); }
      if (hd.done) { showPlay('🎒 開局裝備：按「完成」'); await gameClick(hd.done.x, hd.done.y); await sleep(600); }
    } finally { busy = false; }
  }
  async function autoStartGear() {
    const H = globalThis.HulinShop;
    if (busy || !H || !H.ready) return;
    busy = true;
    cancelPending();
    const lay = layout(), C = lay.canvas;
    const cx = C.x + 0.33 * C.w, cy = C.y + 0.55 * C.h;
    const snap = async () => captureBitmap(true);
    // 開局清單要截好幾張：整段藏一次面板（不要每張閃一下）
    if (hideHold++ === 0) { host.style.visibility = 'hidden'; await nextFrame(); await nextFrame(); }
    try {
      let bmp = await snap();
      if (!bmp) return;
      let hd;
      try { hd = await gearHeader(bmp, lay); } finally { bmp.close(); }
      if (hd.left == null) { showPlay('🎒 開局裝備：讀不到剩幾點'); return; }
      gearDoneFor = (S.charName || '') + '|' + hd.total;
      // 讀完整個清單（要捲動）
      showPlay(`🎒 開局裝備：剩 ${hd.left} 點，讀清單中…`);
      const items = new Map();
      await gameScroll(cx, cy, -40); await sleep(350);
      let prev = '';
      for (let pass = 0; pass < 10; pass++) {
        bmp = await snap();
        if (!bmp) break;
        let rows;
        try { rows = await gearRows(bmp, lay); } finally { bmp.close(); }
        for (const r of rows) { const k = r.id || r.name; if (k && !items.has(k)) items.set(k, r); }
        const key = rows.map(r => r.id || r.name).join('/');
        if (key === prev) break;
        prev = key;
        await gameScroll(cx, cy, 5); await sleep(400);
      }
      // 新角色：裝備欄全空、背包空的
      // （第二輪：上一輪已經挑到的東西算在背包裡，免得重複挑）
      const have = Object.assign({}, gearHave);
      const inv = { equip: Object.fromEntries(H.EQUIP_ROWS.map(s => [s, null])), bag: have, coins: hd.left, used: Object.values(have).reduce((a, b) => a + b, 0), cap: 10, seen: true };
      const list = [...items.values()].map(r => ({ name: r.name, id: r.id, price: r.cost, canBuy: true }));
      const picks = H.plan(inv, list, { min: 2, max: 12, build: S.build, playstyle: S.playstyle, attrs: charAttrs(), learn: learnFn() });
      lastGear = { items: H.rank(inv, list, { build: S.build, playstyle: S.playstyle, attrs: charAttrs(), learn: learnFn() }), picks, left: hd.left, total: hd.total };
      render();
      showPlay('🎒 開局裝備：' + (picks.length ? '挑 ' + picks.map(p => p.item).join('、') : '沒有值得挑的'));
      // 一樣一樣按「＋」：從最上面往下找到那一列
      let left = hd.left;
      for (const p of picks) {
        if (!S.autoPlay) break;
        await gameScroll(cx, cy, -40); await sleep(350);
        let clicked = false;
        for (let pass = 0; pass < 10 && !clicked; pass++) {
          bmp = await snap();
          if (!bmp) break;
          let rows;
          try { rows = await gearRows(bmp, lay); } finally { bmp.close(); }
          const r = rows.find(x => (p.id && x.id === p.id) || x.name === p.name);
          if (!r) { await gameScroll(cx, cy, 4); await sleep(400); continue; }
          // 按「＋」，確認剩餘點數真的減少（沒反應就再按一次）
          for (let tries = 0; tries < 2 && !clicked; tries++) {
            await gameClick(r.plus.x, r.plus.y); await sleep(500);
            const b2 = await snap();
            if (!b2) break;
            let h2;
            try { h2 = await gearHeader(b2, lay); } finally { b2.close(); }
            if (h2.left == null || h2.left < left) { clicked = true; if (h2.left != null) left = h2.left; }
          }
          if (!clicked) break;
        }
        if (clicked) { gearLog.push(p.item); if (p.id) gearHave[p.id] = (gearHave[p.id] || 0) + 1; }
      }
      // 按「完成」
      bmp = await snap();
      if (bmp) {
        try { hd = await gearHeader(bmp, lay); } finally { bmp.close(); }
        if (S.autoPlay && hd.done) { await gameClick(hd.done.x, hd.done.y); await sleep(600); }
      }
      showPlay('🎒 開局裝備挑好了：' + (gearLog.length ? gearLog.join('、') : '（沒挑）') + '。' + (S.autoLoop !== false ? '接著按「準備好了」' : '按「準備好了」就開始（這一步留給你）'));
    } catch (e) {
      showPlay('🎒 開局裝備失敗：' + String((e && e.message) || e));
    } finally { busy = false; if (--hideHold === 0) host.style.visibility = ''; }
  }

  // 依背包狀態幫商品排優先度（lib/shop.js）
  function shopAdvice(sh) {
    const H = globalThis.HulinShop;
    if (!H || !H.ready) return Object.assign({}, sh, { ranked: [], plan: [], note: '物品資料庫還沒載入' });
    // 名字常有不同認法（「浣全法克」「浣全法朮」）：相似就算同一個角色的背包
    const known = S.inv && (S.invFor === (S.charName || '') || similarName(S.invFor, S.charName)) ? S.inv : null;
    const inv = JSON.parse(JSON.stringify(known || { equip: {}, bag: {} }));
    // 沒讀到背包時：至少把這一局自動買過的東西算進去（不然繩子這種「一個就夠」的會一直買）
    if (!known) for (const [id, n] of Object.entries(S.bought || {})) inv.bag[id] = (inv.bag[id] || 0) + n;
    if (sh.coins != null) inv.coins = sh.coins;
    if (sh.cap != null) { inv.used = sh.used; inv.cap = sh.cap; }
    const list = sh.cards.map(c => {
      const f = c.id ? { id: c.id } : H.findItem(c.name, 0.5, c.desc);
      return { name: c.name, id: f ? f.id : undefined, price: c.price, canBuy: !c.cant && (inv.coins == null || c.price <= inv.coins), card: c };
    });
    const ranked = H.rank(inv, list, { build: S.build, playstyle: S.playstyle, attrs: charAttrs(), learn: learnFn() });
    const plan = H.plan(inv, list, { min: 3, build: S.build, playstyle: S.playstyle, attrs: charAttrs(), learn: learnFn() });
    return Object.assign({}, sh, { ranked, plan, invKnown: !!known, inv });
  }

  // ---------- 自動點選 ----------
  // 同一個畫面只點一次：用「畫面類型＋標題＋選項＋最後兩行劇情」當簽名（商店再加上硬幣與商品）
  const sigOf = r => [r.kind, r.header, (r.rows || []).map(o => o.title).join('/'), (r.story || []).slice(-2).join('/'),
    r.shop ? r.shop.coins + ':' + r.shop.cards.map(c => c.name + c.price).join(',') : ''].join('|');

  function pickTarget(r) {
    const opts = r.options || [], rows = r.rows || [];
    let o = null, why = '';
    if (r.kind === 'choice') o = opts[r.best >= 0 ? r.best : (r.top != null ? r.top : 0)];
    else if (r.kind === 'vote') o = opts[r.best >= 0 ? r.best : 0];
    else if (r.kind === 'combat') {
      // 「逃跑」被擠到選項框下面：在最後一列上往下捲（捲完重新讀畫面）
      if (r.combat && r.combat.needScroll && rows.length) { const last = rows[rows.length - 1]; if (last.y != null) return { x: last.x, y: last.y, title: '往下捲找「逃跑」', scroll: 10 }; }
      let i = r.best;
      if (i < 0) i = opts.findIndex(x => x.ctype === 'attack');
      if (i < 0) i = opts.findIndex(x => /^攻擊/.test(x.title));
      // 戰鬥紀錄混進選項列（「命中！…造成 1 傷害」）：不要點它
      if (i < 0) i = opts.findIndex(x => x.ctype !== 'noise');
      o = i >= 0 ? opts[i] : null;
      if (!o) why = '戰鬥選單讀不到可以點的行動';
    } else if (r.kind === 'continue') {
      o = rows.find(x => /續/.test(x.title.slice(0, 3))) || rows[rows.length - 1];
      // 「看完之後按「繼續」」讀到了、底下的「繼續」鍵沒讀到字（畫面閃紅光、按鈕太暗）：點標題正下方那一列
      if (!o && r.headAt && r.headAt.yb != null) {
        const lh = Math.max(12, r.headAt.yb - r.headAt.yt);
        return { x: (r.headAt.xl != null ? r.headAt.xl : r.headAt.x) + lh * 2, y: r.headAt.yb + lh * 1.9, title: '繼續（照位置點）' };
      }
    }
    else if (r.kind === 'shop') {
      const sh = r.shop;
      if (sh && sh.cards.length) {
        // 依背包狀態算出來的購買清單：一次買一樣，買完重新讀畫面再決定下一樣
        const p = S.autoBuy !== false && sh.plan.find(x => x.card && x.canBuy !== false && shopFails[x.item] !== true);
        if (p) return { x: p.card.x, y: p.card.y, title: `買「${p.item}」（${p.price} 硬幣，優先度 ${p.score}）`, buy: { id: p.id, price: p.price, coins: sh.coins, item: p.item } };
        if (sh.done) return { x: sh.done.x, y: sh.done.y, title: '買好了，繼續探索' + (sh.plan.length ? '' : '（沒有值得買的）') };
        why = '找不到「買好了」按鈕';
      }
      if (!o) o = rows.find(x => /繼續探索|買好了|離開|不買/.test(x.title));
      // 商店視窗被收起來了：先打開（還沒逛過才開）
      const open = rows.find(x => /打開商店|逛商店/.test(x.title));
      if (open && !(sh && sh.cards.length) && shopVisit !== shopFinished) o = open;
      if (!o) why = why || '商店請自己決定要買什麼';
    }
    else why = '看不到選項';
    // 灰掉的「——已經做過了」不點，換別的
    if (o && o.done) { o = opts.find(x => !x.done) || null; if (!o) why = '選項都已經做過了'; }
    if (!o) return { why: why || '找不到可以點的選項' };
    if (o.y == null) return { why: '不知道選項的位置' };
    return { x: o.x, y: o.y, title: o.title, ctype: r.kind === 'combat' ? o.ctype : null, skill: r.kind === 'combat' && o.ctype === 'skill' && o.skill ? o.skill.key : null };
  }

  function cancelPending() { if (pending) { clearTimeout(pending.timer); clearInterval(pending.tick); pending = null; } }

  // 戰鬥時切回手動（⚙ →「全自動」）：全自動＋這個選項＋現在是戰鬥畫面 → 不點，交給玩家
  let combatHeld = false, combatNotifyAt = 0;
  const combatHold = () => !!(S.autoPlay && S.combatManual && lastRes && lastRes.kind === 'combat');

  function maybePlay() {
    if (!S.autoPlay || !lastRes) { cancelPending(); combatHeld = false; if (/^🤖|^⚔ 戰鬥中/.test(playMsg)) showPlay(''); return; }
    if (combatHold()) {
      cancelPending();
      if (!combatHeld) {
        combatHeld = true;
        // 讀錯一兩張畫面會「進出戰鬥」好幾次：1 分鐘內只通知一次
        if (Date.now() - combatNotifyAt > 60000) { combatNotifyAt = Date.now(); notify('⚔ 後室小幫手：戰鬥中', '請自己操作，打完會自動接著玩'); }
      }
      showPlay('⚔ 戰鬥中，請自己操作（打完會自動接著全自動）');
      return;
    }
    if (combatHeld) { combatHeld = false; lastProgressAt = Date.now(); if (/^⚔ 戰鬥中/.test(playMsg)) showPlay(''); }
    const t = pickTarget(lastRes);
    const sig = sigOf(lastRes);
    if (!t.title) { cancelPending(); showPlay('🤖 這個畫面不點：' + t.why); return; }
    if (sig === lastClickSig) {
      if (lastRes.kind !== 'vote' && !clickRetried && Date.now() - lastClickAt > 12000) {
        clickRetried = true; lastClickSig = null; // 可能沒點到：再點一次
      } else { showPlay(`🤖 已點「${t.title}」，等畫面變（沒反應就自己點一下）`); return; }
    }
    if (pending && pending.sig === sig) return;
    cancelPending();
    const delay = Math.max(0, Number(S.playDelay) || 0) * 1000;
    const end = Date.now() + delay;
    const label = () => showPlay(`🤖 ${Math.max(0, (end - Date.now()) / 1000).toFixed(1)} 秒後點「${t.title}」（按「提示」取消）`);
    pending = { sig, t };
    label();
    pending.tick = setInterval(label, 250);
    pending.timer = setTimeout(async () => {
      const p = pending; cancelPending();
      if (!S.autoPlay || !p || !lastRes || sigOf(lastRes) !== p.sig) return; // 畫面已經變了
      if (lastClickSig !== null || !clickRetried) clickRetried = false;
      lastClickSig = p.sig; lastClickAt = Date.now();
      if (p.t.scroll) {
        fleeScrollAt = Date.now();
        showPlay(`🤖 ${p.t.title}`);
        await gameScroll(p.t.x, p.t.y, p.t.scroll);
        lastClickSig = null;
        setTimeout(() => analyzeNow(true), 500);
        return;
      }
      showPlay(`🤖 已點：${p.t.title}`);
      logEvent('pick', p.t.title);
      { const po = (lastRes.options || []).find(o => o.title === p.t.title && (p.t.y == null || o.y === p.t.y)); if (po && po.quest) questAct(po.quest, 'auto'); }
      if (!['vote', 'continue', 'shop', 'unknown'].includes(lastRes.kind)) { const pi = lastRes.options.findIndex(o => o.title === p.t.title && (p.t.y == null || o.y === p.t.y)); logStep(pi); startObs(pi); }
      if (p.t.skill) skillUse[p.t.skill] = (skillUse[p.t.skill] || 0) + 1;
      // 技能清單：按了「返回」或已經開過兩次 → 這場不再開（避免「技能→返回→技能」一直循環）
      if (p.t.ctype === 'skillmenu' && ++skillMenuOpens >= 2) skillMenuShut = true;
      if (p.t.ctype === 'back') skillMenuShut = true;
      if (p.t.buy) {
        // 同一樣東西點了兩次硬幣都沒變（可能讀錯價格或按鈕位置）→ 這次逛商店不再試它
        if (lastBuy && lastBuy.item === p.t.buy.item) shopFails[p.t.buy.item] = true;
        lastBuy = Object.assign({ at: Date.now() }, p.t.buy);
      }
      if (/^買好了/.test(p.t.title)) shopFinished = shopVisit;
      await gameClick(p.t.x, p.t.y);
    }, delay);
  }

  // 「開局裝備　剩 3/8 點」（「剩」常讀錯，直接找「數字/數字」）
  // 也要認得建角色一開始的按鈕「挑選開局裝備（還剩 8 點）」
  const GEAR_LEFT = /開局裝備.{0,6}?(\d+)\s*(?:[\/／]\s*\d+|[點黑貼])/;
  function afterAnalysis() {
    if (checkDanger()) return;
    if (checkNeeds()) return;
    if (checkCraft()) return;
    if (S.autoPlay && levelUpPending && Date.now() - statTryAt > 120000 && lastRes && lastRes.kind === 'choice' && !busy) { statTryAt = Date.now(); spendStatPoint(false).then(() => analyzeNow(true)); return; }
    const headText = lastRaw && Array.isArray(lastRaw.header) ? lastRaw.header.map(l => l.text).join(' ') : '';
    // 在遊戲裡：看得到選項／投票／戰鬥／繼續（大廳、商店、結算畫面不算）；標題的「Level N」只是輔助
    const playKinds = ['choice', 'vote', 'combat', 'continue'];
    const inGame = !gearOpen && lastRes && (playKinds.includes(lastRes.kind) || ((lastRes.level || /Level\s*\d/i.test(headText)) && lastRes.kind !== 'unknown' && lastRes.kind !== 'shop'));
    // 名字常有不同認法（「完全法克」「完全法克Lv1l」）：相似就算同一個角色，不重讀；讀失敗了 2 分鐘後再試一次，最多兩次
    // 提示模式不自動開背包：缺角色屬性時顯示「需要同步」按鈕，玩家按了才開（全自動才自動讀）
    if (S.autoPlay || !S.autoSheet || !S.charName || similarName(S.sheetFor, S.charName)) setSync(false);
    else if (inGame) setSync(true);
    if (S.autoPlay && S.autoSheet && inGame && S.charName && !similarName(S.sheetFor, S.charName)) {
      if (!similarName(sheetTried, S.charName)) { sheetTried = S.charName; sheetTries = 0; }
      // 不管名字怎麼認、有沒有回大廳：10 分鐘內最多自動開兩次背包
      // （名字誤讀、畫面上出現「準備好了」都會把上面的次數歸零，曾造成提示模式一直翻背包）
      sheetAutoAts = sheetAutoAts.filter(t => Date.now() - t < 600000);
      if (sheetTries < 2 && sheetAutoAts.length < 2 && Date.now() - sheetFailAt > 120000) {
        sheetTries++;
        sheetAutoAts.push(Date.now());
        try { host.dataset.sheetWhy = JSON.stringify({ t: Date.now(), name: S.charName, sheetFor: S.sheetFor, learnedFor: S.learnedFor, hasSheet: !!S.sheet }); } catch (e) {}
        readSheetNow(false);
        return;
      }
    }
    // 委託：劇情寫「接下了委託／新的委託」→ 記下來；全自動時劇情提到委託、目標完成 → 開背包看委託進度（3 分鐘最多一次）
    if (inGame && Quest() && lastRes && lastRes.story) {
      const st = lastRes.story.slice(-6).join(' ');
      if (/接下了?委託|接受了?委託|新的委託|委託[：:]/.test(st)) { const q = Quest().find(st, 0.8); if (q && !questRemoved.has(q.t) && !(questList()[q.t] && questList()[q.t].acc)) questAct({ act: 'accept', t: q.t }, 'story'); }
      if (S.autoPlay && S.questAuto !== false && lastRes.kind === 'choice' && !busy && Date.now() - questBagAt > 180000 && /委託|目標完成|交付/.test(st)) { questBagAt = Date.now(); readSheetNow(false); return; }
    }
    // 建角色的「開局裝備」：清單開著就自動挑；還沒開就先按「挑選開局裝備（還剩 N 點）」。每次建角色只做一輪
    if (lastRes && lastRes.level) { gearRounds = 0; gearHave = {}; }   // 真的進到樓層才算這輪建角色結束
    // 清單開著、但已經挑過兩輪：直接按「完成」關掉（不然會卡在清單裡）
    if (S.autoPlay && gearOpen && gearRounds >= 2) { closeGearPicker(); return; }
    if (S.autoPlay && S.autoBuy !== false && gearRounds < 2 && lastRaw && Array.isArray(lastRaw.main) && !(lastRes && lastRes.shop)) {
      const ml = lastRaw.main;
      if (gearOpen) { gearRounds++; gearLog = []; autoStartGear(); return; }
      const gl = ml.find(l => GEAR_LEFT.test(l.text));
      if (gl && Number(gl.text.match(GEAR_LEFT)[1]) > 0 && Date.now() - lastClickAt > 5000) {
        lastClickAt = Date.now();
        openGearPicker();
        return;
      }
    }
    // 進商店：先開背包看身上有什麼（每次逛商店讀一次），再依背包狀態決定買什麼
    if (S.autoPlay && S.autoBuy !== false && lastRes && lastRes.shop && invVisit !== shopVisit) {
      invVisit = shopVisit;
      readInvNow('逛商店前先看背包').then(inv => { if (inv) analyzeNow(true); });
      return;
    }
    // 背包滿了（讀到的格數滿了，或劇情寫放不下）：開背包整理，3 分鐘最多一次
    const storyNow = lastRes && lastRes.story ? lastRes.story.slice(-6).join(' ') : '';
    if (S.autoPlay && lastRes && lastRes.kind === 'choice' && !busy && Date.now() - tidyAt > 180000 &&
        ((S.inv && S.inv.cap && S.inv.used >= S.inv.cap) || /背包.{0,6}(滿了|已滿|放不下)|放不下了|裝不下|沒有空位|沒地方放/.test(storyNow))) {
      tidyBag('背包滿了').then(() => analyzeNow(true));
      return;
    }
    // 劇情裡撿到裝備（「得到「…」」）而且比身上的好、或那個欄位空著：開背包換上
    { const H = globalThis.HulinShop, gm = [...storyNow.matchAll(/(?:得到|獲得|撿到|拿到)了?\s*[「『]([^」』]{1,12})[」』]/g)].pop();
      if (S.autoPlay && S.autoBuy !== false && gm && gm[0] !== gotSig && H && H.ready && S.inv) {
        gotSig = gm[0];
        const f = H.findItem(gm[1], 0.6), x = f && H.item(f.id);
        if (f) { S.inv.bag = S.inv.bag || {}; S.inv.bag[f.id] = (S.inv.bag[f.id] || 0) + 1; if (S.inv.used != null) S.inv.used++; save(); }
        if (x && x.slot >= 3 && (emptySlotFor(S.inv, x) || H.upgradeSlot(S.inv, f.id))) equipPending = true;
      } }
    // 剛買了裝備：離開商店、回到一般選項時開背包，把它穿到空著的欄位
    if (S.autoPlay && S.autoBuy !== false && equipPending && lastRes && !lastRes.shop && (lastRes.kind === 'choice' || lastRes.kind === 'continue')) {
      equipPending = false;
      readInvNow('換上比較好的裝備').then(inv => { if (inv) analyzeNow(true); });
      return;
    }
    // 全自動＋連續玩：在大廳就準備好、開始下一局
    const mainAll = lastRaw && Array.isArray(lastRaw.main) ? lastRaw.main.map(l => l.text).join(' ') : '';
    // （大廳的讀取範圍只看得到下半部：屬性、開局裝備、「準備好了」；開局裝備還有點數沒花完就先等它挑）
    const gearLeft = Number((mainAll.match(GEAR_LEFT) || [])[1] || 0);
    if (/開局裝備/.test(mainAll)) try { host.dataset.lobby = JSON.stringify({ t: Date.now(), gearOpen, gearLeft, gearRounds, auto: S.autoPlay, loop: S.autoLoop, busy, main: layout().regions.main, n: (lastRaw.main || []).length, last: (lastRaw.main || []).slice(-2).map(l => l.text) }); } catch (e) {}
    if (S.autoPlay && S.autoLoop !== false && !gearOpen && /開局裝備/.test(mainAll) && /快速配點|永久能力|點數用完|記憶商店/.test(mainAll) &&
        !(gearLeft > 0 && S.autoBuy !== false && gearRounds < 2)) { lobbyStep(); return; }
    // 主選單（重新整理遊戲頁、斷線之後）：有「接著上次中斷的冒險」就按它，沒有就「一個人冒險」
    if (S.autoPlay && S.autoLoop !== false && lastRes && lastRes.kind === 'unknown' && /一個人冒險|個人冒險/.test(mainAll) && /開房間|房間代碼|公開房間/.test(mainAll)) { menuStep(); return; }
    // 「內容警告」對話框（原始版／簡化版，選過會記住）：蓋在選項上，不處理就一直點不到底下的選項 → 選「簡化版」
    // （按鈕字常讀錯：「原娩版　簡人版」；「簡化版」按鈕很寬，約在畫布寬 50%～74%，直接點 62%）
    const warnLine = S.autoPlay && lastRaw && Array.isArray(lastRaw.main) && lastRaw.main.find(l => /簡\S?版|\S化版/.test(l.text) || /原\S版.*\S{1,2}版/.test(l.text));
    if (warnLine && Date.now() - lastClickAt > 4000) {
      lastClickAt = Date.now();
      showPlay('🤖 內容警告：選「簡化版」（遊戲設定可改）');
      const C = layout().canvas;
      gameClick(C.x + 0.62 * C.w, warnLine.y);
      return;
    }
    if (warnLine) return;
    // 看不到選項時，可能是過場／結局的多頁文字（按「跳過」）或結算畫面（按「回到大廳」）
    if (S.autoPlay && lastRes && lastRes.kind === 'unknown') trySkipPages();
    maybePlay();
  }

  async function analyzeNow(force) {
    if (busy) return;
    if (document.visibilityState !== 'visible') return;
    busy = true;
    let fresh = false;
    if (force === true && globalThis.HulinOcr.engineInfo().loaded) setStatus('分析中…');
    try {
      const L = layout();
      let hide = panelCovers([L.regions.main, L.regions.header, !S.charName || (S.autoPlay && S.dangerPause !== false) ? L.regions.party : null]);   // 危險暫停要量隊伍卡的血條
      let procForce = !!force;
      // 面板蓋到讀取範圍時，不要每秒都把面板藏起來截圖（會一閃一閃）：
      // 先不藏、截一張看「面板以外」的畫面有沒有變；有變而且停下來了，才藏面板正式讀一次
      if (hide && force !== true) {
        const q = await captureBitmap(false, 'jpeg');
        if (!q) return;
        let qh;
        try { qh = await quickThumb(q, L); } finally { q.close(); }
        const qd = globalThis.HulinPre.thumbDiff(qh, quickPrev);
        quickPrev = qh;
        if (qd >= 2) { quickDirty = true; quickMoving++; }
        else quickMoving = 0;
        const softDue = force === 'soft' && Date.now() - hiddenAt > 8000;   // 全自動卡住時：最多每 8 秒藏一次重讀
        const settled = quickDirty && (qd < 2 || quickMoving > 3);         // 一直在動（動畫）也最多等 3 秒
        if (!settled && !softDue) return;
        procForce = true;
      }
      if (hide) hiddenAt = Date.now();
      // 平常每秒先截一張 JPEG 看畫面有沒有變（沒變就到此為止）；要辨識時才另外截一張沒失真的 PNG
      let bmp, peekThumb = null;
      if (!procForce) {
        const q = await captureBitmap(hide, 'jpeg');
        if (!q) return;
        let pk;
        let qf = null;
        try {
          if (S.autoQte !== false && !gearOpen && !invOpen && Date.now() - qteImgAt > 400) qf = await qteFromImage(q, layout());
          pk = await globalThis.HulinOcr.process(q, layout(), { key: 'tab', peek: true });
          peekSkips = pk.skipped ? peekSkips + 1 : 0;
          // 遊戲中畫面一直在動 2～8 次（QTE 的倒數條會讓畫面一直變）：每 2 秒最多在這張圖上找一次按鍵
          if (!qf && pk.skipped && S.autoQte !== false && peekSkips >= 2 && peekSkips <= 8 && Date.now() - qteHintAt < 8000 && Date.now() - qteScanAt > 2000 && lastRes && lastRes.kind !== 'shop' && !gearOpen)
            qf = await qteScan(q, layout());
        } finally { q.close(); }
        if (qf) { await qteFire(qf, '畫面在動'); return; }
        if (pk.skipped) { if (force) setStatus('畫面還在變，等一下再試'); return; }
        peekThumb = pk.thumb;
        procForce = true;
      }
      bmp = await captureBitmap(hide);
      if (!bmp) return;
      let resp, shopRead = null, loadTick = 0, sheetSeen = false, craftRead = null, qteHit = null;
      try {
        const lay = layout();
        // 模型還沒載好（第一次用、或剛換引擎）：狀態列顯示在載哪個、等了幾秒，不然看起來像當掉
        const ei0 = globalThis.HulinOcr.engineInfo();
        if (!ei0.loaded) {
          const t0 = Date.now(), pd = ei0.engine === 'paddle';
          const tick = () => setStatus(`載入${pd ? 'PaddleOCR' : 'Tesseract'}…${Math.round((Date.now() - t0) / 1000)} 秒（通常 ${pd ? '5～20' : '5～10'} 秒）`);
          tick(); loadTick = setInterval(tick, 1000);
        }
        try { resp = await globalThis.HulinOcr.process(bmp, lay, { force: procForce, thumb: peekThumb, key: 'tab', base: chrome.runtime.getURL('') }); }
        finally { clearInterval(loadTick); }
        if (hide && !resp.skipped) { quickDirty = false; quickMoving = 0; }
        // 商店（販賣機、收費亭…）：另外讀商品卡片
        const mt = resp.skipped ? '' : resp.main.map(l => l.text).join(' ');
        if (!resp.skipped && S.autoQte !== false) {
          // 提示字只看最新的幾行＋標題；同一段提示最多掃 8 秒（「⚠ 快！」這種字 QTE 結束後還會留在劇情裡）
          const tail = resp.main.slice(-4).map(l => l.text).join(' ') + ' ' + (resp.header || []).map(l => l.text).join(' ');
          const hinted = QTE_HINT.test(tail) || /照順序按|要立刻反應/.test(mt) || Date.now() - qteHintAt < 8000;
          // 只有文字（「AD」這種一行只有字母）不夠：主選單、載入畫面的雜字也會讀成這樣，曾經誤按。
          // 要最近 8 秒看過 QTE 提示字才信；畫面上找到方格（像素）就直接信
          const textHit = hinted ? qteFind(resp.main) || qteFind(resp.header) : null;
          qteHit = textHit || await qteFromImage(bmp, lay);
          if (!qteHit && QTE_HINT.test(tail)) {
            if (tail !== qteHintSig) { qteHintSig = tail; qteHintAt = Date.now(); }
            if (Date.now() - qteHintAt < 8000 && Date.now() - qteScanAt > 1500) qteHit = await qteScan(bmp, lay, 'hint');
          }
        }
        if (/買好了|繼續探索|硬[幣弊]/.test(mt)) shopRead = await readShop(bmp, lay);
        // 合成畫面（清單每一列右邊都有「放上去」）：讀清單，分析頁改列出做得出來的組合
        // （後面的字會透出一些物品清單：看到「消耗品／道具／放上去」再去確認左上角的「合成」或右上的「工作台」）
        if (!resp.skipped && !shopRead && /消耗品|道具|放上去|拼拼看|工作台/.test(mt)) {
          try {
            const base = chrome.runtime.getURL('');
            const tl = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.055, x1: 0.2, y0: 0.075, y1: 0.155 }, { base, maxLines: 1 });
            if (tl.some(l => /合成|台成|合戍/.test(l.text)) || craftScreen(await craftHead(bmp, lay))) craftRead = await readCraft(bmp, lay);
          } catch (e) { console.warn('[後室小幫手] 合成清單', e); }
        }
        // 背包視窗開著沒（屬性條的黃色方塊；字太小 OCR 讀不出來時靠這個）：開著就顯示「往目標的路」懸浮窗
        if (!resp.skipped && !shopRead && S.routeTarget && S.routeFloat !== false) { try { sheetSeen = !!globalThis.HulinOcr.findSheetRegion(bmp, lay); } catch (e) {} }
        // 建角色的「開局裝備」視窗：看左上角的視窗標題
        gearOpen = false;
        if (!shopRead && /點/.test(mt)) {
          const t = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.07, x1: 0.35, y0: 0.07, y1: 0.15 }, { base: chrome.runtime.getURL(''), maxLines: 1 });
          gearOpen = t.some(l => /開局|局裝/.test(l.text));
        }
        // 背包視窗的標題「背包與裝備」也在左上角那個位置；主要文字讀不出選項時（背包蓋住了）每 5 秒看一次
        bagTitle = false;
        if (!resp.skipped && !shopRead && !gearOpen && S.autoPlay && !/[①②③④⑤]|輪到你|選擇行動/.test(mt) && Date.now() - bagProbeAt > 5000) {
          bagProbeAt = Date.now();
          const t = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.07, x1: 0.35, y0: 0.07, y1: 0.15 }, { base: chrome.runtime.getURL(''), maxLines: 1 });
          bagTitle = t.some(l => /背包與|與裝備|包與裝/.test(l.text));
        }
        // 隊伍卡在某些視窗比例下頭像、名字、血條會黏成一行，逐行讀不出名字 → 整塊再讀一次
        const dn0 = resp.skipped ? null : Adv.detectName(resp.party);
        // 讀到的名字可疑（「法克wv」：中文後面黏著英文、只有兩個字以下）也重讀
        const oddName = dn0 && (/[㐀-鿿][A-Za-z]{1,3}$/.test(dn0) || dn0.length <= 2);
        if (!resp.skipped && (!dn0 || oddName) && (!S.charName || oddName || nameMiss++ % 10 === 0)) {
          // 先試：從頭像右邊開始讀（頭像照片跟名字黏在一起時，整行常變成「法克wv （ 中」）。讀到的行放在最前面，等級的「Lv2★」也靠它
          try {
            const pr = lay.regions.party;
            const nl = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: Math.max(pr.x0, 0.703), x1: pr.x1, y0: pr.y0, y1: pr.y1 }, { base: chrome.runtime.getURL(''), maxLines: 8 });
            if (Adv.detectName(nl)) resp.party = nl.concat(resp.party);
          } catch (e) {}
        }
        if (!resp.skipped && !Adv.detectName(resp.party) && (!S.charName || nameMiss % 10 === 1)) {
          // 平常是淺色字；戰鬥中輪到你時隊伍卡變金色、字變深色
          for (const dark of [false, true]) {
            const txt = await globalThis.HulinOcr.ocrBlock(bmp, lay, lay.regions.party, { base: chrome.runtime.getURL(''), dark });
            const lines = txt.split(/\n+/).map(t => t.trim()).filter(Boolean).map(text => ({ text, h: 20 }));
            if (Adv.detectName(lines)) { resp.party = lines; break; }
          }
        }
        // 血條／理智條：面板沒蓋到隊伍卡（或這次有藏面板）才量
        // 畫面文字沒變（skipped）也要量：血條會自己變，關掉背包後也要馬上更新（以前一直顯示背包蓋住時的 0%）
        if (hide || !panelCovers([lay.regions.party])) {
          try { readVitals(bmp, lay, resp.party); vitalsErr = ''; } catch (e) { vitalsErr = String((e && e.message) || e); }
        }
      } catch (e) {
        const O = globalThis.HulinOcr;
        if (O.isOom(e) && O.noteOom(e, '截圖處理')) { setStatus('記憶體不夠，改用省記憶體模式，下一輪重試', 'err'); showPlay('⚠ 這台電腦記憶體不夠，已改用省記憶體模式（1 個辨識 worker、截圖縮小）。'); return; }
        setStatus('辨識失敗：' + String((e && e.message) || e), 'err');
        return;
      } finally { bmp.close(); }
      // 選了 PaddleOCR 但載入失敗：說一次原因（已自動改用 Tesseract）
      const ei = globalThis.HulinOcr.engineInfo();
      if (ei.want === 'paddle' && ei.error && !engineWarned) { engineWarned = true; showPlay('⚠ PaddleOCR 不能用，改用 Tesseract：' + ei.error); }
      else if (ei.want === 'paddle' && ei.wantGpu && ei.gpuError && !engineWarned) { engineWarned = true; showPlay('⚠ PaddleOCR 用不了顯示卡，改用 CPU（較慢）：' + ei.gpuError); }
      if (resp.skipped) { if (force) setStatus('畫面還在變，等一下再試'); return; }
      if (qteHit && await qteFire(qteHit, '分析')) return;
      lastRaw = resp;
      updateName(Adv.detectName(resp.party));
      checkLevel(resp.party);
      const mainText = resp.main.map(l => l.text).join('\n');
      // 回到大廳建角色＝新的一局，角色可能換了屬性：清掉舊的，進遊戲後重讀
      if (/建立角色|特殊技能（選一個）|(?<!已經)準備好了(?![，,]?\s*等)/.test(mainText) && (S.sheetFor || Object.keys(S.learned).length || Object.keys(S.bought || {}).length)) {
        try { const a = JSON.parse(host.dataset.nameChg || '[]'); a.push(new Date().toTimeString().slice(0, 8) + ' 新的一局：' + (mainText.match(/.{0,12}(建立角色|特殊技能（選一個）|準備好了).{0,12}/) || [''])[0]); host.dataset.nameChg = JSON.stringify(a.slice(-8)); } catch (e) {}
        S.learned = {}; S.sheet = null; S.sheetFor = ''; sheetTried = ''; sheetTries = 0; sheetFailAt = 0; S.inv = null; S.bought = {}; save();
      }
      // 開場劇情的角色介紹就有六項屬性，讀得到就不用開背包
      if (S.charName && !similarName(S.sheetFor, S.charName)) {
        const intro = Adv.parseIntroStats(resp.main, S.charName);
        if (intro) {
          S.sheet = intro; S.sheetFor = S.charName; S.learnedFor = S.charName;
          S.learned = Object.assign({}, S.learned, intro);
          save();
          showPlay('📋 從開場介紹讀到屬性：' + STATS.map(k => `${k}${intro[k] >= 0 ? '+' : ''}${intro[k]}`).join(' '));
          setTimeout(() => { if (/^📋 從開場/.test(playMsg)) showPlay(''); }, 5000);
        }
      }
      lastRes = Adv.analyze(resp.main, resp.header, advCtx());
      if (craftRead) {
        // 合成畫面蓋住了後面的選項：不分析選項，改顯示組合
        const good = craftRead.can.filter(c => c.good).length;
        Object.assign(lastRes, { kind: 'craft', craft: craftRead, options: [], rows: [], best: -1, notes: [], avoidWarn: [], routeHit: [],
          summary: craftRead.can.length ? `可以合成 ${craftRead.can.length} 種${good ? `，${good} 種划算` : ''}` : '現在沒有做得出來的組合' });
      }
      // 目前在哪一層：第一次讀到（或換層了）要重算「往目標的下一步」，所以再分析一次
      const lvNow = lastRes.guide && lastRes.guide.level ? lastRes.guide.level.id : '';
      if (lvNow) loadLevelGuide(lvNow);
      if (lvNow && lvNow !== curLevelId) { curLevelId = lvNow; if (S.routeTarget && !S.routeFrom && !craftRead) lastRes = Adv.analyze(resp.main, resp.header, advCtx()); }
      recentText.push(mainText.slice(-300)); if (recentText.length > 4) recentText.shift();
      try { checkObs(); } catch (e) { console.warn('[後室小幫手] 實戰紀錄', e); obs = null; }
      // 背包開著：顯示「往目標的路」懸浮窗；認出一般的遊戲畫面才收起來（懸浮窗蓋住文字時讀不到背包的字）
      // 背包視窗蓋住時主要文字區常讀不到字；右上角的「關閉 (B)」會被隊伍卡那一區讀到
      const invNow = sheetSeen || bagTitle || /身上的裝備|背包與裝備/.test(mainText) || (resp.party || []).some(l => /關閉\s*[(（]?\s*B/.test(l.text)) || (mainText.match(/頭部|身體|腳部|飾品|手套|斗篷|腰間|特殊能力/g) || []).length >= 2;
      if (invNow !== invOpen && (invNow || lastRes.kind !== 'unknown')) { invOpen = invNow; if (!invNow) floatShut = false; }
      updateFloat();
      // 全自動：背包開著超過 10 秒、不是小幫手自己正在用（例如重新載入時舊版開到一半）→ 按 B 關掉，不然一直卡在背包畫面
      // 除錯：小幫手自己看到的畫面（頁面主控台：document.getElementById('hulin-helper-host').dataset.scr）
      try { host.dataset.scr = JSON.stringify({ t: Date.now(), invNow, kind: lastRes.kind, best: lastRes.best >= 0 && lastRes.options[lastRes.best] ? lastRes.options[lastRes.best].title : '', play: playMsg, nv: Sense() && NOVEL ? Sense().count(NOVEL) : 0, novel: isNovel(lastRes), why: (lastRes.options || []).map(o => `${String(o.title).slice(0, 10)} ${Math.round((o.score || 0) * 10) / 10} [${(o.hits || []).map(h => h.src).join(',')}]`).join(' / '), m: mainText.slice(-220), h: (resp.header || []).map(l => l.text).join('｜').slice(0, 160), p: (resp.party || []).map(l => l.text).join('｜').slice(0, 100) }); } catch (e) {}
      if (S.autoPlay && invNow) {          // 這裡是分析本身（busy 是自己設的）；其他動作進行中不會走到這裡
        if (!invIdleAt) invIdleAt = Date.now();
        else if (Date.now() - invIdleAt > 10000) { invIdleAt = 0; showPlay('🤖 背包開著沒在用：關掉繼續'); gameKey('b', 'KeyB', 66).catch(() => {}); }
      } else invIdleAt = 0;
      if (['choice', 'shop', 'vote'].includes(lastRes.kind)) { skillUse = {}; skillMenuOpens = 0; skillMenuShut = false; }
      if (lastRes.kind === 'shop' || shopRead) {
        if (!inShop) { inShop = true; shopVisit++; shopFails = {}; lastBuy = null; boughtLog = []; }
        if (shopRead) {
          // 上一次點「購買」之後硬幣少了＝真的買到了：記進背包
          if (lastBuy && shopRead.coins != null && lastBuy.coins != null && shopRead.coins < lastBuy.coins) {
            if (S.inv) { S.inv.bag = S.inv.bag || {}; if (lastBuy.id) S.inv.bag[lastBuy.id] = (S.inv.bag[lastBuy.id] || 0) + 1; if (S.inv.used != null) S.inv.used++; }
            if (lastBuy.id) { S.bought = S.bought || {}; S.bought[lastBuy.id] = (S.bought[lastBuy.id] || 0) + 1; }
            if (lastBuy.id && LM && Learn()) { Learn().bought(LM, lastBuy.id, 1); saveLearn(); }
            save();
            boughtLog.push(lastBuy.item);
            logEvent('buy', lastBuy.item);
            const bi = globalThis.HulinShop && globalThis.HulinShop.item(lastBuy.id);
            if (bi && bi.slot >= 3) equipPending = true;   // 買到裝備：離開商店後開背包穿上
            lastBuy = null;
          }
          lastRes.kind = 'shop';
          lastRes.shop = shopAdvice(shopRead);
        }
      } else if (lastRes.kind !== 'unknown') inShop = false;
      if (Object.keys(lastRes.learned).length) {
        const before = JSON.stringify(S.learned);
        S.learned = Object.assign({}, S.learned, lastRes.learned);
        if (S.charName) S.learnedFor = S.charName;
        if (JSON.stringify(S.learned) !== before) save();
      }
      // 畫面內容有變＝有進展（卡住偵測用）
      const msig = mainText.replace(/\s+/g, '').slice(0, 400);
      if (msig !== lastMainSig) { lastMainSig = msig; lastProgressAt = Date.now(); }
      trackRun(mainText);
      const t = new Date();
      setStatus(`${t.toLocaleTimeString('zh-TW', { hour12: false })} 更新　${resp.engine === 'paddle' ? (resp.gpu ? 'PaddleOCR 顯示卡' : 'PaddleOCR CPU') : 'Tesseract'}${globalThis.HulinOcr.lowMem() ? '（省記憶體）' : ''} ${(resp.ms / 1000).toFixed(1)} 秒　讀 ${resp.fresh}/${resp.lines} 行　信心 ${resp.conf}`);
      render();
      fresh = true; lastFreshAt = Date.now();
    } catch (e) {
      const m = String((e && e.message) || e);
      if (/context invalidated/i.test(m)) retire();
      else setStatus('錯誤：' + m, 'err');
    } finally { busy = false; }
    if (fresh) afterAnalysis();
  }

  function startLoop() {
    stopLoop();
    if (S.auto && S.visible) timer = setInterval(() => { if (checkStuck()) return; analyzeNow(S.autoPlay && Date.now() - lastFreshAt > 5000 ? 'soft' : false); }, 1000);
  }
  function stopLoop() { if (timer) clearInterval(timer); timer = null; }

  // ---------- 自動用道具 ----------
  let useAt = 0, needN = 0, vitalsErr = '', useFails = 0, invFail = '';
  // 背包裡有沒有能解決這些需求的消耗品：true／false；還沒讀過背包＝null
  function hasItemFor(needs) {
    const H = globalThis.HulinShop;
    if (!S.inv || !H || !H.ready) return null;
    return Object.keys(S.inv.bag || {}).some(id => S.inv.bag[id] > 0 && H.item(id) && H.item(id).slot === 0 && needs.some(nd => (H.item(id)[nd] || 0) > 0));
  }
  function needList() {
    if (!vitals || Date.now() - vitals.at > 5000) return [];
    const out = [], p = v => Math.round(v * 100) + '%';
    const b = useBoost();   // 習慣學習：常「倒下時回復品還沒用」就提早用
    if (vitals.hp != null && vitals.hp * 100 <= S.useHp + b) out.push(['heal', `HP 約 ${p(vitals.hp)}`]);
    if (vitals.san != null && vitals.san * 100 <= S.useSan + b) out.push(['calm', `理智約 ${p(vitals.san)}`]);
    if (vitals.food != null && vitals.food * 100 <= S.useFood + b) out.push(['food', `飢餓約 ${p(vitals.food)}`]);
    if (vitals.water != null && vitals.water * 100 <= S.useWater + b) out.push(['water', `口渴約 ${p(vitals.water)}`]);
    return out;
  }
  // 全自動、一般選項畫面：數值低就開背包用道具（連兩次量到才算；開過之後 90 秒內不再開；讀不到背包約 1 分鐘後重試，連 3 次失敗改 5 分鐘）
  // 測試頁用：查看內部狀態
  window.__hulinDbg = () => ({ invFail, useFails, vitals, vitalsErr, barGeom: S.barGeom, needN, useAt, kind: lastRes && lastRes.kind, needs: needList(), autoPlay: S.autoPlay, autoUse: S.autoUse, useFood: S.useFood, inv: !!S.inv, busy, gearOpen });
  window.__hulinUseNow = () => useItemsNow(['food', 'water'], '測試');
  function checkNeeds() {
    // 連續低的次數在量血條時就算（readVitals），不受中間過場畫面影響
    if (!S.autoPlay || S.autoUse === false || !lastRes || !['choice', 'continue'].includes(lastRes.kind) || gearOpen) return false;
    const ns = needList();
    if (!ns.length || needN < 2 || Date.now() - useAt < 90000) return false;
    const has = hasItemFor(ns.map(x => x[0]));
    // 記得沒有能用的：但紀錄超過 4 分鐘（中間可能撿到東西）、或很急（20% 以下）時，3 分鐘最多再開一次背包確認
    const urgent = ns.some(([k]) => { const v = vitals && vitals[{ heal: 'hp', calm: 'san', food: 'food', water: 'water' }[k]]; return v != null && v <= 0.2; });
    if (has === false && !((Date.now() - (S.invAt || 0) > 240000 || urgent) && Date.now() - useAt > 180000)) return false;
    if (has === null && useFails >= 3 && Date.now() - useAt < 300000) return false;   // 連續讀不到背包 3 次：改成 5 分鐘試一次
    needN = 0;
    useItemsNow(ns.map(x => x[0]), ns.map(x => x[1]).join('、')).then(() => analyzeNow(true));
    return true;
  }
  async function useItemsNow(needs, why) {
    useAt = Date.now();
    if (busy) { await sleep(300); if (busy) return false; }
    busy = true;
    cancelPending();
    let inv = null;
    try {
      showPlay(`🎒 ${why}：打開背包找道具…`);
      await gameKey('b', 'KeyB', 66);
      await sleep(900);
      await withPanelHidden(async () => {
        for (let attempt = 0; attempt < 2 && !inv; attempt++) {
          if (attempt) await sleep(600);
          inv = await readInvWhileOpen({ use: needs });
        }
      });
      let open = !!inv;
      if (!inv) { const bmp = await captureBitmap(true); if (bmp) { try { open = !!globalThis.HulinOcr.findSheetRegion(bmp, layout()); } finally { bmp.close(); } } }
      if (open) { await gameKey('b', 'KeyB', 66); await sleep(600); }
      vitals = null; needN = 0;
      if (inv) {
        const u = inv.usedItems || [];
        storeInv(inv);
        if (u.length) { showPlay(`🎒 ${why}：用了 ${u.join('、')}`); logEvent('use', `${why} → ${u.join('、')}`); }
        else showPlay(`🎒 ${why}：背包裡沒有能用的道具`);
      } else { useFails++; useAt = Date.now() - 30000; showPlay('🎒 讀不到背包內容，等一下再試'); }   // 約 1 分鐘後重試
      if (inv) useFails = 0;
    } catch (e) {
      showPlay('🎒 用道具失敗：' + String((e && e.message) || e));
    } finally { busy = false; }
    return !!(inv && inv.usedItems && inv.usedItems.length);
  }

  // ---------- 自動合成 ----------
  // 背包內容知道、而且有湊得齊又划算的配方 → 按 C 開工作台，一樣一樣「放上去」→「拼拼看」→ 按 C 關掉
  let craftAt = 0;
  function checkCraft() {
    if (!S.autoPlay || S.autoCraft === false || !lastRes || lastRes.kind !== 'choice' || gearOpen || busy) return false;
    const H = globalThis.HulinShop;
    if (!S.inv || !H || !H.ready || Date.now() - craftAt < 120000) return false;
    const pl = H.craftPlan(S.inv, { done: S.modsDone || {} }).filter(c => c.auto);
    if (!pl.length) return false;
    craftAt = Date.now();
    craftNow(pl.slice(0, 2)).then(() => analyzeNow(true));
    return true;
  }
  // 工作台左邊的物品清單：每一列＝{ y0, y1, id, name }；「放上去」鍵在清單框右邊外面一點
  async function craftRows(lay) {
    const bmp = await captureBitmap(true);
    if (!bmp) return null;
    try {
      if (!craftScreen(await craftHead(bmp, lay))) return { notCraft: true };   // 安全：不是工作台就不要亂點（背包同位置是「丟掉」）
      return (await craftList(bmp, lay, true)).rows;
    } finally { bmp.close(); }
  }
  // 讀工作台左邊的清單（用現成的截圖）。deep＝名稱認不出來時多讀幾次（慢）；回傳 { rows, used（背包用了幾格）}
  async function craftList(bmp, lay, deep) {
    const O = globalThis.HulinOcr, H = globalThis.HulinShop, base = chrome.runtime.getURL('');
    // 整塊清單一次讀：每一列＝名稱一行＋緊貼在下面的說明一行（底色會因滑鼠停留變色，不靠底色分列）
    const C = lay.canvas;
    const all = await O.ocrRegion(bmp, lay, { x0: 0.08, x1: 0.53, y0: 0.15, y1: 0.98 }, { base, maxLines: 40 });
    const bagHead = all.find(l => /背包裡|包裡\s*\d/.test(l.text));
    const um = bagHead && bagHead.text.match(/(\d+)\s*[\/／]\s*\d+/);
    const lines = all.filter(l => !/手上的武器|背包裡|包裡\s*\d/.test(l.text)).sort((a, b) => a.y - b.y);
    const handIds = S.inv && S.inv.equip ? ['右手', '左手'].map(k => S.inv.equip[k]).filter(Boolean) : [];
    const rows = [];
    for (let k = 0; k < lines.length; k++) {
      const l = lines[k], nx = lines[k + 1];
      const pair = nx && nx.y - l.y <= 24;
      const name = l.text.replace(/^[^㐀-鿿\[［]*/, '');
      const desc = pair ? nx.text : '';
      if (pair) k++;
      // 名稱後面黏著類別（「瓶裝水 消耗品」）：先用整行找，找不到再放大重讀
      let f = deep ? null : H.findItem(name.replace(/\s*(消耗品|道具|武器|裝備|材料|彈藥)\s*$/, ''), 0.5, desc) || H.findItem(name, 0.5, desc);
      if (!f) { const nm = await ocrItemName(bmp, lay, { x0: 0.1, x1: 0.4, y0: (l.y - 11 - C.y) / C.h, y1: (l.y + 10 - C.y) / C.h }, desc, [name]); f = nm.id ? nm : H.findItem(name, 0.5, desc); }
      // 手上的武器那一列：「[右手] 平底鍋（耐久 20/20）」
      if (!f && /右手|左手|手\]/.test(name)) f = H.findItem(name.replace(/^.*?[\]］]\s*/, ''), 0.5, desc);
      // 「背包裡」標題上面＝手上的武器（名稱常讀不出來）：用已知的手上武器
      const inHand = !!(bagHead && l.y < bagHead.y);
      if (!f && inHand && handIds.length) f = { id: handIds[0] };
      rows.push({ cy: (l.y + (pair ? 8 : 0) - C.y) / C.h, id: f ? f.id : null, text: name, bx: 0.559, hand: inHand });
    }
    return { rows, used: um ? Number(um[1]) : null };
  }
  // 合成畫面開著：從清單讀出現在有什麼，算出所有做得出來的組合（分析頁用）
  async function readCraft(bmp, lay) {
    const H = globalThis.HulinShop;
    if (!H || !H.ready) return null;
    const { rows, used } = await craftList(bmp, lay, false);
    const bagRows = rows.filter(r => !r.hand);
    // 清單一頁放得下（讀到的列數 ≥ 背包用掉的格數）就只看畫面；放不下（要捲動）才用上次讀到的背包補
    const full = used != null && bagRows.length >= used;
    const known = S.inv && (S.invFor === (S.charName || '') || similarName(S.invFor, S.charName)) ? S.inv : null;
    const inv = { equip: Object.assign({}, known ? known.equip : {}), bag: full || !known ? {} : Object.assign({}, known.bag) };
    const cnt = {};
    for (const r of bagRows) if (r.id) cnt[r.id] = (cnt[r.id] || 0) + 1;
    for (const [id, n] of Object.entries(cnt)) inv.bag[id] = Math.max(inv.bag[id] || 0, n);
    const hand = rows.find(r => r.hand && r.id);
    if (hand && !inv.equip.右手) inv.equip.右手 = hand.id;
    if (!rows.length) return null;
    return Object.assign(H.craftAll(inv), { full, used, read: bagRows.filter(r => r.id).length, unknown: bagRows.filter(r => !r.id).map(r => r.text).filter(t => t && [...t].length <= 10) });
  }
  // 右上「工作台」字樣＝合成畫面開著
  async function craftHead(bmp, lay) {
    const ls = await globalThis.HulinOcr.ocrRegion(bmp, lay, { x0: 0.62, x1: 0.93, y0: 0.14, y1: 0.24 }, { base: chrome.runtime.getURL(''), maxLines: 2 });
    return ls.map(l => l.text).join(' ');
  }
  const craftScreen = t => /工作|作台/.test(t || '');
  // 按 B 開背包 → 捲到最下面 → 按「合成…」→ 確認是工作台
  async function openCraft(lay) {
    const O = globalThis.HulinOcr, base = chrome.runtime.getURL(''), C = lay.canvas;
    await gameKey('b', 'KeyB', 66);
    let ok = false;
    for (let t = 0; t < 8 && !ok; t++) {
      await sleep(500);
      const bmp = await captureBitmap(true);
      if (!bmp) continue;
      try { const col = invColumn(bmp, lay); ok = !!(col && col.rows.length >= 4); } finally { bmp.close(); }
    }
    if (!ok) { craftLog.push('背包沒打開'); return false; }
    // 捲到最下面，找「背包裡 5/15 格　合成…　給硬幣」那一行（「合成…」小字常讀成「合威」）；剛打開時捲不動，多試幾次
    let bmp = null, y = null;
    for (let t = 0; t < 4 && y == null; t++) {
      await gameScroll(C.x + 0.65 * C.w, C.y + 0.6 * C.h, 40);
      await sleep(600);
      bmp = await captureBitmap(true);
      if (!bmp) continue;
      try {
        const ls = await O.ocrRegion(bmp, lay, { x0: 0.38, x1: 0.93, y0: 0.12, y1: 0.95 }, { base, maxLines: 40 });
        const b = ls.find(l => /背包裡|包裡\s*\d|合[成威戚咸]\s*[…~.。]/.test(l.text) && !/工作/.test(l.text));
        if (b) y = b.y;
      } finally { bmp.close(); }
    }
    if (y == null) { craftLog.push('找不到「合成…」鍵'); return false; }
    await gameClick(C.x + 0.8275 * C.w, y);
    await sleep(1200);
    bmp = await captureBitmap(true);
    if (!bmp) return false;
    try { const h = await craftHead(bmp, lay); if (!craftScreen(h)) craftLog.push('按了「合成…」但沒看到工作台：' + h); return craftScreen(h); } finally { bmp.close(); }
  }
  async function craftOne(c, lay) {
    const O = globalThis.HulinOcr, H = globalThis.HulinShop, base = chrome.runtime.getURL(''), C = lay.canvas;
    const nm = i => itemName(i);
    for (const id of c.put) {
      let rows = null, row = null;
      for (let t = 0; t < 4 && !row; t++) {           // 剛放上去畫面會重畫：讀不到就等一下再讀
        if (t) await sleep(600);
        rows = await craftRows(lay);
        if (rows && rows.notCraft) { if (t >= 2) { craftLog.push('不在工作台畫面'); return false; } continue; }
        row = rows && rows.find && rows.find(r => r.id === id);
      }
      if (!row) { craftLog.push(`找不到「${nm(id)}」：` + (rows || []).map(r => r.text).join('/')); return false; }
      await gameClick(C.x + row.bx * C.w, C.y + row.cy * C.h);
      await sleep(700);
    }
    // 「拼拼看」：右邊工作台底下（讀字確認位置）
    let bmp = await captureBitmap(true), y = null;
    if (!bmp) return false;
    try {
      const ls = await O.ocrRegion(bmp, lay, { x0: 0.62, x1: 0.93, y0: 0.35, y1: 0.7 }, { base, maxLines: 8 });
      // 按鈕那一行（上面的提示「準備好了就按『拼拼看』」也有「拼」字，要排除）
      const b = ls.filter(l => /拼/.test(l.text) && !/按|準備|就|放/.test(l.text)).pop();
      if (b) y = b.y;
    } finally { bmp.close(); }
    if (y == null) { craftLog.push('找不到「拼拼看」'); return false; }
    await gameClick(C.x + 0.7275 * C.w, y);
    await sleep(1200);
    bmp = await captureBitmap(true);
    let res = '';
    if (bmp) {
      try {
        // 「剛剛的結果」下面那幾行（工作台放滿時位置會往下移，所以從標題往下找）
        const ls = await O.ocrRegion(bmp, lay, { x0: 0.62, x1: 0.93, y0: 0.45, y1: 0.75 }, { base, maxLines: 10 });
        const hi = ls.findIndex(l => /剛.?的結果|的結果/.test(l.text));
        res = (hi >= 0 ? ls.slice(hi + 1, hi + 4) : ls.slice(0, 3)).map(l => l.text).join(' ');   // 「…用火慢慢把杏仁水溫熱。」「得到「熱杏仁水」」
      } finally { bmp.close(); }
    }
    craftLog.push(`${c.why} → ${res}`);
    const outName = nm(c.out);
    if (res && /得到|做出|成功|完成|強化|變得|更鋒利|更準|附上|加上/.test(res) && !/還沒有|拼不起來|不行|失敗|已經/.test(res)) return true;
    // 強化：遊戲說這把已經上過了 → 記下來，下次不要再試
    if (c.kind === 'mod' && res && /已經/.test(res)) { S.modsDone = S.modsDone || {}; (S.modsDone[c.out] = S.modsDone[c.out] || []).push(c.mod); save(); }
    // 沒成功：把東西拿回來
    if (y != null) { await gameClick(C.x + 0.8625 * C.w, y); await sleep(500); }
    return false;
  }
  let craftLog = [];
  async function craftNow(plans) {
    if (busy) { await sleep(300); if (busy) return false; }
    busy = true;
    cancelPending();
    craftLog = [];
    const made = [];
    try {
      showPlay('🛠 合成：' + plans.map(c => c.why).join('；'));
      const lay = layout();
      await withPanelHidden(async () => {
        if (!(await openCraft(lay))) { craftLog.push('打不開工作台'); return; }
        for (const c of plans) { if (await craftOne(c, lay)) made.push(c); else break; }
        // 「關閉（C）」→ 回到遊戲；如果停在背包就再按 B 關掉
        await gameKey('c', 'KeyC', 67);
        await sleep(800);
        const bmp = await captureBitmap(true);
        let open = false;
        if (bmp) { try { open = !!globalThis.HulinOcr.findSheetRegion(bmp, lay) || craftScreen(await craftHead(bmp, lay)); } finally { bmp.close(); } }
        if (open) { await gameKey('b', 'KeyB', 66); await sleep(600); }
      });
    } catch (e) {
      showPlay('🛠 合成失敗：' + String((e && e.message) || e));
    } finally { busy = false; }
    if (made.length) {
      const inv = S.inv;
      if (inv) {
        inv.bag = inv.bag || {};
        for (const c of made) {
          if (c.kind === 'mod') {   // 強化：武器還在手上，只用掉強化材料；記下這把武器上過什麼
            const m = c.put[1];
            if (inv.bag[m]) inv.bag[m]--;
            S.modsDone = S.modsDone || {};
            (S.modsDone[c.out] = S.modsDone[c.out] || []).push(c.mod);
            continue;
          }
          for (const i of c.put) if (!c.tools.includes(i)) { if (inv.bag[i]) inv.bag[i]--; else for (const k of ['右手', '左手']) if (inv.equip && inv.equip[k] === i) { inv.equip[k] = null; break; } }
          inv.bag[c.out] = (inv.bag[c.out] || 0) + c.n;
          const o = globalThis.HulinShop.item(c.out);
          if (o && o.slot >= 3) equipPending = true;     // 做出裝備：之後開背包穿上
        }
        save();
      }
      const txt = made.map(c => c.kind === 'mod' ? c.why.split('←')[0].trim() : itemName(c.out) + (c.n > 1 ? '×' + c.n : '')).join('、');
      showPlay('🛠 合成了：' + txt);
      logEvent('craft', made.map(c => c.why).join('；'));
    } else showPlay('🛠 這次沒合成成功' + (craftLog.length ? '（' + craftLog[craftLog.length - 1].slice(0, 60) + '）' : ''));
    return made.length > 0;
  }

  // ---------- 危險暫停 ----------
  // 隊伍卡的紅條＝HP、藍條＝理智：量長度（條上的「9/19」字太小，OCR 讀不出來）
  function readVitals(bmp, lay, party) {
    const C = lay.canvas, k = bmp.width / innerWidth, r = lay.regions.party;
    const x0 = Math.round((C.x + r.x0 * C.w) * k), y0 = Math.round((C.y + r.y0 * C.h) * k);
    const w = Math.max(8, Math.min(bmp.width - x0, Math.round((r.x1 - r.x0) * C.w * k))), h = Math.max(8, Math.min(bmp.height - y0, Math.round((r.y1 - r.y0) * C.h * k)));
    const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, x0, y0, w, h, 0, 0, w, h);
    const id = g.getImageData(0, 0, w, h);
    const cards = globalThis.HulinPre.partyBars({ data: id.data, width: w, height: h }, S.barGeom);
    // 除錯：量到什麼寫在面板的 host 上（頁面的主控台可以讀 document.getElementById('hulin-helper-host').dataset.vit）
    try {
      const px = (xx, yy) => { const i = (Math.min(h - 1, yy) * w + Math.min(w - 1, xx)) * 4; return [id.data[i], id.data[i + 1], id.data[i + 2]].join(','); };
      host.dataset.vit = JSON.stringify({ t: Date.now(), k, x0, y0, w, h, bmpW: bmp.width, innerW: innerWidth, geom: S.barGeom, cards,
        samples: [0.2, 0.3, 0.45, 0.6, 0.75].map(fx => px(Math.round(w * fx), Math.round(h * 0.57))) });
    } catch (e) {}
    if (!cards.length) return;
    // 多人時有好幾張卡：挑「（你）」那一行下面最近的一張
    let card = cards[0];
    const you = (party || []).find(l => /[（(][^）)]{0,2}你/.test(l.text) && l.y != null);
    if (you && cards.length > 1) {
      const yy = you.y * k - y0;
      card = cards.filter(cd => cd.y >= yy - 4).sort((a, b) => a.y - b.y)[0] || card;
    }
    if (card.hpL != null && (!S.barGeom || Math.abs(S.barGeom.hpL - card.hpL) > 0.005 || Math.abs(S.barGeom.sanL - card.sanL) > 0.005)) {
      S.barGeom = { hpL: card.hpL, sanL: card.sanL }; save();
    }
    if (card.hp == null && card.san == null) return;
    vitals = { hp: card.hp, san: card.san, food: card.food, water: card.water, at: Date.now() };
    vitLog.push(vitals); if (vitLog.length > 8) vitLog.shift();
    needN = needList().length ? needN + 1 : 0;
  }

  function inGameNow() {
    const playKinds = ['choice', 'vote', 'combat', 'continue'];
    return !gearOpen && lastRes && playKinds.includes(lastRes.kind);
  }

  function pauseAuto(reason) {
    logEvent('pause', reason);
    if (curRun) curRun.pauses = (curRun.pauses || 0) + 1;
    setMode('hint');
    showPlay(`⏸ 已暫停：${reason}。處理完再按「全自動」`);
    notify('⏸ 後室小幫手：全自動暫停', reason);
  }

  // HP／理智太低：連續兩次量到才算（免得一次量錯就停）
  function checkDanger() {
    if (!S.autoPlay || S.dangerPause === false || !vitals || Date.now() - vitals.at > 5000 || !inGameNow()) return false;
    // 戰鬥交給玩家自己打時不暫停（暫停會切回提示，打完就不會自動接著玩）；打完還是太低，回到一般畫面再照常處理
    if (combatHold()) { dangerN = 0; return false; }
    const hp = vitals.hp, san = vitals.san;
    const lowHp = hp != null && hp * 100 <= S.dangerHp, lowSan = san != null && san * 100 <= S.dangerSan;
    if (!lowHp && !lowSan) {
      dangerN = 0;
      if (dangerAck && (hp == null || hp * 100 > S.dangerHp + 10) && (san == null || san * 100 > S.dangerSan + 10)) dangerAck = null;
      return false;
    }
    if (++dangerN < 2) return false;
    // 自己按回全自動之後：要比當時再低 15% 才再停
    if (dangerAck && !((lowHp && dangerAck.hp != null && hp < dangerAck.hp - 0.15) || (lowSan && dangerAck.san != null && san < dangerAck.san - 0.15))) return false;
    dangerN = 0;
    // 先試著吃藥／喝杏仁水（一般選項畫面才行；戰鬥中直接暫停）
    if (S.autoUse !== false && lastRes && (lastRes.kind === 'choice' || lastRes.kind === 'continue') && Date.now() - useAt > 60000) {
      const nd = [lowHp ? 'heal' : null, lowSan ? 'calm' : null].filter(Boolean);
      if (hasItemFor(nd) !== false) { useItemsNow(nd, lowHp ? `HP 約 ${Math.round(hp * 100)}%` : `理智約 ${Math.round(san * 100)}%`).then(() => analyzeNow(true)); return true; }
    }
    pauseAuto(lowHp ? `HP 只剩約 ${Math.round(hp * 100)}%` : `理智只剩約 ${Math.round(san * 100)}%`);
    return true;
  }

  // 畫面很久沒變（點不到、卡在某個視窗）：暫停叫人
  function checkStuck() {
    // 戰鬥交給玩家自己打：想多久都行，不算卡住
    if (!S.autoPlay || S.dangerPause === false || document.visibilityState !== 'visible' || combatHold()) { lastProgressAt = Date.now(); return false; }
    const sec = Math.max(30, Number(S.stuckSec) || 180);
    if (Date.now() - lastProgressAt < sec * 1000) return false;
    lastProgressAt = Date.now();
    pauseAuto(`畫面 ${sec} 秒沒有變化，可能卡住了`);
    return true;
  }

  function notify(title, message) {
    if (S.notify === false) return;
    try { chrome.runtime.sendMessage({ type: 'notify', title, message }).catch(() => {}); } catch (e) {}
  }

  // ---------- 掛機紀錄 ----------
  function saveRuns() {
    clearTimeout(runSaveT);
    runSaveT = setTimeout(() => { if (runs.length > 30) runs = runs.slice(-30); chrome.storage.local.set({ hulinRuns: runs }).catch(() => {}); }, 1500);
  }
  function logEvent(k, txt) {
    if (!curRun) return;
    curRun.ev.push({ t: Date.now(), k, s: String(txt || '').slice(0, 60) });
    if (curRun.ev.length > 300) curRun.ev.splice(0, curRun.ev.length - 300);
    if (k === 'buy') curRun.buys.push(String(txt));
    saveRuns();
  }
  function endRun(reason, resultText) {
    if (!curRun) return;
    { const L = questList(); for (const t of Object.keys(L)) if (L[t].acc) delete L[t]; else L[t].done = []; planCache.k = ''; nextCache.k = ''; save(); }
    curRun.end = Date.now();
    curRun.reason = reason;
    if (resultText) {
      curRun.result = resultText.slice(0, 160);
      const m = resultText.match(/走過\s*(\d+)\s*個/);
      if (m) curRun.layers = Number(m[1]);
    }
    // 習慣學習：這一局怎麼結束的（猜的，可以在「📈 習慣」頁改）、結束時背包還剩什麼
    try {
      const L = Learn(), H = globalThis.HulinShop;
      if (L && LM && curRun.floors.length && curRun.end - curRun.start > 60000) {
        const g = L.guessEnd(vitLog.filter(v => curRun.end - v.at < 300000), recentText.join('\n') + '\n' + (resultText || ''));
        const left = {};
        if (invSnap && H && H.ready) for (const [id, n] of Object.entries(invSnap.bag || {})) { const x = H.item(id); if (n > 0 && x && (x.slot === 0 || id === 'duct_tape')) left[id] = n; }
        L.runEnd(LM, { dead: g.dead, cause: g.cause, left, guess: true, t: curRun.end, has: L.haves(invSnap, H && H.ready ? H.item : null), coins: invSnap ? invSnap.coins : null }, curRun.steps || []);
        curRun.cause = g.dead ? g.cause : '';
        saveLearn();
      }
    } catch (e) { console.warn('[後室小幫手] 習慣學習', e); }
    vitLog = []; recentText = []; invSnap = null;
    delete curRun.steps;      // 選擇紀錄已經交給習慣學習（只留上一局的），掛機紀錄不用再存一份
    saveRuns();
    const r = curRun; curRun = null;
    if (S.autoPlay) notify('🏁 後室小幫手：這一局結束了', runLine(r));
  }
  // 每次分析後：進到樓層就開新的一局、換樓層就記一筆；回到建角色畫面就結束這一局
  function trackRun(mainText) {
    const head = lastRaw && Array.isArray(lastRaw.header) ? lastRaw.header.map(l => l.text).join(' ') : '';
    if (/建立角色|特殊技能（選一個）|準備好了/.test(mainText)) { if (curRun) endRun('回到大廳'); return; }
    if (!inGameNow()) return;
    if (!curRun) {
      curRun = { start: Date.now(), end: 0, char: S.charName || '', build: S.build || 'solo', floors: [], ev: [], buys: [], pauses: 0 };
      runs.push(curRun);
    }
    if (!curRun.char && S.charName) curRun.char = S.charName;
    const m = head.match(/Level\s*([\d.]+)\s*[「『]?\s*([^」』\s|｜]{1,12})/i);
    const fl = m ? `Level ${m[1]}「${m[2].replace(/[」』]$/, '')}」` : (lastRes.level && lastRes.level.name) || '';
    if (fl && curRun.floors[curRun.floors.length - 1] !== fl) { curRun.floors.push(fl); logEvent('floor', fl); }
  }
  const fmtT = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  function runLine(r) {
    const mins = Math.max(1, Math.round(((r.end || Date.now()) - r.start) / 60000));
    const BN = { solo: '單人求生', support: '多人輔助', combat: '戰鬥' };
    const last = r.floors[r.floors.length - 1] || '（沒讀到樓層）';
    return `${fmtT(r.start)}｜${r.char || '?'}（${BN[r.build] || r.build}）｜${mins} 分鐘｜到 ${last}，經過 ${new Set(r.floors).size} 個樓層` +
      `${r.layers != null ? `（結算：${r.layers} 層）` : ''}｜買 ${r.buys.length} 樣｜暫停 ${r.pauses || 0} 次｜${r.end ? (r.reason || '結束') : '進行中'}`;
  }
  function runsHtml() {
    if (!runs.length) return '<div class="hint">還沒有紀錄。開全自動玩一局就會開始記。</div>';
    const done = runs.filter(r => r.end), n = done.length;
    const avgMin = n ? Math.round(done.reduce((a, r) => a + (r.end - r.start), 0) / n / 60000) : 0;
    const avgFl = n ? (done.reduce((a, r) => a + new Set(r.floors).size, 0) / n).toFixed(1) : 0;
    let h = `<div class="n">共 ${runs.length} 局${n ? `，完成的平均 ${avgMin} 分鐘、經過 ${avgFl} 個樓層` : ''}</div>`;
    for (const r of runs.slice(-10).reverse()) {
      const picks = r.ev.filter(e => e.k === 'pause').map(e => '⏸ ' + e.s);
      h += `<details class="n"><summary>${esc(runLine(r))}</summary><div class="hint">` +
        (r.floors.length ? '路線：' + esc(r.floors.join(' → ')) + '<br>' : '') +
        (r.buys.length ? '買了：' + esc(r.buys.join('、')) + '<br>' : '') +
        (picks.length ? esc(picks.join('、')) + '<br>' : '') +
        (r.result ? '結算：' + esc(r.result) : '') + '</div></details>';
    }
    h += '<div style="margin-top:4px;display:flex;gap:6px"><button id="copyRuns">複製全部（文字）</button><button id="clrRuns">清除紀錄</button></div>';
    return h;
  }
  function runsText() {
    const KN = { floor: '樓層', pick: '選', buy: '買', pause: '暫停', use: '用道具', craft: '合成', seen: '實戰', break: '武器壞了', stat: '加點', qte: 'QTE', novel: '新房間', quest: '委託' };
    return runs.map(r => runLine(r) + '\n' + r.ev.map(e => `  ${fmtT(e.t)} ${KN[e.k] || e.k}：${e.s}`).join('\n') + (r.result ? '\n  結算：' + r.result : '')).join('\n\n');
  }

  // ---------- 事件 ----------
  $('go').onclick = () => analyzeNow(true);
  function setMode(m) {
    if (m === 'auto' && S.mode !== 'auto') {
      // 自己按回全自動：目前的血量／理智就當作「知道了」，之後再明顯變低（-15%）才會再停
      dangerAck = vitals ? { hp: vitals.hp, san: vitals.san } : null;
      dangerN = 0; lastProgressAt = Date.now();
    }
    S.mode = m; applyModeFlags();
    lastClickSig = null;
    save(); applyLayout(); startLoop();
    if (S.autoPlay) maybePlay(); else { cancelPending(); showPlay(''); }
    renderOverlay();
    if (m !== 'off') analyzeNow(true);
  }
  $('offOn').onchange = () => setMode($('offOn').checked ? 'off' : 'hint');
  $('ref').onclick = () => { try { chrome.runtime.sendMessage({ type: 'openRef' }); } catch (e) {} };
  $('mHint').onclick = () => setMode('hint');
  $('mAuto').onclick = () => setMode('auto');
  $('readSheet').onclick = () => readSheetNow(true);
  $('reloadExt').onclick = () => { showPlay('🔄 重新載入小幫手…（遊戲不用重新整理）'); chrome.runtime.sendMessage({ type: 'reloadExt' }).catch(() => {}); };
  $('spendStat').onclick = () => spendStatPoint(true);
  $('playstyle').onchange = () => { $('playstyleTxt').textContent = STYLE_TXT[$('playstyle').value]; };
  $('syncBtn').onclick = () => { setSync(false); readSheetNow(true); };
  $('readInv').onclick = async () => { const inv = await readInvNow('讀取背包'); $('invTxt').textContent = inv ? invText(S.inv) : '讀不到'; analyzeNow(true); };
  $('min').onclick = () => { S.collapsed = !S.collapsed; save(); applyLayout(); };
  $('cfg').onclick = () => showTab(setOpen ? S.tab : 'set');
  $('tabs').onclick = e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); };
  $('rfx').onclick = () => { floatShut = true; updateFloat(); };
  // 拖曳懸浮窗（位置會記住）
  (() => {
    let sx, sy, ox, oy, drag = false;
    const el = $('rf'), bar = $('rfh');
    bar.addEventListener('pointerdown', e => { if (e.target.tagName === 'BUTTON') return; drag = true; sx = e.clientX; sy = e.clientY; const r = el.getBoundingClientRect(); ox = r.left; oy = r.top; bar.setPointerCapture(e.pointerId); });
    bar.addEventListener('pointermove', e => { if (!drag) return; S.floatPos = { x: Math.max(0, Math.min(innerWidth - 310, ox + e.clientX - sx)), y: Math.max(0, Math.min(innerHeight - 60, oy + e.clientY - sy)) }; el.style.left = S.floatPos.x + 'px'; el.style.top = S.floatPos.y + 'px'; });
    bar.addEventListener('pointerup', () => { if (drag) { drag = false; save(); } });
  })();
  $('top').oninput = () => { $('topVal').textContent = Math.round($('top').value * 100) + '%'; };
  $('saveCfg').onclick = () => {
    const nm = $('charName').value.trim();
    if (nm !== S.charName) { S.charName = nm; S.learnedFor = nm; }
    shadow.querySelectorAll('#stats input').forEach(i => { S.stats[i.dataset.st] = i.value.trim() === '' ? '' : Number(i.value); });
    S.customRules = $('rules').value;
    S.mainTop = Number($('top').value);
    S.showRaw = $('raw').checked;
    if (S.lowMem !== $('lowMemOn').checked) { S.lowMem = $('lowMemOn').checked; globalThis.HulinOcr.setLowMem(S.lowMem); }
    S.autoSheet = $('autoSheet').checked;
    S.autoBuy = $('autoBuy').checked;
    S.overlay = $('overlayOn').checked;
    S.compact = $('compactOn').checked;
    S.autoLoop = $('autoLoop').checked;
    S.build = $('build').value || 'solo';
    S.playstyle = ['flee', 'fight'].includes($('playstyle').value) ? $('playstyle').value : 'balance';
    const eng = ['paddle', 'paddle-cpu'].includes($('ocrEngine').value) ? $('ocrEngine').value : 'tesseract';
    // 只有真的換引擎才切（PaddleOCR 失敗退回後，改別的設定不會一直重載；想重試就切回舊版再切新版）
    if (eng !== S.ocrEngine) { S.ocrEngine = eng; engineWarned = false; globalThis.HulinOcr.setEngine(S.ocrEngine); }
    S.playDelay = Math.max(0, Math.min(10, Number($('playDelay').value) || 0));
    S.dangerPause = $('dangerPause').checked;
    S.dangerHp = Math.max(0, Math.min(90, Number($('dangerHp').value) || 0));
    S.dangerSan = Math.max(0, Math.min(90, Number($('dangerSan').value) || 0));
    S.stuckSec = Math.max(30, Math.min(1800, Number($('stuckSec').value) || 180));
    S.notify = $('notifyOn').checked;
    S.autoUse = $('autoUse').checked;
    S.autoCraft = $('autoCraft').checked;
    S.autoQte = $('autoQte').checked;
    S.combatManual = $('combatManual').checked;
    S.questAuto = $('questAuto').checked;
    for (const k of ['useHp', 'useSan', 'useFood', 'useWater']) S[k] = Math.max(0, Math.min(95, Number($(k).value) || 0));
    save(); setOpen = false; applyLayout();
    if (lastRaw) { lastRes = Adv.analyze(lastRaw.main, lastRaw.header, advCtx()); render(); }
    analyzeNow(true);
  };
  $('clrLearn').onclick = () => { S.learned = {}; save(); renderSettings(); };
  $('showRuns').onclick = () => {
    const box = $('runsBox'), show = box.classList.contains('hidden');
    box.classList.toggle('hidden', !show);
    if (!show) return;
    box.innerHTML = runsHtml();
    const cp = $('copyRuns'), cl = $('clrRuns');
    if (cp) cp.onclick = async () => { try { await navigator.clipboard.writeText(runsText()); cp.textContent = '已複製'; } catch (e) { cp.textContent = '複製失敗'; } };
    if (cl) cl.onclick = () => { if (!confirm('確定清除所有掛機紀錄？（不能復原）')) return; runs = curRun ? [curRun] : []; saveRuns(); box.innerHTML = runsHtml(); $('runsTxt').textContent = `已記錄 ${runs.length} 局`; };
  };

  // 拖曳面板
  (() => {
    let sx, sy, sr, st, drag = false;
    $('bar').addEventListener('pointerdown', e => {
      if (e.target.tagName === 'BUTTON') return;
      drag = true; sx = e.clientX; sy = e.clientY; sr = S.pos.right; st = S.pos.top;
      $('bar').setPointerCapture(e.pointerId);
    });
    $('bar').addEventListener('pointermove', e => {
      if (!drag) return;
      S.pos.right = Math.max(0, Math.min(innerWidth - 120, sr - (e.clientX - sx)));
      S.pos.top = Math.max(0, Math.min(innerHeight - 40, st + (e.clientY - sy)));
      applyLayout();
    });
    $('bar').addEventListener('pointerup', () => { if (drag) { drag = false; save(); } });
  })();

  chrome.runtime.onMessage.addListener(msg => {
    if (msg.type === 'toggle') {
      // 還沒授權時，按圖示＝授權並分析，不要把面板收起來
      if (!(S.visible && needGrant)) { S.visible = !S.visible; save(); applyLayout(); startLoop(); }
      if (S.visible) analyzeNow(true);
    }
    if (msg.type === 'analyze-now') { if (!S.visible) { S.visible = true; save(); applyLayout(); startLoop(); } analyzeNow(true); }
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') startLoop(); else stopLoop(); });

  const gzJson = async file => {
    const resp = await fetch(chrome.runtime.getURL(file));
    if (!resp.ok) throw new Error(`讀不到 ${file}（${resp.status}）`);
    return new Response(resp.body.pipeThrough(new DecompressionStream('gzip'))).json();
  };
  // 省記憶體模式：進到某一層才載那一層的事件，載完重新分析一次
  const levelLoading = new Set();
  async function loadLevelGuide(id) {
    const G = globalThis.HulinGuide;
    if (!G || !G.lite || !id || G.hasLevel(id) || levelLoading.has(id)) return;
    levelLoading.add(id);
    try {
      const pairs = await gzJson('data/guide/lv/' + id.replace(/[^\w.-]/g, '_') + '.json.gz').catch(() => []);
      G.addLevel(id, pairs);
      if (lastRaw && !busy) { lastRes = Adv.analyze(lastRaw.main, lastRaw.header, advCtx()); render(); }
    } finally { levelLoading.delete(id); }
  }
  // 本機攻略資料庫（data/guide.json.gz：11 MB 的 JSON 用 gzip 壓成 2.7 MB，載入時解壓，解析不到 1 秒）
  let guideErr = '';
  async function loadGuide() {
    const G = globalThis.HulinGuide;
    if (!G || G.ready) return;
    try {
      if (globalThis.HulinOcr.lowMem()) {
        // 省記憶體模式：只載各層通用的部分和先算好的路線圖（約一半記憶體），進到某一層再載那一層（loadLevelGuide）
        G.loadLite(await gzJson('data/guide/common.json.gz'));
        try { if (globalThis.HulinRoute) { globalThis.HulinRoute.loadDump(await gzJson('data/guide/routes.json.gz'), G); linkWikiRoutes(); } } catch (e) { console.warn('[後室小幫手] 路線圖', e); }
        if (curLevelId) await loadLevelGuide(curLevelId);
      } else {
      const db = await gzJson('data/guide.json.gz');
      G.load(db);
      try { if (globalThis.HulinRoute) { globalThis.HulinRoute.load(db, G); linkWikiRoutes(); } } catch (e) { console.warn('[後室小幫手] 路線圖', e); }
      }
      if (lastRaw) lastRes = Adv.analyze(lastRaw.main, lastRaw.header, advCtx());
    } catch (e) { guideErr = String((e && e.message) || e); }
    render();
  }

  // 除錯用（content script 在獨立環境，網頁本身看不到）
  globalThis.__hulinDebug = { qteLog: () => qteLog, statLog: () => statLog, startObs, checkObs, seen: () => SEEN, novel: () => NOVEL, obs: () => obs, readInvNow, readShop, gearRows, gearHeader, autoStartGear, layout, invDebug: () => lastInvDebug, craftNow, openCraft, craftRows, craftLog: () => craftLog, craftPlan: () => globalThis.HulinShop.craftPlan(S.inv), invFail: () => invFail, state: () => S, last: () => lastRes };

  // 玩家 wiki 的樓層資料（data/wiki.json）：樓層筆記、出口表；出口也加進路線速查的樓層圖
  // wiki 的怪物（抗性弱點、出沒樓層、掉落物）併進戰鬥建議用的怪物清單
  let enemiesMerged = false;
  function mergeWikiEnemies() {
    const W = globalThis.HulinWiki, Rf = globalThis.HulinRef;
    if (enemiesMerged || !W || !W.ready || !Rf || !Array.isArray(Rf.enemies)) return;
    enemiesMerged = true;
    try { W.mergeEnemies(Rf.enemies); if (Array.isArray(Rf.affixes)) W.mergeAffixes(Rf.affixes); } catch (e) { console.warn('[後室小幫手] wiki 怪物', e); }
  }
  function linkWikiRoutes() {
    const R = globalThis.HulinRoute, W = globalThis.HulinWiki;
    if (!R || !R.ready || !W || !W.ready) return;
    try { const names = {}; for (const e of W.edges()) { const lv = W.level(e.to); if (lv) names[e.to] = lv.name; const lf = W.level(e.from); if (lf) names[e.from] = lf.name; } R.addWiki(W.edges(), names); nextCache.k = ''; } catch (e) { console.warn('[後室小幫手] wiki 路線', e); }
  }
  async function loadWiki() {
    const W = globalThis.HulinWiki;
    if (!W || W.ready) return;
    try { W.load(await (await fetch(chrome.runtime.getURL('data/wiki.json'))).json()); linkWikiRoutes(); mergeWikiEnemies(); if (lastRaw) lastRes = Adv.analyze(lastRaw.main, lastRaw.header, advCtx()); render(); renderTab(); }
    catch (e) { console.warn('[後室小幫手] wiki.json', e); }
  }

  // 物品／合成資料庫（data/items.json，商店優先度用）
  async function loadItems() {
    const H = globalThis.HulinShop;
    if (!H || H.ready) return;
    try { H.load(await (await fetch(chrome.runtime.getURL('data/items.json'))).json()); } catch (e) { console.warn('[後室小幫手] items.json', e); }
  }

  // 查詢頁資料（data/ref.json）：戰鬥時用怪物前綴詞條、弱點／抗性
  async function loadRef() {
    if (globalThis.HulinRef) return;
    try { const r = await (await fetch(chrome.runtime.getURL('data/ref.json'))).json(); globalThis.HulinRef = { affixes: r.affixes, enemies: r.enemies, quests: r.quests || [] }; mergeWikiEnemies(); renderTab(); } catch (e) { console.warn('[後室小幫手] ref.json', e); }
  }

  (async () => {
    await load();
    document.documentElement.appendChild(host);
    applyLayout(); setStatus(statusMsg); render(); renderTab();
    startLoop();
    loadGuide();
    loadWiki();
    loadItems();
    loadRef();
  })();
})();
