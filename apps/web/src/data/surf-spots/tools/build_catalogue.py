"""Build the Costa Rica Pacific surf-spot reference catalogue.

Inputs (all local files, hashes recorded in the output):
  ict-surf.json  surf-symbol hits on the ICT/UNA Atlas de Playas use maps (ict_surf.py), labels reviewed by eye
  match.json     each hit matched to an OpenStreetMap natural=beach feature by name (match.py)
  provinces.json OSM admin_level=4 boundaries
Rule: a spot is listed only when the ICT atlas marks surf at a named beach AND OpenStreetMap maps a beach of
that name near the symbol (exact name within 4 km, or a name that is a whole-word part of it within 800 m).
The point is the vertex of that OSM beach nearest the atlas symbol, so it lies on the mapped sand.
Beaches already in BeachHero (pilot ids) are linked, not repeated.
"""
import json, math, os, re, sys, unicodedata, hashlib
from shapely import wkt
from shapely.geometry import Point

CAT = sys.argv[1]
# Scratch files from the earlier steps (see README.md): $SPOTS_WORK-cat, -osm and -dl.
W = os.environ.get('SPOTS_WORK', '/tmp/hero7')
ict = json.load(open(W + '-cat/ict-surf.json'))['rows']
match = json.load(open(W + '-cat/match.json'))
prov = {k: (v[0], wkt.loads(v[1])) for k, v in json.load(open(W + '-osm/provinces.json')).items()}
cant = {k: (v[0], wkt.loads(v[1])) for k, v in json.load(open(W + '-osm/cantons.json')).items()}
PILOT = {  # BeachHero beach id -> OSM feature it was built from (src/lib/beach-geography.ts)
    'tamarindo': 'relation/6905151', 'santa-teresa': 'way/503227829', 'dominical': 'relation/13566222', 'pavones': 'way/138761614'}
OSM_TO_PILOT = {v: k for k, v in PILOT.items()}

def slug(s):
    s = unicodedata.normalize('NFKD', s.lower()); s = ''.join(c for c in s if not unicodedata.combining(c))
    return re.sub(r'[^a-z0-9]+', '-', s).strip('-')

def dist(a, b, c, d): return math.hypot((a - c) * 111320, (b - d) * 111320 * math.cos(math.radians(a)))

spots, linked, unresolved = {}, {}, []
for m in match:
    h = ict[m['i']]
    ict_ref = {'map': h['map'].replace('Mapa ', '').split(' de Usos')[0], 'page': h['page'], 'label': m['label']}
    o = m['osm']
    ok = o and (not o['partial'] and o['d'] <= 4000 or o['partial'] and o['d'] <= 800)
    if not ok:
        near = m['near'][0] if m['near'] else None
        pil = None
        if near and near[1] == ['Playa Pavones'] and near[0] <= 1100: pil = 'pavones'
        unresolved.append({**ict_ref, 'reason': 'no OpenStreetMap beach of this name near the atlas symbol' if not o else f"only a partial name match ({o['name']}, {o['d']} m)",
                           **({'nearest_osm_beach': f"{near[1][0] if near[1] else 'unnamed'} ({near[0]} m)"} if near else {}),
                           **({'covered_by_beach': pil} if pil else {})})
        continue
    key = f"{o['type']}/{o['id']}"
    if key in OSM_TO_PILOT:
        linked.setdefault(OSM_TO_PILOT[key], {'beach': OSM_TO_PILOT[key], 'osm': key, 'ict': []})['ict'].append(ict_ref)
        continue
    pts = o['pts'] or [(o['lat'], o['lon'])]
    lat, lon = min(pts, key=lambda p: dist(h['lat'], h['lon'], p[0], p[1]))
    province = next((k for k, (rid, g) in prov.items() if g.covers(Point(lon, lat))), None)
    if province is None:  # a vertex on the low-water line can fall just outside the land boundary
        province = min(prov, key=lambda k: prov[k][1].distance(Point(lon, lat)))
    canton = min(cant, key=lambda k: cant[k][1].distance(Point(lon, lat)))
    if key in spots:
        spots[key]['ict'].append(ict_ref); continue
    spots[key] = {'id': f"{slug(o['name'])}-{o['type'][0]}{o['id']}", 'name': o['name'], 'area': canton, 'province': province,
                  'lat': round(lat, 5), 'lng': round(lon, 5),
                  'osm': {'type': o['type'], 'id': o['id'], 'version': o['version']},
                  'ict': [ict_ref]}
    if m['label'] != o['name']: spots[key]['ict_name'] = m['label']

