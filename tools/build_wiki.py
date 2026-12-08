# 把 Hulin Backrooms RPG Wiki（Fandom，CC-BY-SA）的樓層頁面轉成小幫手用的 extension/data/wiki.json
# 先跑 python tools/fetch_wiki.py 抓原始文字（存在 tools/wiki-cache/，不進版控），再跑這支。
# 每一層留：名稱、安全等級、開頭的提醒、樓層筆記（條列，含引用到的選項文字）、出口表（去哪一層、怎麼觸發）。
import json, os, re, html

HERE = os.path.dirname(os.path.abspath(__file__))
src = json.load(open(os.path.join(HERE, 'wiki-cache', 'pages.json'), encoding='utf-8'))

def quotes(raw):
    """條列裡引用的選項／事件文字：「…」"…"“…”【…】，和不是小標題的粗體"""
    q = []
    for m in re.finditer(r'「([^」\n]{2,40})」|"([^"\n]{2,40})"|“([^”\n]{2,40})”|【([^】\n]{2,30})】', raw):
        q.append(next(g for g in m.groups() if g))
    for m in re.finditer(r"'''(.+?)'''", raw):
        t = m.group(1).strip()
        if 3 <= len(t) <= 30 and not re.search(r'[：:]\s*$', t) and not re.match(r'Level', t): q.append(t)
    out = []
    for t in q:
        t = clean(t)
        if t and t not in out and re.search(r'[一-鿿]{2}', t): out.append(t)
    return out

def clean(t):
    t = re.sub(r'<br\s*/?>', ' ／ ', t, flags=re.I)
    t = re.sub(r'<!--.*?-->', '', t, flags=re.S)
    t = re.sub(r'\[\[(?:檔案|File|Image|Category|分類)[^\]]*\]\]', '', t, flags=re.I)
    t = re.sub(r'\[\[[^\]|]*\|([^\]]*)\]\]', r'\1', t)
    t = re.sub(r'\[\[([^\]]*)\]\]', r'\1', t)
    t = re.sub(r'\{\{[^{}]*\}\}', '', t)
    t = re.sub(r'<[^>]+>', '', t)
    t = re.sub(r"'{2,}", '', t)
    t = html.unescape(t).replace(' ', ' ')
    return re.sub(r'\s+', ' ', t).strip(' ／')

def infobox(w, key):
    m = re.search(r'\|\s*' + key + r'\s*=\s*(.*)', w)
    return clean(m.group(1)) if m else ''

def parse_exits(body):
    """wikitable：目標樓層 | 觸發條件。回傳 [{ to, name, ways:[…] }]"""
    out = []
    for tb in re.findall(r'\{\|.*?\|\}', body, flags=re.S):
        for row in re.split(r'\n\|-', tb)[1:]:
            row = re.sub(r'\n?\|\}\s*$', '', row)
            cells = [c for c in re.split(r'\|\||\n\|', '\n' + row.strip()) if c.strip() and not c.strip().startswith('!')]
            cells = [c.lstrip('|').strip() for c in cells]
            if len(cells) < 2: continue
            m = re.search(r'\[\[([^\]|]+)', cells[0])
            if not m: continue
            to = m.group(1).strip()
            nm = re.search(r'[（(]([^）)]+)[）)]', re.sub(r'\[\[[^\]]*\]\]', '', cells[0]))
            ways = []
            # 第三欄（有的表格有）是檢定或條件限制，接在每一種走法後面
            cond = clean(cells[2]) if len(cells) > 2 else ''
            cond = '' if cond in ('無', '未知', '-') else cond
            for part in re.split(r'<br\s*/?>|\n', cells[1], flags=re.I):
                raw = re.sub(r'^\s*\d+[.、．)]\s*', '', part.strip())
                t = clean(raw)
                if t and t not in ('未知', '尋找對應出口'): ways.append({'t': t + (f'（{cond}）' if cond else ''), 'q': quotes(raw)})
            if ways: out.append({'to': to, 'name': nm.group(1).strip() if nm else '', 'ways': ways})
    return out

