import sys, json, osmium
src, out = sys.argv[1], sys.argv[2]
rels, need = [], set()
class R(osmium.SimpleHandler):
    def relation(self, r):
        t = dict(r.tags)
        if t.get('natural') == 'beach':
            ws = [m.ref for m in r.members if m.type == 'w']
            rels.append({'type': 'relation', 'id': r.id, 'version': r.version, 'ts': r.timestamp.isoformat(), 'tags': t, 'ways': ws}); need.update(ws)
R().apply_file(src)
geo = {}
class W(osmium.SimpleHandler):
    def way(self, w):
        if w.id in need: geo[w.id] = [(n.lat, n.lon) for n in w.nodes if n.location.valid()]
W().apply_file(src, locations=True)
for r in rels:
    pts = [p for w in r['ways'] for p in geo.get(w, [])]
    if pts:
        r['pts'] = pts; r['lat'] = sum(p[0] for p in pts) / len(pts); r['lon'] = sum(p[1] for p in pts) / len(pts)
json.dump(rels, open(out, 'w')); print(len(rels), sum(1 for r in rels if 'pts' in r), [r['tags'].get('name') for r in rels][:80])
