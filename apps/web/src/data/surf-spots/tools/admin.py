import sys, json, osmium
from osmium.geom import WKBFactory
from shapely import wkb
f = WKBFactory(); out = {}
class H(osmium.SimpleHandler):
    def area(self, a):
        if a.from_way(): return
        t = dict(a.tags)
        if t.get('boundary') == 'administrative' and t.get('admin_level') == sys.argv[3]:
            out[t.get('name')] = (a.orig_id(), wkb.loads(f.create_multipolygon(a), hex=True).wkt)
H().apply_file(sys.argv[1], locations=True)
json.dump(out, open(sys.argv[2], 'w')); print(list(out))
