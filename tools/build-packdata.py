#!/usr/bin/env python3
"""書き出した packdata.json に、jarの言語ファイル(日本語・英語・中国語)を足して固める。
  build-packdata.py <serverフォルダ> <出力名>   → packdata/<出力名>.json.gz"""
import glob, gzip, json, os, re, sys, zipfile
server, name = sys.argv[1:3]
data = json.load(open(f'{server}/kubejs/packdata.json', encoding='utf-8'))
LANGS = ['ja_jp', 'en_us', 'zh_cn']
lang = {l: {} for l in LANGS}
def loads(raw):
    try: return json.loads(raw, strict=False)
    except ValueError: return json.loads(re.sub(rb',\s*}', b'}', raw), strict=False)
def add(l, raw, src):
    try: lang[l].update({k: v for k, v in loads(raw.lstrip(b'\xef\xbb\xbf')).items() if isinstance(v, str)})
    except ValueError as e: print('読めない言語ファイル:', src, e, file=sys.stderr)
assets = os.path.expanduser('~/Library/Application Support/minecraft/assets')
for idx in glob.glob(assets + '/indexes/*.json'):
    objs = json.load(open(idx))['objects']
    for l in LANGS:
        o = objs.get(f'minecraft/lang/{l}.json')
        if o: add(l, open(f"{assets}/objects/{o['hash'][:2]}/{o['hash']}", 'rb').read(), idx)
jars = glob.glob(f'{server}/mods/*.jar') + glob.glob(f'{server}/libraries/net/minecraft/server/*/server-*-extra.jar') + glob.glob(f'{server}/libraries/net/minecraft/server/*/server-*.jar')
for jar in sorted(jars):
    with zipfile.ZipFile(jar) as z:
        for n in z.namelist():
            m = re.fullmatch(r'assets/[^/]+/lang/(\w+)\.json', n)
            if m and m[1] in LANGS: add(m[1], z.read(n), f'{jar}:{n}')
for f in glob.glob(f'{server}/kubejs/assets/*/lang/*.json'):
    l = os.path.basename(f)[:-5]
    if l in LANGS: add(l, open(f, 'rb').read(), f)
missing = 0
for group in ('blocks', 'items'):
    for o in data[group]:
        k = o.pop('k')
        o['l'] = [lang[l].get(k, '') for l in LANGS]
        missing += not any(o['l'])
os.makedirs('packdata', exist_ok=True)
out = f'packdata/{name}.json.gz'
with gzip.open(out, 'wt', encoding='utf-8') as f: json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
print(out, os.path.getsize(out) // 1024, 'KB', {k: len(v) for k, v in data.items() if hasattr(v, '__len__')}, '名前なし', missing)
