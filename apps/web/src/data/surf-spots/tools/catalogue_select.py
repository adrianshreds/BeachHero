"""Catalogue v2: the spots on the list Adrian supplied, under his labels, placed with OpenStreetMap only.

usage: catalogue_select.py <pbf> <catalogue-spots.json> <v1 cr-pacific.json> <provinces.json> <cantons.json> <out.json> <extract label>
                           <panama pbf> <panama extract label>

Each spot keeps the label on the supplied list (catalogue-spots.json), and records what independently backs that
name (name_basis, name_evidence: OSM, GeoNames or a public document; partial or none when only part of it, or
nothing, is backed). v1 spots keep their v1 point, OSM reference and atlas reference unchanged. Added spots get
a point from the current extract by method:
  beach        vertex of the OSM beach outline nearest the outline's mean vertex (on the mapped sand)
  node         the OSM node itself (a named beach, point or bay node)
  river-mouth  point of the OSM coastline nearest the river's downstream end (its last node)
  structure    vertex of the OSM breakwater nearest its mean vertex
  shore-facing point of the mainland coastline nearest the OSM islet (its own coastline excluded)
  shore-of-node point of the OSM coastline nearest a named OSM node that is near, not on, the shore
  shore-of-ref point of the OSM coastline (the way in `osm`) nearest an open reference point in `ref`
               (GeoNames, CC BY 4.0); the spot keeps the reference and its attribution

precision says how close the marker is to the break: feature (at the named point, river mouth, structure or
islet), beach (somewhere on the named beach) or approximate (near the named place; the break is not confirmed).
It follows from the method unless the spec sets it; a node needs it set, because a node can be a beach or a cape.

Canton and province come from the Costa Rican OSM boundaries. A spot across the border (Punta Burica, Panama) sets
country, area and province in the spec with admin_evidence; it must then lie outside every Costa Rican province.
Its OSM node is read from the Panama extract, because the Costa Rica extract stops at the border.
"""
import datetime, hashlib, json, math, sys
import osmium
from shapely import wkt
from shapely.geometry import LineString, Point
from shapely.ops import nearest_points
from shapely.strtree import STRtree

pbf, spec_path, v1_path, prov_path, cant_path, out_path, extract_label, pa_pbf, pa_label = sys.argv[1:10]
spec = json.load(open(spec_path))
v1 = json.load(open(v1_path))
v1_spots = {s['id']: s for s in v1['spots']}
TYPES = {'n': 'node', 'w': 'way', 'r': 'relation'}


def ref(text):
    return text[0], int(text[1:])


def metres(a, b):
    return math.hypot((a[0] - b[0]) * 110_574, (a[1] - b[1]) * 111_320 * math.cos(math.radians(a[0])))


added = [s for s in spec['spots'] if s['kind'] == 'added']
want_nodes = {ref(s['osm'])[1] for s in added if s['osm'][0] == 'n'}
want_ways = {ref(s['osm'])[1] for s in added if s['osm'][0] == 'w'}
want_rels = {ref(s['osm'])[1] for s in added if s['osm'][0] == 'r'}

rels = {}


class Relations(osmium.SimpleHandler):
    def relation(self, r):
        if r.id in want_rels:
            rels[r.id] = {'version': r.version, 'tags': dict(r.tags), 'ways': [m.ref for m in r.members if m.type == 'w']}


Relations().apply_file(pbf)
member_ways = {w for r in rels.values() for w in r['ways']}
nodes, ways, coast = {}, {}, []


class Geometry(osmium.SimpleHandler):
    def node(self, n):
        if n.id in want_nodes:
            nodes[n.id] = {'version': n.version, 'tags': dict(n.tags), 'pt': (n.location.lat, n.location.lon)}

    def way(self, w):
        tags = dict(w.tags)
        if w.id in want_ways or w.id in member_ways:
            ways[w.id] = {'version': w.version, 'tags': tags, 'pts': [(n.lat, n.lon) for n in w.nodes if n.location.valid()]}
        if tags.get('natural') == 'coastline':
            pts = [(n.lon, n.lat) for n in w.nodes if n.location.valid()]
            if len(pts) > 1:
                coast.append((w.id, LineString(pts)))


Geometry().apply_file(pbf, locations=True)
abroad = {ref(s['osm'])[1] for s in added if s.get('country') and s['osm'][0] == 'n'}


class Abroad(osmium.SimpleHandler):
    def node(self, n):
        if n.id in abroad:
            nodes[n.id] = {'version': n.version, 'tags': dict(n.tags), 'pt': (n.location.lat, n.location.lon)}


Abroad().apply_file(pa_pbf)
tree = STRtree([line for _, line in coast])


