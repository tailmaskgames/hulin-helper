// OCR 實測：同一批行影像（跟擴充功能一樣的裁切、前處理、切行）分別交給 Tesseract 與 PaddleOCR，比較正確率與速度。
'use strict';
(function () {
  const Pre = globalThis.HulinPre, REG = globalThis.HulinRegions.DEFAULT;
  const $ = id => document.getElementById(id);

  const ENGINES = [
    { id: 'tess', name: 'Tesseract（現行）' },
    { id: 'v5b', name: 'v5 mobile・黑白圖', model: 'v5_mobile', input: 'bin' },
    { id: 'v5c', name: 'v5 mobile・原色圖', model: 'v5_mobile', input: 'color' },
    { id: 'v6b', name: 'v6 small・黑白圖', model: 'v6_small', input: 'bin' },
    { id: 'v6c', name: 'v6 small・原色圖', model: 'v6_small', input: 'color' },
  ];
  // 各範圍：目標寬度、最多幾行（跟 ocr-engine.js 的 process／readSheet 一樣）
  const REG_CFG = { main: { tw: () => 1800, max: 26 }, header: { tw: w => Math.max(900, w), max: 3 }, party: { tw: w => Math.max(1000, w), max: 6 }, sheet: { tw: w => Math.max(1200, w), max: 30 } };
  const REG_NAME = { main: '主畫面', header: '標題', party: '隊伍卡', sheet: '背包屬性區' };

  const samples = [];
  const timing = {};          // engineId → [ms...]
  let engines = null;

  const setStatus = t => { $('status').textContent = t; };
  // 比對時忽略空白、全形／半形差異（（→(、，→,、…→...）：後面的分析程式兩種都認
  const norm = s => String(s || '').normalize('NFKC').replace(/\s+/g, '').replace(/[·・．]/g, '.');
  function lev(a, b) {
    a = [...a]; b = [...b];
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  const truthKey = (s, l) => `truth:${s.name}:${l.region}:${l.i}`;
  function getTruth(s, l) { if (l.truth != null) return l.truth; try { return localStorage.getItem(truthKey(s, l)); } catch (e) { return null; } }
  function setTruth(s, l, v) { l.truth = v; try { localStorage.setItem(truthKey(s, l), v); } catch (e) {} }

  // ---------- 載入引擎 ----------
  async function loadEngines() {
    if (engines) return engines;
    setStatus('載入 Tesseract…');
    const tess = await Tesseract.createWorker('chi_tra', 1, {
      workerPath: 'vendor/tesseract/worker.min.js', corePath: 'vendor/tesseract/core', langPath: 'vendor/tesseract/lang',
      workerBlobURL: false, gzip: true, cacheMethod: 'none',
    });
    await tess.setParameters({ tessedit_pageseg_mode: '7', preserve_interword_spaces: '1' });
    ort.env.wasm.wasmPaths = new URL('vendor/ort/', location.href).href;
    ort.env.wasm.numThreads = 1; // 擴充功能在遊戲分頁裡沒有跨來源隔離，只能單執行緒：照實測
    const pad = {};
    for (const m of ['v5_mobile', 'v6_small']) {
      setStatus(`載入 PaddleOCR ${m}…`);
      const t0 = performance.now();
      pad[m] = await HulinPaddle.create({ modelUrl: `models/${m}/inference.onnx`, dictUrl: `models/${m}/dict.json` });
      pad[m].loadMs = performance.now() - t0;
    }
    engines = { tess, pad };
    window.__bench.loadMs = { v5_mobile: Math.round(pad.v5_mobile.loadMs), v6_small: Math.round(pad.v6_small.loadMs) };
    return engines;
  }

  async function toBlob(img) {
    const c = new OffscreenCanvas(img.width, img.height);
    c.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
    return c.convertToBlob({ type: 'image/png' });
  }

  async function runTess(line) {
    const t0 = performance.now();
    const blob = await toBlob(line.bin);
    let r = await engines.tess.recognize(blob);
    if (!r.data.text.trim() && line.h >= 20) {
      await engines.tess.setParameters({ tessedit_pageseg_mode: '13' });
      try { r = await engines.tess.recognize(blob); } finally { await engines.tess.setParameters({ tessedit_pageseg_mode: '7' }); }
    }
    return { text: r.data.text.replace(/\n+/g, ' ').trim(), conf: Math.round(r.data.confidence), ms: performance.now() - t0 };
  }

  // ---------- 取行（跟擴充功能的 prepLines 一樣）----------
  function extract(s, reg) {
    const R = REG[reg], c = s.rect, cfg = REG_CFG[reg];
    let img = Pre.crop(s.full, c.x + R.x0 * c.w, c.y + R.y0 * c.h, (R.x1 - R.x0) * c.w, (R.y1 - R.y0) * c.h);
    if (reg === 'sheet') img = Pre.blankYellow(img);
    const o = Pre.toOcrImage(img, { targetWidth: cfg.tw(img.width) });
    const k = img.width / o.width;
    let bands = Pre.segmentLines(o);
    if (bands.length > cfg.max) bands = bands.slice(-cfg.max);
    return bands.map((b, i) => ({
      region: reg, i, h: b.h,
      bin: Pre.bandImage(o, b),
      color: Pre.crop(img, (b.x0 - 16) * k, (b.y0 - 8) * k, (b.x1 - b.x0 + 33) * k, (b.y1 - b.y0 + 17) * k),
      res: {},
    }));
  }

  function regsFor(s) {
    const on = [...document.querySelectorAll('[data-reg]')].filter(x => x.checked).map(x => x.dataset.reg);
    if (/背包|bag|sheet/i.test(s.name) && !on.includes('sheet')) on.push('sheet');
    return on;
  }

  async function runSample(s) {
    await loadEngines();
    s.lines = [];
    for (const reg of regsFor(s)) s.lines.push(...extract(s, reg));
    if (s.autoTruth) for (const l of s.lines) { const t = s.autoTruth(l); if (t != null) l.truth = t; }
    let n = 0;
    for (const l of s.lines) {
      n++;
      setStatus(`${s.name}：辨識第 ${n}/${s.lines.length} 行…`);
      l.res.tess = await runTess(l);
      for (const e of ENGINES) {
        if (!e.model) continue;
        l.res[e.id] = await engines.pad[e.model].recognize(e.input === 'bin' ? l.bin : l.color);
      }
      for (const e of ENGINES) (timing[e.id] = timing[e.id] || []).push(l.res[e.id].ms);
    }
    renderSample(s);
    renderSummary();
  }

  async function runAll() {
    $('runAll').disabled = true;
    try {
      for (const s of samples) await runSample(s);
      setStatus(`完成：${samples.length} 張截圖、${samples.reduce((a, s) => a + (s.lines ? s.lines.length : 0), 0)} 行。`);
    } catch (e) {
      setStatus('錯誤：' + (e && e.message || e)); console.error(e);
    } finally { $('runAll').disabled = false; }
  }

  // ---------- 統計 ----------
  function stats() {
    const out = {};
    for (const e of ENGINES) {
      let lines = 0, exact = 0, chars = 0, errs = 0;
      for (const s of samples) for (const l of s.lines || []) {
        const t = getTruth(s, l), r = l.res[e.id];
        if (t == null || t === '' || !r) continue;
        const tn = norm(t), pn = norm(r.text);
        lines++; if (tn === pn) exact++;
        chars += [...tn].length; errs += Math.min([...tn].length, lev(pn, tn));
      }
      // 速度：第一次呼叫含暖機，不算
      const ms = (timing[e.id] || []).slice(1);
      ms.sort((a, b) => a - b);
      out[e.id] = { name: e.name, lines, exact, charAcc: chars ? 1 - errs / chars : null,
        avgMs: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null, p90Ms: ms.length ? ms[Math.floor(ms.length * 0.9)] : null };
    }
    return out;
  }

  function renderSummary() {
    const st = stats();
    let h = '<table><tr><th>引擎</th><th>有正解的行</th><th>整行完全正確</th><th>字元正確率</th><th>平均每行</th><th>慢的 10%</th></tr>';
    for (const e of ENGINES) {
      const r = st[e.id];
      h += `<tr><td>${r.name}</td><td>${r.lines}</td><td>${r.lines ? `${r.exact}（${Math.round(r.exact / r.lines * 100)}%）` : '-'}</td>` +
        `<td>${r.charAcc == null ? '-' : (r.charAcc * 100).toFixed(1) + '%'}</td><td>${r.avgMs == null ? '-' : r.avgMs.toFixed(0) + ' ms'}</td><td>${r.p90Ms == null ? '-' : r.p90Ms.toFixed(0) + ' ms'}</td></tr>`;
    }
    h += '</table><div class="dim">「正解」欄填了才算正確率（比對時忽略空白與全形／半形差異）。速度是單執行緒、一行一行跑，不含第一次暖機。</div>';
    $('summary').innerHTML = h;
    window.__bench.lastStats = st;
  }

  // ---------- 畫面 ----------
  function imgCanvas(img) {
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height; c.className = 'band';
    c.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
    c.style.width = Math.min(360, img.width) + 'px';
    return c;
  }

  function drawPreview(s) {
    const cv = s.el.querySelector('.prev'), g = cv.getContext('2d');
    g.drawImage(s.bitmap, 0, 0, cv.width, cv.height);
    const k = cv.width / s.full.width, c = s.rect;
    g.lineWidth = 2; g.strokeStyle = '#6fae4a'; g.strokeRect(c.x * k, c.y * k, c.w * k, c.h * k);
    g.strokeStyle = '#e0b93c'; g.font = '12px sans-serif'; g.fillStyle = '#e0b93c';
    for (const reg of regsFor(s)) {
      const R = REG[reg];
      g.strokeRect((c.x + R.x0 * c.w) * k, (c.y + R.y0 * c.h) * k, (R.x1 - R.x0) * c.w * k, (R.y1 - R.y0) * c.h * k);
      g.fillText(REG_NAME[reg], (c.x + R.x0 * c.w) * k + 3, (c.y + R.y0 * c.h) * k + 13);
    }
  }

  function renderSample(s) {
    const box = s.el.querySelector('.lines');
    box.innerHTML = '';
    if (!s.lines) return;
    const t = document.createElement('table');
    t.innerHTML = '<tr><th>範圍</th><th>行影像（黑白／原色）</th><th>正解</th>' + ENGINES.map(e => `<th>${e.name}</th>`).join('') + '</tr>';
    for (const l of s.lines) {
      const tr = document.createElement('tr');
      const td0 = document.createElement('td'); td0.textContent = `${REG_NAME[l.region]} ${l.i + 1}`; tr.appendChild(td0);
      const td1 = document.createElement('td'); td1.appendChild(imgCanvas(l.bin)); td1.appendChild(imgCanvas(l.color)); tr.appendChild(td1);
      const td2 = document.createElement('td');
      const inp = document.createElement('input'); inp.value = getTruth(s, l) || ''; inp.placeholder = '填正確文字';
      inp.onchange = () => { setTruth(s, l, inp.value); renderSample(s); renderSummary(); };
      td2.appendChild(inp); tr.appendChild(td2);
      const truth = getTruth(s, l);
      for (const e of ENGINES) {
        const r = l.res[e.id], td = document.createElement('td');
        if (r) {
          const ok = truth ? norm(r.text) === norm(truth) : null;
          td.innerHTML = `<span class="${ok == null ? '' : ok ? 'ok' : 'ng'}"></span><div class="ms">${r.ms.toFixed(0)} ms・信心 ${r.conf}</div>`;
          td.firstChild.textContent = r.text || '（空白）';
          td.title = '點一下把這格當正解';
          td.style.cursor = 'copy';
          td.onclick = () => { setTruth(s, l, r.text); renderSample(s); renderSummary(); };
        }
        tr.appendChild(td);
      }
      t.appendChild(tr);
    }
    box.appendChild(t);
  }

  async function addSample(name, bitmap, extra) {
    const c = new OffscreenCanvas(bitmap.width, bitmap.height), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bitmap, 0, 0);
    const id = g.getImageData(0, 0, bitmap.width, bitmap.height);
    const s = Object.assign({ name, bitmap, full: { data: id.data, width: id.width, height: id.height }, rect: { x: 0, y: 0, w: id.width, h: id.height } }, extra || {});
    const el = document.createElement('div');
    el.className = 'card';
    el.innerHTML = `<h3></h3><canvas class="prev"></canvas><div class="dim">綠框＝遊戲畫面範圍（在圖上拖曳可以重框），黃框＝辨識範圍。</div><button class="run">只辨識這張</button><div class="lines"></div>`;
    el.querySelector('h3').textContent = `${name}（${id.width}×${id.height}）`;
    const cv = el.querySelector('.prev');
    const pw = Math.min(900, id.width);
    cv.width = pw; cv.height = Math.round(id.height * pw / id.width);
    let d0 = null;
    const pt = ev => { const r = cv.getBoundingClientRect(); const k = s.full.width / r.width; return { x: (ev.clientX - r.left) * k, y: (ev.clientY - r.top) * k }; };
    cv.onmousedown = ev => { d0 = pt(ev); };
    cv.onmouseup = ev => {
      if (!d0) return;
      const p = pt(ev);
      if (Math.abs(p.x - d0.x) > 20 && Math.abs(p.y - d0.y) > 20) {
        s.rect = { x: Math.min(p.x, d0.x), y: Math.min(p.y, d0.y), w: Math.abs(p.x - d0.x), h: Math.abs(p.y - d0.y) };
        drawPreview(s);
      }
      d0 = null;
    };
    el.querySelector('.run').onclick = async () => { try { await runSample(s); setStatus(`${s.name} 完成。`); } catch (e) { setStatus('錯誤：' + (e && e.message || e)); console.error(e); } };
    s.el = el;
    $('list').appendChild(el);
    samples.push(s);
    drawPreview(s);
    $('drop').style.display = 'none';
    setStatus(`已載入 ${samples.length} 張截圖。按「全部辨識」開始。`);
    return s;
  }

  async function addFiles(files) {
    for (const f of files) if (/^image\//.test(f.type)) await addSample(f.name, await createImageBitmap(f));
  }

  async function loadSamplesDir() {
    const html = await fetch('samples/').then(r => r.text());
    const names = [...html.matchAll(/href="([^"]+\.(?:png|jpe?g|webp))"/gi)].map(m => m[1]);
    if (!names.length) { setStatus('samples 資料夾裡沒有圖片。'); return; }
    for (const n of names) {
      const blob = await fetch('samples/' + n).then(r => r.blob());
      await addSample(decodeURIComponent(n), await createImageBitmap(blob));
    }
  }

  // ---------- 合成測試圖：仿遊戲配色畫幾行字，正解已知（只驗證流程，真正比較要用遊戲截圖）----------
  async function synth() {
    const W = 1600, H = 900, c = new OffscreenCanvas(W, H), g = c.getContext('2d');
    const gr = g.createLinearGradient(0, 0, W, H); gr.addColorStop(0, '#2a2618'); gr.addColorStop(1, '#0e0c07');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 6000; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * 0.06})`; g.fillRect(Math.random() * W, Math.random() * H, 2, 2); }
    const font = sz => `${sz}px "PingFang TC", "Heiti TC", sans-serif`;
    const truths = {};
    const put = (reg, text, x, y, sz, color) => { g.font = font(sz); g.fillStyle = color || '#eadfc4'; g.fillText(text, x, y); (truths[reg] = truths[reg] || []).push(text); };
    put('header', 'Level 0　管道層', 20, 44, 28, '#f3d36b');
    g.fillStyle = 'rgba(60,50,25,.85)'; g.fillRect(1060, 50, 520, 120);
    put('party', '浣全法克 Lv1（你）', 1080, 100, 26);
    put('party', 'HP 18/20　理智 9/12', 1080, 145, 22, '#cfc3a0');
    const opts = ['你在走廊盡頭看到一台生鏽的販賣機。', '1. 用力搖晃販賣機（力量 DC 12）', '2. 仔細檢查投幣口（感知 DC 10）', '3. 拿澆花的水管把它沖乾淨', '4. 不理它，繼續往前走', '合成…　給硬幣　準備好了'];
    let y = 470;
    for (const t of opts) {
      if (/^\d/.test(t)) { g.fillStyle = 'rgba(70,58,28,.9)'; g.fillRect(30, y - 34, 940, 48); }
      put('main', t, 50, y, 26); y += 66;
    }
    const bmp = await createImageBitmap(c);
    // 行順序由上到下，跟切行結果對齊（行數不同就不填）
    await addSample('合成測試圖', bmp, { autoTruth: l => { const a = truths[l.region]; const n = samples.find(s => s.name === '合成測試圖').lines.filter(x => x.region === l.region).length; return a && a.length === n ? a[l.i] : null; } });
  }

  // ---------- 匯出 ----------
  function exportJson() {
    const data = { at: new Date().toISOString(), ua: navigator.userAgent, loadMs: window.__bench.loadMs, stats: stats(), samples: samples.map(s => ({ name: s.name, rect: s.rect, lines: (s.lines || []).map(l => ({ region: l.region, i: l.i, truth: getTruth(s, l), res: Object.fromEntries(Object.entries(l.res).map(([k, v]) => [k, { text: v.text, conf: v.conf, ms: Math.round(v.ms) }])) })) })) };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    a.download = 'ocr-bench-結果.json'; a.click();
    return data;
  }

  window.__bench = { samples, stats, exportJson, runAll, synth, loadSamplesDir, extract };

  $('files').onchange = e => addFiles(e.target.files);
  $('loadSamples').onclick = () => loadSamplesDir().catch(e => setStatus('讀不到 samples 資料夾：' + e.message));
  $('synth').onclick = () => synth();
  $('runAll').onclick = () => runAll();
  $('export').onclick = () => exportJson();
  document.querySelectorAll('[data-reg]').forEach(x => x.onchange = () => samples.forEach(drawPreview));
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => { e.preventDefault(); addFiles(e.dataTransfer.files); });
})();