def parse_notes(body, group):
    """條列 → [{ d: 縮排層數, t: 文字, q: [引用的選項文字] }]；沒內容的小標題、寫「未知」的不留"""
    items = []
    for line in body.split('\n'):
        m = re.match(r'^\s*([*#:\-]+)\s*(.*)', line)
        if not m or line.lstrip().startswith(('{|', '|', '!')): continue
        raw = m.group(2)
        t = clean(raw)
        if not t or re.search(r'[：:]\s*(未知|無|暫無|待補)?\s*$', t) and len(re.sub(r'.*[：:]', '', t).strip()) <= 2 and len(m.group(1)) >= 1 and not re.search(r'[：:].{4,}', t):
            # 純小標題（「環境與危害：」）：留著當分組，後面沒有內容再拿掉
            if t and not re.search(r'(未知|無|暫無|待補)\s*$', t): items.append({'d': min(3, len(m.group(1))), 't': t.rstrip('：: '), 'h': 1})
            continue
        items.append({'d': min(3, len(m.group(1))), 't': t, 'q': quotes(raw)})
    # 拿掉後面沒有更深內容的小標題
    out = []
    for i, it in enumerate(items):
        if it.get('h') and not (i + 1 < len(items) and items[i + 1]['d'] > it['d']): continue
        out.append(it)
    if group and out: out.insert(0, {'d': 0, 't': group, 'h': 1})
    return out

levels = {}
for title, p in src['pages'].items():
    m = re.match(r'^Level\s*([0-9]+(?:\.[0-9]+)?|!|Fun)\s*$', title, flags=re.I)
    if not m or len(p['w']) < 80: continue
    w = p['w']
    key = m.group(1).lower()
    name = re.sub(r'\s*[（(][A-Za-z][^）)]*[）)]\s*$', '', infobox(w, 'name').strip('"“” ')).strip('"“” ')
    if not name:
        dm = re.search(r'Level[^<:：]*[:：]\s*([^<]+)</span>', w)
        name = clean(dm.group(1)) if dm else ''
    safety = infobox(w, 'safety') or infobox(w, 'sd')
    sm = re.search(r'安全等級：\s*(?:<[^>]+>)?([^<\n]+)', w)
    if (not safety or safety == '未知') and sm: safety = clean(sm.group(1))
    # 開頭的提醒（> 開頭或 blockquote）
    advice = []
    head = w.split('\n==', 1)[0]
    for am in re.finditer(r"^\s*(?:''\s*)?(?:>|&gt;)\s*(.+)$|<blockquote>(.*?)</blockquote>", head, flags=re.M | re.S):
        t = clean(am.group(1) or am.group(2) or '').strip('「」')
        if len(t) >= 4 and '如果你不小心在錯誤的地方' not in t: advice.append(t)
    notes, exits = [], []
    parts = re.split(r'^(={2,3})\s*(.*?)\s*=+\s*$', w, flags=re.M)
    for i in range(1, len(parts), 3):
        h = re.sub(r'^[^\w一-鿿]+', '', clean(parts[i + 1])).strip()
        body = parts[i + 2]
        ex = parse_exits(body) if '{|' in body else []
        # 表頭有「目標樓層」的表格都是出口表（Level 0 把出口分成好幾個小節）
        if ex and (re.search(r'出口|通往|轉移|入口', h) or '目標樓層' in body):
            if re.search(r'入口|進場', h) and not re.search(r'出口|通往', h):
                notes += parse_notes('\n'.join('* 從 %s：%s' % (e['to'], '；'.join(x['t'] for x in e['ways'])) for e in ex), '入口')
            else: exits += ex
            body = re.sub(r'\{\|.*?\|\}', '', body, flags=re.S)
        std = re.search(r'樓層特徵與機制|楼层特性与机制', h)
        notes += parse_notes(body, None if std else h)
    # 少數頁面用格子排版寫「所需出口進度／環境機制」
    for gm in re.finditer(r'<div style="font-size: 0\.85em[^"]*">([^<]+)</div>\s*<div[^>]*>(.*?)</div>', w, flags=re.S):
        gk, gv = clean(gm.group(1)), clean(gm.group(2))
        if gk and gv and gv not in ('無', '未知') and len(gv) < 80: notes.insert(0, {'d': 1, 't': f'{gk}：{gv}', 'q': []})
    if not (notes or exits or advice): continue
    e = {'name': name, 'edited': p['t'][:10]}
    if safety and safety != '未知': e['safety'] = safety
    if advice: e['advice'] = advice[:3]
    if notes: e['notes'] = notes
    if exits: e['exits'] = exits
    levels[key] = e