# Atlas symbols labelled with small beaches around Pavones that OSM does not name lie 0.3-1.1 km from the OSM
# Playa Pavones: the existing Pavones pin covers them; they stay listed as unresolved, not as spots.
covered = [{k: u[k] for k in ('map', 'page', 'label')} for u in unresolved if u.get('covered_by_beach') == 'pavones']
if covered:
    linked.setdefault('pavones', {'beach': 'pavones', 'osm': PILOT['pavones'], 'ict': []})['ict'].extend(covered)
    linked['pavones']['note'] = 'No atlas symbol is labelled Playa Pavones; these labels are 0.3-1.1 km from that OSM beach.'
# Playa Chamon (id uvita): surf attested by SINAC, not by the ICT atlas.
linked['uvita'] = {'beach': 'uvita', 'osm': 'relation/13511257 (Playa Colonia, outline not used) and coastline way 1009167810', 'ict': [],
                   'other': 'SINAC, Parque Nacional Marino Ballena public-use map (2015): "Playa Colonia o Chamán", surf symbol, sector Colonia'}
ALIASES = {
    'uvita': ['Playa Uvita', 'Playa Chamán', 'Playa Chaman', 'Playa Colonia', 'Punta Uvita', 'Chamán', 'Colonia'],
    'pavones': ['Playa Pavones'],
    'dominical': ['Dominical'], 'santa-teresa': ['Playa Santa Teresa'], 'tamarindo': ['Playa Tamarindo']}
for k, v in linked.items(): v['aliases'] = ALIASES.get(k, [])

ordered = sorted(spots.values(), key=lambda s: -s['lat'])
sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
out = {
    'catalogue': 'costa-rica-pacific-surf-spots', 'version': 1, 'generated': '2026-12-07',
    'coverage': ('Costa Rica, Pacific coast. Beaches that the ICT/UNA Atlas de Playas de Costa Rica (2024, maps from 2018) '
                 'marks with its surf symbol and that OpenStreetMap maps as a beach of that name. Not every surf spot: reefs, '
                 'points and breaks the atlas does not mark, or that OSM does not name, are missing.'),
    'precision': 'Beach level. Each point is on the mapped sand of the named beach, near where the atlas puts its symbol; it is not a surveyed peak.',
    'sources': [
        {'id': 'osm', 'role': 'coordinates and names', 'text': '© OpenStreetMap contributors', 'licence': 'ODbL 1.0',
         'licence_url': 'https://opendatacommons.org/licenses/odbl/1-0/', 'url': 'https://www.openstreetmap.org/copyright',
         'extract': 'Geofabrik costa-rica-latest.osm.pbf, replication timestamp 2026-12-07T21:21Z', 'extract_sha256': sha(W + '-dl/costa-rica.osm.pbf')},
        {'id': 'ict', 'role': 'where surf is practised (cross-check only; no coordinates or text copied)',
         'text': 'Instituto Costarricense de Turismo and Universidad Nacional, Atlas de Playas de Costa Rica (2024)',
         'sha256': sha(W + '-dl/ict/atlas.pdf')},
        {'id': 'sinac', 'role': 'Playa Chamon (uvita) only', 'text': 'SINAC, Parque Nacional Marino Ballena public-use brochure (2015)',
         'sha256': sha(W + '-dl/sinac/brochure.pdf')}],
    'count': len(ordered),
    'spots': ordered,
    'linked_beaches': sorted(linked.values(), key=lambda v: v['beach']),
    'unresolved': unresolved,
}
json.dump(out, open(CAT, 'w'), ensure_ascii=False, indent=1)
print(len(ordered), 'spots;', len(linked), 'linked;', len(unresolved), 'unresolved')
for s in ordered: print(f"{s['lat']:.5f} {s['lng']:.5f} {s['area']:14} {s['province']:10} {s['name']} [{s['osm']['type']}/{s['osm']['id']}] ICT {', '.join(r['map'] for r in s['ict'])}")
