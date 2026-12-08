// 📚 查詢頁：委託攻略／結局速查／怪物前綴詞條／弱點抗性／合成配方
// 資料：data/ref.json（tools/build_ref.py 從社群攻略轉成繁體）、data/items.json（物品與配方）
(async () => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const url = p => (globalThis.chrome && chrome.runtime && chrome.runtime.getURL ? chrome.runtime.getURL(p) : p);   // 擴充功能外（測試時）用相對路徑
  const get = p => fetch(url(p)).then(r => r.json());
  const [ref, items] = await Promise.all([get('data/ref.json'), get('data/items.json')]);
  let inv = null;
  try { const st = await chrome.storage.local.get('hulinSettings'); inv = st.hulinSettings && st.hulinSettings.inv; } catch (e) {}
  const I = items.items, nm = id => (I[id] ? I[id].n : id);
  const have = {};
  if (inv) {
    for (const [id, n] of Object.entries(inv.bag || {})) have[id] = (have[id] || 0) + n;
    for (const id of Object.values(inv.equip || {})) if (id) have[id] = (have[id] || 0) + 1;
  }
  $('src').textContent = '資料來源：社群攻略 ' + ref.source + '（僅供個人查詢）';

  // 搜尋：簡單不分大小寫、空白分詞全部要中
  const hit = (q, ...fields) => { if (!q) return true; const t = fields.join(' ').toLowerCase(); return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => t.includes(w)); };

  const VIEWS = {
    quests: {
      opt: null,
      render(q) {
        const list = ref.quests.filter(x => hit(q, x.t, x.from, x.goal.join(' '), x.lv.join(' '), x.flow.map(s => s.t + s.c.join(' ')).join(' ')));
        return [list.length, list.map(x => `<div class="card"><h3>${esc(x.t)}</h3>
          <div class="meta">委託人：${esc(x.from || '—')}${x.stars ? `｜${'★'.repeat(Number(x.stars) || 1)}` : ''}${x.lv.length ? '｜' + esc(x.lv.join('、').replace(/Level(\d+)_(\d+)/g, 'Level $1.$2').replace(/Level(\d)/g, 'Level $1')) : ''}</div>
          ${x.goal.length ? `<div>🎯 ${esc(x.goal.join('；'))}</div>` : ''}
          ${x.flow.map(s => `<div class="step"><b>${esc(s.l)}</b>　${esc(s.t)}
            ${s.c.length ? `<ul>${s.c.map(c => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
            ${s.r ? `<div class="rec">👉 ${esc(s.r)}</div>` : ''}</div>`).join('')}
        </div>`).join('')];
      },
    },
    endings: {
      opt: '只看有記憶碎片的',
      render(q, opt) {
        let list = ref.endings.filter(x => hit(q, x.lv, x.ev, x.opt, x.path, x.end.map(e => e.n).join(' ')));
        if (opt) list = list.filter(x => x.end.some(e => e.shards > 0));
        list = list.slice().sort((a, b) => Math.max(0, ...b.end.map(e => e.shards || 0)) - Math.max(0, ...a.end.map(e => e.shards || 0)));
        return [list.length, `<table><tr><th>結局（碎片）</th><th>樓層・事件</th><th>怎麼觸發</th></tr>${list.map(x => `<tr>
          <td>${x.end.map(e => `<div><b>${esc(e.n)}</b> ${e.shards ? `<span class="good">💎 ${e.shards}</span>` : '<span class="meta">0</span>'}${e.karma != null ? ` <span class="meta">（善惡 ≥ ${e.karma}）</span>` : ''}</div>`).join('')}</td>
          <td>${esc(x.lv)}<br><span class="meta">${esc(x.ev)}｜${esc(x.how)}</span></td>
          <td>${x.path ? `走「${esc(x.path)}」→ ` : ''}選「${esc(x.opt)}」<br><span class="meta">${esc([x.req && '前提 ' + x.req, x.chk, x.res].filter(Boolean).join('；'))}</span></td>
        </tr>`).join('')}</table>`];
      },
    },
    affixes: {
      opt: null,
      render(q) {
        const list = ref.affixes.filter(x => hit(q, x.t, x.eff, x.tip));
        return [list.length, `<table><tr><th>前綴</th><th>遊戲裡的描述</th><th>代表什麼</th></tr>${list.map(x => `<tr><td><b>${esc(x.t)}</b></td><td>${esc(x.eff)}</td><td>${esc(x.tip)}</td></tr>`).join('')}</table>`];
      },
    },
    enemies: {
      opt: null,
      render(q) {
        const list = ref.enemies.filter(x => hit(q, x.t, x.wr));
        const col = s => esc(s).replace(/弱點：([^；]+)/, '<span class="good">弱點：$1</span>').replace(/抗性：([^；]+)/, '<span class="bad">抗性：$1</span>');
        return [list.length, `<table><tr><th>怪物</th><th>弱點／抗性</th></tr>${list.map(x => `<tr><td><b>${esc(x.t)}</b></td><td>${col(x.wr) || '<span class="meta">未知</span>'}</td></tr>`).join('')}</table>`];
      },
    },
    recipes: {
      opt: inv ? '只看現在能做的' : null,
      render(q, opt) {
        const can = r => r.in.concat(r.tools).every(alts => alts.some(([i, n]) => (have[i] || 0) >= (n || 1)));
        let list = items.recipes.filter(r => hit(q, nm(r.out), r.in.concat(r.tools).map(a => a.map(([i]) => nm(i)).join(' ')).join(' ')));
        if (opt) list = list.filter(can);
        const slot = (alts, tool) => alts.map(([i, n]) => `<span class="tag ${inv ? ((have[i] || 0) >= (n || 1) ? 'can' : 'miss') : ''}">${tool ? '🔧' : ''}${esc(nm(i))}${n > 1 ? '×' + n : ''}</span>`).join(' 或 ');
        const mods = (items.mods || []).filter(m => hit(q, m.name, nm(m.item)));
        return [list.length, `<table><tr><th>做出</th><th>材料（會用掉）</th><th>工具（不會用掉，也要放上工作台）</th></tr>${list.map(r => `<tr>
            <td><b>${esc(nm(r.out))}</b>${r.n > 1 ? ' ×' + r.n : ''}${inv && can(r) ? ' <span class="good">✓ 能做</span>' : ''}</td>
            <td>${r.in.map(a => slot(a)).join(' ＋ ')}</td><td>${r.tools.map(a => slot(a, true)).join(' ＋ ') || '—'}</td></tr>`).join('')}</table>
          ${mods.length ? `<h3 style="color:var(--gold);margin:18px 0 6px">武器強化（武器＋材料放上工作台）</h3><table><tr><th>材料</th><th>效果</th><th>適用</th></tr>${mods.map(m => `<tr><td>${esc(nm(m.item))}</td><td>${esc(m.name)}${m.damage ? `，傷害 +${m.damage}` : ''}${m.hit ? `，命中 +${m.hit}` : ''}${m.repair ? `，修理 +${m.repair}` : ''}</td><td>${m.melee ? '近戰' : m.ranged ? '遠程' : '武器'}</td></tr>`).join('')}</table>` : ''}
          <p class="meta">工作台一次最多三樣（疊起來的一格算一樣）、至少兩樣；不對的組合拼不起來，東西會還給你。${inv ? '綠框＝身上有、紅框＝缺（依小幫手最後一次讀到的背包）。' : '還沒讀過背包，無法標示能不能做。'}</p>`];
      },
    },
  };

  let cur = (location.hash || '#quests').slice(1);
  if (!VIEWS[cur]) cur = 'quests';
  function draw() {
    const v = VIEWS[cur];
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === cur));
    $('optWrap').hidden = !v.opt;
    if (v.opt) $('optTxt').textContent = v.opt;
    const [n, html] = v.render($('q').value.trim(), v.opt && $('opt').checked);
    $('out').innerHTML = n ? html : '<div class="empty">沒有符合的項目</div>';
    $('count').textContent = `${n} 項`;
  }
  $('tabs').onclick = e => { const b = e.target.closest('button'); if (!b) return; cur = b.dataset.t; location.hash = cur; $('opt').checked = false; draw(); };
  $('q').oninput = draw;
  $('opt').onchange = draw;
  draw();
})();
