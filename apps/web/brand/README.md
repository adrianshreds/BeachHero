# Official Coastal brand originals

Keep these two files unchanged. The web app serves smaller renditions made from them with ImageMagick.

| Rendition | Source | Use |
| --- | --- | --- |
| `public/coastal/beachhero-logo.png` (512 × 84) | full logo, exact quarter scale | landing and app headers |
| `src/app/favicon.ico` (16, 32, 48) | symbol | browser tab |
| `src/app/icon.png` (192 × 192) | symbol | browser icon |
| `src/app/apple-icon.png` (180 × 180) | symbol | home screen icon (iOS paints transparent areas black) |

The symbol is 2048 × 2239. Square icons pad it with transparent space on the left and right; colors and
proportions are unchanged.

```sh
magick brand/BeachHero_Full_Logo_Coastal.png -filter Lanczos -resize '512x84!' -strip PNG32:public/coastal/beachhero-logo.png
magick brand/BeachHero_Symbol_Coastal.png -background none -gravity center -extent 2239x2239 \
  -filter Lanczos -resize 192x192 -strip PNG32:src/app/icon.png
```
