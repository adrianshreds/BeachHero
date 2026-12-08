"""Find the Surf activity icon on the ICT/UNA Atlas de Playas Pacific use maps.

For each use-map page: render at Z px/unit, take the Surf icon from that page's own legend
(left of the word "Surf"), template-match it over the map frame, tie each hit to the nearest
"Playa ..." label above it, and georeference the hit from the CRTM05 grid labels.
Output: JSON list of {page, map, label, x, y, score, crtm_e, crtm_n, lat, lon}.
"""
import sys, json, re
import fitz, cv2, numpy as np
from pyproj import Transformer

PDF, OUT = sys.argv[1], sys.argv[2]
PAGES = [int(p) for p in sys.argv[3].split(",")] if len(sys.argv) > 3 else [24, 29, 36, 43, 51, 57, 63, 70, 78, 83, 92, 98, 105, 111, 118, 125, 131, 136, 138, 143, 150, 156, 161, 168]
Z = 4.0
to_wgs = Transformer.from_crs("EPSG:5367", "EPSG:4326", always_xy=True)
doc = fitz.open(PDF)
rows, notes = [], []

def lines_of(page):
    out = []
    for b in page.get_text("dict")["blocks"]:
        for l in b.get("lines", []):
            text = " ".join(s["text"] for s in l["spans"]).strip()
            if text:
                out.append((text, fitz.Rect(l["bbox"])))
    return out

for pno in PAGES:
    page = doc[pno - 1]
    title = next((t for t, r in lines_of(page) if t.startswith("Mapa ")), "?")
    if "Usos" not in title:
        notes.append(f"page {pno}: not a use map ({title})"); continue
    words = page.get_text("words")
    surf = [w for w in words if w[4] == "Surf"]
    if not surf:
        notes.append(f"page {pno}: no legend Surf"); continue
    sx0, sy0, sx1, sy1 = surf[0][:4]
    pix = page.get_pixmap(matrix=fitz.Matrix(Z, Z))
    img = np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w, pix.n)[:, :, :3]
    gray = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
    # Legend icon: a blue disc left of the label, about as tall as 1.6x the text line.
    h = (sy1 - sy0)
    cy = (sy0 + sy1) / 2
    search = gray[int((cy - 2 * h) * Z):int((cy + 2 * h) * Z), int((sx0 - 5 * h) * Z):int((sx0 - 0.5) * Z)]
    mask = (search < 160).astype(np.uint8)
    cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        notes.append(f"page {pno}: legend icon not found"); continue
    x, y, w, hh = cv2.boundingRect(max(cnts, key=cv2.contourArea))
    tpl = search[y:y + hh, x:x + w]
    # Map frame: the region left of the legend panel; mask out the legend itself.
    acts = [w for w in words if abs(w[0] - sx0) < 5 and w[4] in ("Caminatas", "Kayak", "Kitesurf", "Ocio", "Pesca", "Snorquel", "Surf", "Tortugas", "Windsurf", "Buceo")]
    ly0, ly1 = min(w[1] for w in acts) - 2 * h, max(w[3] for w in acts) + 2 * h
    lx0, lx1 = sx0 - 6 * h, sx0 + 90
    hay = gray.copy()
    hay[int(ly0 * Z):int(ly1 * Z), int(lx0 * Z):int(lx1 * Z)] = 255
    frame_right = page.rect.width * Z
    best = []
    for scale in (0.9, 1.0, 1.1, 1.2):
        t = cv2.resize(tpl, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        res = cv2.matchTemplate(hay, t, cv2.TM_CCOEFF_NORMED)
        ys, xs = np.where(res >= 0.72)
        for yy, xx in zip(ys, xs):
            best.append((float(res[yy, xx]), (xx + t.shape[1] / 2) / Z, (yy + t.shape[0] / 2) / Z, t.shape[1] / Z))
    best.sort(reverse=True)
    hits = []
    for s, px, py, size in best:
        if all(abs(px - q[1]) > size and abs(py - q[2]) > size or ((px - q[1]) ** 2 + (py - q[2]) ** 2) ** .5 > size for q in hits):
            hits.append((s, px, py, size))
    # Grid labels (CRTM05 metres): eastings 250000-750000, northings 800000-1300000; ticks repeat on opposite edges.
    east, north = [], []
    for w in words:
        t = w[4]
        if re.fullmatch(r"\d{6,7}", t) and t.endswith("000"):
            v = int(t)
            if 250000 <= v <= 750000:
                east.append(((w[0] + w[2]) / 2, v))
            elif 800000 <= v <= 1300000:
                north.append(((w[1] + w[3]) / 2, v))
    geo = None
    if len({e[1] for e in east}) >= 2:
        ea = np.polyfit([e[0] for e in east], [e[1] for e in east], 1)
        if len({n[1] for n in north}) >= 2:
            na = np.polyfit([n[0] for n in north], [n[1] for n in north], 1)
        elif north:
            na = np.array([-ea[0], north[0][1] + ea[0] * north[0][0]])
            notes.append(f"page {pno}: one northing label; square grid assumed")
        else:
            na = None
        if na is not None:
            geo = (ea, na)
            notes.append(f"page {pno}: m/unit east {ea[0]:.2f} north {-na[0]:.2f}")
    else:
        notes.append(f"page {pno}: grid labels east={len(east)} north={len(north)}")
    labels = [(t, r) for t, r in lines_of(page) if not (lx0 <= r.x0 <= lx1 and ly0 <= r.y0 <= ly1)]
    for s, px, py, size in hits:
        # A label is a line starting "Playa"/"Punta"/... close above or beside the icon; join a 2nd line below it.
        cands = []
        for i, (t, r) in enumerate(labels):
            cx, cy2 = (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2
            d = ((cx - px) ** 2 + (cy2 - py) ** 2) ** .5
            if d < 4 * size and not re.fullmatch(r"[\d\s.,]+", t):
                cands.append((d, i, t, r))
        cands.sort()
        label = None
        if cands:
            d, i, t, r = cands[0]
            # merge vertically adjacent lines of the same label (e.g. "Playa" / "Rosa Escondida")
            parts = [(r.y0, t)]
            for t2, r2 in labels:
                if r2 != r and abs((r2.x0 + r2.x1) / 2 - (r.x0 + r.x1) / 2) < 1.5 * size and 0 < abs(r2.y0 - r.y0) < 1.6 * (r.y1 - r.y0) + 1:
                    parts.append((r2.y0, t2))
            label = " ".join(p[1] for p in sorted(parts))
        row = {"page": pno, "map": title, "label": label, "x": round(px, 1), "y": round(py, 1), "score": round(s, 3),
               "alt_labels": [c[2] for c in cands[1:4]]}
        if geo:
            e = float(np.polyval(geo[0], px)); n = float(np.polyval(geo[1], py))
            lon, lat = to_wgs.transform(e, n)
            row.update(crtm_e=round(e), crtm_n=round(n), lat=round(lat, 5), lon=round(lon, 5))
        rows.append(row)
    print(pno, title, "hits", len(hits), file=sys.stderr)
json.dump({"rows": rows, "notes": notes}, open(OUT, "w"), ensure_ascii=False, indent=1)
print(len(rows), "hits;", "; ".join(notes), file=sys.stderr)