def nearest_coast(pt, exclude=()):
    p = Point(pt[1], pt[0])
    best = None
    for i in tree.query(p.buffer(0.05)):
        wid, line = coast[i]
        if wid in exclude:
            continue
        q = nearest_points(line, p)[0]
        d = metres((q.y, q.x), pt)
        if best is None or d < best[0]:
            best = (d, (q.y, q.x), wid)
    return best


def vertex_near_mean(pts):
    unique = list(dict.fromkeys(pts))
    mean = (sum(p[0] for p in unique) / len(unique), sum(p[1] for p in unique) / len(unique))
    return min(unique, key=lambda p: metres(p, mean))


provinces = {k: wkt.loads(v[1]) for k, v in json.load(open(prov_path)).items()}
cantons = {k: wkt.loads(v[1]) for k, v in json.load(open(cant_path)).items()}


def admin(polys, pt):
    p = Point(pt[1], pt[0])
    return min(polys, key=lambda k: polys[k].distance(p))


def place(s):
    kind, oid = ref(s['osm'])
    method = s['method']
    if kind == 'n':
        el = nodes[oid]
        pt, detail = el['pt'], {}
    elif kind == 'r':
        el = rels[oid]
        pts = [p for w in el['ways'] for p in ways.get(w, {'pts': []})['pts']]
        el = {**el, 'pts': pts}
    else:
        el = ways[oid]
    if method in ('beach', 'structure'):
        pt, detail = vertex_near_mean(el['pts']), {}
    elif method == 'river-mouth':
        # OSM draws waterways in the direction of flow, so the last node is the mouth.
        d, pt, wid = nearest_coast(el['pts'][-1])
        detail = {'river_end_to_coast_m': round(d), 'coastline_way': wid}
    elif method == 'shore-facing':
        pts = el['pts']
        centre = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
        d, pt, wid = nearest_coast(centre, exclude=set(rels[oid]['ways']))
        detail = {'shore_to_feature_m': round(d), 'coastline_way': wid}
    elif method == 'shore-of-node':
        d, pt, wid = nearest_coast(el['pt'])
        detail = {'node_to_coast_m': round(d), 'coastline_way': wid}
    elif method == 'shore-of-ref':
        r = s['ref']
        d, pt, wid = nearest_coast((r['lat'], r['lng']))
        if wid != oid:
            raise SystemExit(f"{s['name']}: nearest coastline is w{wid}, spec says {s['osm']}")
        detail = {'ref_to_coast_m': round(d), 'coastline_way': wid,
                  'geonames': {'id': r['id'], 'name': r['name'], 'lat': r['lat'], 'lng': r['lng'], 'url': r['url']}}
    elif method != 'node':
        raise SystemExit(f"{s['name']}: unknown method {method}")
    name = el['tags'].get('name')
    return {'pt': pt, 'version': el['version'], 'osm_name': name, 'detail': detail}


PRECISION = {'v1': 'beach', 'beach': 'beach', 'river-mouth': 'feature', 'structure': 'feature', 'shore-facing': 'feature',
             'shore-of-node': 'approximate', 'shore-of-ref': 'approximate'}


def precision(s):
    if s.get('precision'):
        return s['precision']
    if s['method'] not in PRECISION:
        raise SystemExit(f"{s['name']}: method {s['method']} needs an explicit precision")
    return PRECISION[s['method']]


def naming(s):
    out = {'name_source': {'basis': s['name_basis'], 'evidence': s['name_evidence']}}
    if s['listed'] != s['name']:
        out['listed'] = s['listed']
    return out


def slug(text):
    import unicodedata, re
    text = unicodedata.normalize('NFKD', text).encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]+', '-', text).strip('-')


spots, linked_extra, unresolved = [], {}, []
for s in spec['spots']:
    if s['kind'] == 'linked':
        linked_extra[s['beach']] = {'name': s['name'], **naming(s)}
    elif s['kind'] == 'unresolved':
        entry = {'name': s['name'], **naming(s), 'reason': s['reason'], 'osm_candidates': s['candidates']}
        if s.get('precision'): entry['precision'] = s['precision']
        unresolved.append(entry)
    elif s['kind'] == 'v1':
        o = v1_spots[s['id']]
        spot = {'id': o['id'], 'name': s['name'], **naming(s), 'area': o['area'], 'province': o['province'], 'lat': o['lat'], 'lng': o['lng'],
                'osm': o['osm'], 'osm_name': o['name'], 'provenance': 'v1', 'method': 'v1-beach', 'precision': precision({**s, 'method': 'v1'}),
                'ict': o['ict']}
        if 'ict_name' in o: spot['ict_name'] = o['ict_name']
        if 'note' in s: spot['note'] = s['note']
        spots.append(spot)
    else:
        got = place(s)
        kind, oid = ref(s['osm'])
        lat, lng = round(got['pt'][0], 5), round(got['pt'][1], 5)
        if s.get('country'):
            if any(poly.contains(Point(got['pt'][1], got['pt'][0])) for poly in provinces.values()):
                raise SystemExit(f"{s['name']}: spec says {s['country']}, but the point is in a Costa Rican province")
            where = {'country': s['country'], 'area': s['area'], 'province': s['province'], 'admin_source': s['admin_evidence']}
        else:
            where = {'area': admin(cantons, got['pt']), 'province': admin(provinces, got['pt'])}
        spot = {'id': f"{slug(s['name'])}-{s['osm']}", 'name': s['name'], **naming(s), **where,
                'lat': lat, 'lng': lng, 'osm': {'type': TYPES[kind], 'id': oid, 'version': got['version']},
                'osm_name': got['osm_name'], 'provenance': 'added', 'method': s['method'], 'precision': precision(s), **got['detail']}
        if 'note' in s: spot['note'] = s['note']
        spots.append(spot)

