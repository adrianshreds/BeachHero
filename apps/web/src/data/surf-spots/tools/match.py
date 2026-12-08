import sys, json, math, os, unicodedata, re
# Scratch files from the earlier steps (see README.md): $SPOTS_WORK-cat and -osm.
W = os.environ.get('SPOTS_WORK', '/tmp/hero7')
ict = json.load(open(W + '-cat/ict-surf.json'))['rows']
osm = json.load(open(W + '-osm/cr-surf-beach.json')) + json.load(open(W + '-osm/cr-beach-rels.json'))
FIX = {4: 'Playa Cóncavas', 7: 'Playa Cementerio', 8: 'Playa Estero', 9: 'Playa Negra', 57: 'Playa Rancho del Mar', 1: 'Playa Hermosa', 12: 'Playa Barrigona'}
def norm(s):
    s = unicodedata.normalize('NFKD', s.lower()); s = ''.join(c for c in s if not unicodedata.combining(c))
    s = s.replace('pta.', 'punta').replace('pta ', 'punta ')
    s = re.sub(r'^playa(s)?\s+', '', s); s = re.sub(r'^(la|el|los|las|del|de)\s+', '', s)
    return re.sub(r'[^a-z0-9 ]', '', s).strip()
def dist(a, b, c, d): return math.hypot((a - c) * 111320, (b - d) * 111320 * math.cos(math.radians(a)))
beaches = [r for r in osm if r['tags'].get('natural') == 'beach' and 'lat' in r]
out = []
for i, r in enumerate(ict):
    label = FIX.get(i, r['label'])
    n = norm(label)
    best = []
    for b in beaches:
        names = [b['tags'].get(k) for k in ('name', 'alt_name', 'name:es', 'old_name', 'official_name') if b['tags'].get(k)]
        pts = b.get('pts') or [(b['lat'], b['lon'])]
        dmin = min(dist(r['lat'], r['lon'], p[0], p[1]) for p in pts)
        hit = 0 if any(norm(x) == n for x in names) else (1 if any(norm(x) and (n.startswith(norm(x) + ' ') or n.endswith(' ' + norm(x)) or norm(x).startswith(n + ' ')) for x in names) else 2)
        if dmin < 4000: best.append((hit, dmin, b, names))
    best.sort(key=lambda x: (x[0], x[1]))
    m = best[0] if best and best[0][0] < 2 else None
    near = [(round(x[1]), x[3]) for x in best[:3]]
    out.append({'i': i, 'label': label, 'page': r['page'], 'lat': r['lat'], 'lon': r['lon'],
                'osm': None if not m else {'type': m[2]['type'], 'id': m[2]['id'], 'version': m[2]['version'], 'name': m[2]['tags'].get('name'), 'd': round(m[1]), 'partial': m[0] == 1, 'lat': m[2]['lat'], 'lon': m[2]['lon'], 'pts': m[2].get('pts')},
                'near': near})
json.dump(out, open(W + '-cat/match.json', 'w'), ensure_ascii=False)
for o in out:
    print(o['i'], o['label'], '->', (o['osm']['type'] + str(o['osm']['id']) + ' ' + str(o['osm']['name']) + f" {o['osm']['d']}m" + (' PARTIAL' if o['osm']['partial'] else '')) if o['osm'] else 'NONE', '' if o['osm'] else o['near'])