# ---------- 補充：Discord「後室樓層路線大全」裡 wiki 還沒有的（tools/dc_routes.txt）----------
def dc_phrases(t):
    """Discord 那串的選項／事件名稱沒有引號（原本是粗體）：用「事件選擇」「，」「、」切開"""
    out = []
    for part in re.split(r'事件選擇|事件|選擇|[，,、（(）)]|將前往|將抵達', t):
        part = part.strip(' 「」"')
        if 3 <= len(part) <= 24 and not re.match(r'Level', part, flags=re.I) and part not in out: out.append(part)
    return out

dc_added = [0, 0, 0]
dc_path = os.path.join(HERE, 'dc_routes.txt')
if os.path.exists(dc_path):
    cur = None
    for line in open(dc_path, encoding='utf-8'):
        line = line.strip()
        if not line or line.startswith('#'): continue
        hm = re.match(r'^@(\S+)\s*([^|]*)\|(.*)$', line)
        if hm:
            key = hm.group(1).lower()
            cur = levels.get(key)
            if cur is None:
                cur = levels[key] = {'name': hm.group(2).strip(), 'edited': '2026-12-06', 'dc': 1}
                dc_added[0] += 1
            if hm.group(3).strip() not in ('', '未知') and not cur.get('safety'): cur['safety'] = hm.group(3).strip()
            continue
        if cur is None: continue
        em = re.search(r'(將前往|將抵達|可能會到)\s*(.*Level.*)$', line)
        if em:
            trig = line[:em.start()].strip(' ，,') if line.count('將前往') + line.count('將抵達') <= 1 else line
            unsure = '（未確認）' if em.group(1) == '可能會到' and '未確認' not in trig else ''
            for tm in re.finditer(r'Level\s*([0-9]+(?:\.[0-9]+)?|!)\s*(?:\(([^)]*)\))?', em.group(2)):
                to = 'Level ' + tm.group(1)
                ex = next((x for x in cur.setdefault('exits', []) if x['to'].lower().replace(' ', '') == to.lower().replace(' ', '')), None)
                if ex is None:
                    ex = {'to': to, 'name': (tm.group(2) or '').strip(), 'ways': []}
                    cur['exits'].append(ex)
                elif not cur.get('dc') and not ex.get('dc'): continue      # wiki 已經有這個出口：不重複加
                ex['dc'] = 1
                if not any(w['t'] == trig + unsure for w in ex['ways']):
                    ex['ways'].append({'t': trig + unsure, 'q': dc_phrases(trig)}); dc_added[1] += 1
        else:
            have = cur.setdefault('notes', [])
            if any(n['t'][:8] == line[:8] for n in have): continue
            have.append({'d': 1, 't': line, 'q': dc_phrases(line) if re.search(r'事件|選擇', line) else []}); dc_added[2] += 1
    for l in levels.values():
        for x in l.get('exits', []): x.pop('dc', None)
    print('Discord 補充：新增 %d 層、%d 種走法、%d 條筆記' % tuple(dc_added))

