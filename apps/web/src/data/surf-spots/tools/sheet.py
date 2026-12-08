# Contact sheet of atlas surf-symbol hits, for checking each label by eye.
# Usage: sheet.py <ict-surf.json> <out.png> <hit indexes, comma-separated> <atlas.pdf>
import sys, json, fitz, cv2, numpy as np
d = json.load(open(sys.argv[1])); out = sys.argv[2]; idx = [int(i) for i in sys.argv[3].split(",")]
doc = fitz.open(sys.argv[4]); Z = 3; R = 70
tiles = []
for i in idx:
    r = d['rows'][i]; pg = doc[r['page'] - 1]
    clip = fitz.Rect(r['x'] - R, r['y'] - R, r['x'] + R, r['y'] + R)
    pix = pg.get_pixmap(matrix=fitz.Matrix(Z, Z), clip=clip)
    im = np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w, pix.n)[:, :, :3].copy()
    im = cv2.resize(im, (420, 420))
    cv2.circle(im, (210, 210), 40, (255, 0, 0), 2)
    cv2.putText(im, f"#{i} p{r['page']}", (5, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 0, 0), 2)
    tiles.append(im)
while len(tiles) % 3: tiles.append(np.full((420, 420, 3), 255, np.uint8))
rows = [np.hstack(tiles[k:k + 3]) for k in range(0, len(tiles), 3)]
cv2.imwrite(out, cv2.cvtColor(np.vstack(rows), cv2.COLOR_RGB2BGR))
