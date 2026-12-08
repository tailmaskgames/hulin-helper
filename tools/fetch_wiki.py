# 抓 Hulin Backrooms RPG Wiki（Fandom，CC-BY-SA）所有頁面的原始文字，存到 tools/wiki-cache/pages.json
# 用法：python tools/fetch_wiki.py
import json, os, time, urllib.parse, urllib.request
API = 'https://hulin-backrooms-rpg.fandom.com/zh-tw/api.php'
HERE = os.path.dirname(os.path.abspath(__file__))
def get(params):
    url = API + '?' + urllib.parse.urlencode(dict(params, format='json'))
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (wiki reader)'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)
titles, cont = [], {}
while True:
    d = get(dict(action='query', list='allpages', aplimit=500, **cont))
    titles += [p['title'] for p in d['query']['allpages']]
    if 'continue' not in d: break
    cont = d['continue']
pages = {}
for i in range(0, len(titles), 40):
    d = get(dict(action='query', prop='revisions', rvprop='content|timestamp', rvslots='main', titles='|'.join(titles[i:i + 40])))
    for p in d['query']['pages'].values():
        rev = (p.get('revisions') or [{}])[0]
        pages[p['title']] = {'t': rev.get('timestamp', ''), 'w': rev.get('slots', {}).get('main', {}).get('*', '')}
    time.sleep(0.3)
os.makedirs(os.path.join(HERE, 'wiki-cache'), exist_ok=True)
json.dump({'fetched': time.strftime('%Y-%m-%d'), 'pages': pages}, open(os.path.join(HERE, 'wiki-cache', 'pages.json'), 'w', encoding='utf-8'), ensure_ascii=False)
print(len(pages), 'pages', sum(len(p['w']) for p in pages.values()) // 1024, 'KB', 'latest edit', max(p['t'] for p in pages.values()))