# ---------- 怪物：出沒樓層、抗性、弱點（Hulin Backrooms RPG enemy）＋掉落物（怪物戰利品）----------
TERM = {'揮砍': '斬擊', '寒冷': '冰凍', '心靈': '精神'}     # 跟小幫手原本的用詞對齊
def terms(t):
    t = clean(t)
    if not t or t in ('未知', '無', '-'): return ''
    return '、'.join(TERM.get(x.strip(), x.strip()) for x in re.split(r'[、，,/／]', t) if x.strip() and x.strip() != '未知')
enemies = {}
ew = src['pages'].get('Hulin Backrooms RPG enemy', {}).get('w', '')
for m in re.finditer(r'font-size: 15px; font-weight: bold[^>]*>([^<]{1,30})</div>\s*<div[^>]*>📍\s*([^<]*)</div>\s*<div[^>]*>\s*<span[^>]*>抗性：</span>(.*?)<br>\s*<span[^>]*>弱點：</span>(.*?)</div>', ew, flags=re.S):
    name = re.sub(r'\s*\[[^\]]*\]\s*$', '', clean(m.group(1))).strip()
    if not name or len(name) > 14: continue
    e = enemies.setdefault(name, {'t': name})
    if clean(m.group(2)): e['lv'] = clean(m.group(2))
    r, w = terms(m.group(3)), terms(m.group(4))
    if r or w: e['wr'] = '；'.join(x for x in ['弱點：' + w if w else '', '抗性：' + r if r else ''] if x)
lw = src['pages'].get('怪物戰利品', {}).get('w', '')
for m in re.finditer(r"\|\s*'''(.*?)'''\s*\|\|\s*(.*)", lw):
    name, drop = clean(m.group(1)), clean(m.group(2))
    if not name or not drop or drop == '-' or '非實體' in drop: continue
    enemies.setdefault(name, {'t': name})['drop'] = re.sub(r'\s+', '、', drop.strip('、 ')) if '、' not in drop else drop
print('怪物', len(enemies), '有抗性弱點', sum(1 for e in enemies.values() if e.get('wr')), '有掉落', sum(1 for e in enemies.values() if e.get('drop')))

# ---------- 補充：Discord「手繪地圖」（隨機事件通往哪一層）、「實體前綴紀錄」----------
events, affixes = [], []
ev_path = os.path.join(HERE, 'dc_events.txt')
if os.path.exists(ev_path):
    for line in open(ev_path, encoding='utf-8'):
        line = line.rstrip('\n')
        if not line.strip() or line.startswith('#'): continue
        c = [x.strip() for x in line.split('|')] + [''] * 8
        events.append({'names': [n for n in re.split(r'[／/]', c[0]) if n], 'area': c[1], 'to': c[2].lower(), 'toName': c[3], 'star': c[4], 'traits': c[5], 'advice': c[6], 'note': c[7]})
af_path = os.path.join(HERE, 'dc_affixes.txt')
if os.path.exists(af_path):
    for line in open(af_path, encoding='utf-8'):
        if '|' in line and not line.startswith('#'):
            t, eff = line.strip().split('|', 1)
            affixes.append({'t': t.strip(), 'eff': eff.strip()})
print('隨機事件', len(events), '前綴', len(affixes))

out = {'source': 'Hulin Backrooms RPG Wiki（hulin-backrooms-rpg.fandom.com，CC-BY-SA），抓取於 ' + src['fetched'] + '；部分樓層補自官方 Discord「後室樓層路線大全」（窗中黑鬼整理）', 'levels': levels, 'enemies': list(enemies.values()), 'events': events, 'affixes': affixes}
dst = os.path.join(HERE, '..', 'extension', 'data', 'wiki.json')
json.dump(out, open(dst, 'w', encoding='utf-8', newline='\n'), ensure_ascii=False, separators=(',', ':'))
n_notes = sum(len([x for x in l.get('notes', []) if not x.get('h')]) for l in levels.values())
n_ways = sum(len(x['ways']) for l in levels.values() for x in l.get('exits', []))
print(len(levels), '層', n_notes, '條筆記', sum(len(l.get('exits', [])) for l in levels.values()), '個出口', n_ways, '種走法', os.path.getsize(dst) // 1024, 'KB')