linked = []
for entry in v1['linked_beaches']:
    entry = {**entry, **linked_extra[entry['beach']]}
    linked.append(entry)

spots.sort(key=lambda s: -s['lat'])
sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
v1_osm = next(src for src in v1['sources'] if src['id'] == 'osm')
out = {
    'catalogue': 'costa-rica-pacific-surf-spots', 'version': 2, 'generated': datetime.date.today().isoformat(),
    'coverage': ('Costa Rica, Pacific coast. The surf spots on the list BeachHero was given, under the labels on that list, each placed '
                 'with OpenStreetMap data. name_source says what independently backs each name. Spots that open data cannot place are '
                 'listed in unresolved, not drawn. Not every surf spot. One listed spot, Punta Burica, is just across the border in Panama: '
                 'its country is PA, and its area and province are Panamanian. Every other spot is in Costa Rica.'),
    'precision': ('Per spot, see precision: feature is at the named point, river mouth, breakwater or islet; beach is somewhere on the '
                  'mapped sand of the named beach, and the break can be anywhere along it; approximate is on the coastline near a named place '
                  'or reference point, and the break is not confirmed (see note). None is a surveyed peak.'),
    'sources': [
        {'id': 'osm', 'role': 'coordinates of added spots; canton and province; name evidence', 'text': '© OpenStreetMap contributors', 'licence': 'ODbL 1.0',
         'licence_url': 'https://opendatacommons.org/licenses/odbl/1-0/', 'url': 'https://www.openstreetmap.org/copyright',
         'extract': extract_label, 'extract_sha256': sha(pbf)},
        {**v1_osm, 'id': 'osm-v1', 'role': 'coordinates of v1 spots (provenance v1), unchanged from catalogue version 1'},
        *[{**src, 'role': 'uvita (Playa Chaman) only: surf on "Playa Colonia o Chaman"; name evidence'} if src['id'] == 'sinac' else src
          for src in v1['sources'] if src['id'] != 'osm'],
        # Public documents read to confirm where a named beach or point is; quoted in a spot's note, no coordinates.
        {'id': 'ict-plan-puntarenas', 'role': 'identity check: Tivives at the Rio Jesus Maria mouth (p. 98); no coordinates',
         'text': 'ICT, Plan de Uso del Suelo y Desarrollo Turistico, Unidad de planeamiento Puntarenas e Islas del Golfo (2007)',
         'url': 'https://ict.go.cr/es/documentos-institucionales/plan-nacional-y-planes-generales/planes-generales-por-unidad-de-planeamiento/puntarenas-e-islas-del-golfo/174-plan-5.html',
         'sha256': '907097d1b9fb80011804515eac192f213010eb87894188c83d17ef2d3dda7920'},
        {'id': 'sinac-asp-services', 'role': 'identity check: Playa El Rey between the Naranjo and Savegre mouths (p. 211); no coordinates',
         'text': 'SINAC, Estudios para preparar los carteles de los servicios no esenciales en varias ASP',
         'url': 'https://www.sinac.go.cr/ES/docu/coop/proy/Estudios%20para%20preparar%20los%20carteles%20de%20los%20servicios%20no%20esenciales%20en%20varias%20ASP.pdf'},
        {'id': 'ict-drake', 'role': 'identity check: Punta Rio Claro on the Drake Bay coast, apart from Sirena (p. 16, figure 4); no coordinates',
         'text': 'ICT, Programa de Gestion Integral de Destinos, CDT Bahia Drake',
         'url': 'https://www.ict.go.cr/es/root-documentos-no-apagar/gidt/3151-programa-gesti%C3%B3n-integral-de-destinos-cdt-bah%C3%ADa-drake-final/file.html',
         'sha256': '0a2bf09ad678a4a97c8adac1de5a8938e6a2b003dfcf2b80c80f1e20d4ef3bca'},
        {'id': 'ign-guapinol', 'role': 'identity check: the Punta Guapinol headland south of Playa Jaco (Roca Loca); no coordinates copied',
         'text': 'Instituto Geografico Nacional, Aviso N. 2019-002, delimitacion de zona publica de varios sectores costeros de Punta Guapinol, La Gaceta 69 (8 April 2019)',
         'url': 'https://www.imprentanacional.go.cr/pub/2019/04/08/COMP_08_04_2019.html',
         'sha256': 'bc6803dcdb196a0ce728e6adc53b4db11e3ee1d5c97b555d99af62998cf62b01'},
        {'id': 'marviva-burica', 'role': ('identity check: Las Penas on the coast between Punta Banco and Punta Burica (figure 17, p. 26); surf at Cabo '
                                          'Matapalo and occasionally at Punta Burica (p. 41, figure 37); no coordinates'),
         'text': 'MarViva, Ordenamiento Espacial Marino, Proyecto Piloto Cabo Matapalo-Punta Burica (2014)',
         'url': 'https://marviva.net/wp-content/uploads/2021/11/piloto_cabo_matapalo_punta_burica.pdf',
         'sha256': '2880ce2371941eae6b0796af3c39facf521cddae59f1c68cdc10747b47c78b19'},
        {'id': 'garabito-actas', 'role': 'name evidence: Playa Roca Loca (p. 12); no coordinates',
         'text': 'Municipalidad de Garabito, acta de la sesion ordinaria del 15 de mayo de 2019',
         'url': 'https://www.munigarabito.go.cr/transparencia-municipal/actas-municipales/31-actas-municipales-2019/32-ordinarias-2019?download=312%3Aacta-sesion-ordinaria-del-15-de-mayo-2019&start=20'},
        {'id': 'incop-caldera', 'role': 'identity check: surfers at Playa El Hoyo by Puerto Caldera (p. 20); the spring it locates is not used as a point',
         'text': 'INCOP, Informe de factibilidad, Puerto Caldera (2024)',
         'url': 'https://incop.go.cr/wp-content/uploads/2024/09/SFC/CR-INCOP-Informe%20Factibilidad%20Puerto%20Caldera.pdf',
         'sha256': '7338eae063091e5dbedeee44c6f01b1cc242fd730004eee9461f44584a1d3eb8'},
        {'id': 'ict-guia-puntarenas', 'role': 'identity check: Playa El Hoyo, a surf beach in the Caldera sector reached on foot from the port dock (p. 26); no coordinates',
         'text': 'ICT, Guia de Puntarenas (2024)',
         'url': 'https://es.visitcostarica.com/sites/default/files/2024-10/GUIA%20DE%20PUNTARENAS.pdf',
         'sha256': '184fe88ff7c822cb66e98c8a1556c7816584884c0602236e71f2457d6594689c'},
        {'id': 'osm-panama', 'role': 'Punta Burica only: the cape point, and its Panamanian district and province (admin_source)', 'text': '© OpenStreetMap contributors',
         'licence': 'ODbL 1.0', 'licence_url': 'https://opendatacommons.org/licenses/odbl/1-0/', 'url': 'https://www.openstreetmap.org/copyright',
         'extract': pa_label, 'extract_sha256': sha(pa_pbf)},
        {'id': 'geonames', 'role': 'reference point of spots with method shore-of-ref (the spot then lies on the OSM coastline next to it); name evidence; Punta Burica province and country',
         'text': 'GeoNames', 'licence': 'CC BY 4.0', 'licence_url': 'https://creativecommons.org/licenses/by/4.0/',
         'url': 'https://www.geonames.org/'},
    ],
    'requested': len(spec['spots']),
    'count': len(spots),
    'spots': spots,
    'linked_beaches': linked,
    'unresolved': unresolved,
}
json.dump(out, open(out_path, 'w'), ensure_ascii=False, indent=1)
print(len(spots), 'spots;', len(linked), 'linked;', len(unresolved), 'unresolved; requested', len(spec['spots']))
for s in spots:
    extra = ' '.join(f'{k}={s[k]}' for k in ('river_end_to_coast_m', 'shore_to_feature_m', 'node_to_coast_m', 'ref_to_coast_m') if k in s)
    print(f"{s['lat']:.5f} {s['lng']:.5f} {s.get('country', 'CR')} {s['area']:16} {s['province']:10} {s['provenance']:5} {s['method']:12} {s['precision']:11} {s['name']} "
          f"[{s['osm']['type']}/{s['osm']['id']} v{s['osm']['version']} {s.get('osm_name')}] {extra}")
