import sys, json, osmium
from osmium.geom import GeoJSONFactory
src = sys.argv[1]; out = sys.argv[2]
rows = []
def keep(t):
    return (t.get('sport') == 'surfing' or 'surfing' in t or t.get('natural') == 'beach'
            or any(k.startswith('surfing:') for k in t)
            or any(w in (t.get('name','')+' '+t.get('alt_name','')).lower() for w in ('cham', 'uvita', 'surf')))
class H(osmium.SimpleHandler):
    def node(self, n):
        t = dict(n.tags)
        if keep(t) and n.location.valid():
            rows.append({'type':'node','id':n.id,'lat':n.location.lat,'lon':n.location.lon,'tags':t,'version':n.version,'ts':n.timestamp.isoformat()})
    def way(self, w):
        t = dict(w.tags)
        if keep(t):
            pts=[(nd.lat,nd.lon) for nd in w.nodes if nd.location.valid()]
            if not pts: return
            rows.append({'type':'way','id':w.id,'lat':sum(p[0] for p in pts)/len(pts),'lon':sum(p[1] for p in pts)/len(pts),'pts':pts,'tags':t,'version':w.version,'ts':w.timestamp.isoformat()})
    def relation(self, r):
        t = dict(r.tags)
        if keep(t):
            rows.append({'type':'relation','id':r.id,'tags':t,'members':[(m.type,m.ref,m.role) for m in r.members],'version':r.version,'ts':r.timestamp.isoformat()})
H().apply_file(src, locations=True)
json.dump(rows, open(out,'w'))
print(len(rows))
