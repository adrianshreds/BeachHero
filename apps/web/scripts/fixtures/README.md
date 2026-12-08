Synthetic test media (ffmpeg test patterns, no real people or places). Regenerate with:

```bash
ffmpeg -y -f lavfi -i testsrc=size=320x180:rate=15:duration=3 -c:v libx264 -preset veryfast \
  -pix_fmt yuv420p -g 15 -movflags +faststart -an synthetic-clip.mp4
ffmpeg -y -f lavfi -i testsrc=size=320x180:rate=1:duration=1 -frames:v 1 -q:v 4 synthetic-photo.jpg
```

`zoom-extension/` is a two-file Chromium extension loaded only by the browser tests. Its service worker gives a test
`chrome.tabs.setZoom`, so a page can be laid out at fractional CSS widths (for example 699.99 px) that viewport
emulation, which only takes whole pixels, cannot produce.
