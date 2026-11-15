# Public media byte ranges — HERO-20 interim delivery slice

Only the public `/api/media/[id]/content` GET uses `authorizedMediaRangeResponse`. It calls the unchanged `loadPublicGalleryContent` on **every request**, before parsing Range or exposing representation length, including requests ultimately answered416. Existing invalid-ID and denied/missing/error status/message paths remain unchanged; no representation length/range headers are attached to those errors. Private delivery, SQL, publication, retry semantics and Storage authorization are unchanged.

For an authorized buffer:
- Normal GET:200 and exact Content-Length. All authorized responses retain MIME, `Cache-Control: private, no-store, max-age=0`, `X-Content-Type-Options: nosniff`, and `Accept-Ranges: bytes`.
- A single `bytes=start-end`, `bytes=start-`, or `bytes=-suffix` range:206, exact inclusive Content-Range and selected Content-Length/body. Endpoints clamp to the buffer; oversized suffix returns the entire representation as206.
- Valid unsatisfiable ranges (start beyond/at length, suffix0, any valid range over an empty buffer):416, `Content-Range: bytes */length`, Content-Length0, empty body.
- Malformed syntax, explicitly reversed bounds, unsupported units or multiple ranges: ignore Range, full200. Headers over1024 characters likewise fall back rather than spend unbounded parsing resources. Any If-Range presence also gives full200: this helper has no representation validator and invents no ETag/Last-Modified. Only GET honors ranges.
- Decimal endpoints are parsed as bounded BigInt and clamped before Number conversion; very large starts yield416, large ends/suffixes clamp without overflow or rounding. Leading decimal zeros and case-insensitive byte units work.

No Storage path, signed URL, object identity or credential is added to responses. Authorization errors are not a representation-size oracle.

**Limits:** upstream still downloads and buffers the entire Storage object; Response may copy the selected bytes. This is not streaming, a large-media memory bound, physical-byte/version integrity, five-second/in-flight revocation or proof of browser seek. Real playback/seek, framework HTTP header behavior, integration/build/typecheck/full CI and independent review remain separate required gates. No claim these broader HERO-20 criteria are complete.

Offline tests run actual helper/actual stripped TypeScript route with only the inspected delivery transport mocked. `npm run test:owner-publication` and default `smoke` append `scripts/media-range.test.mjs`, retaining inherited suites. No services or network are needed for the focused tests. Next's installed framework documentation is absent in this checkout; this slice introduces no Next-specific API, only existing Web Request/Response handler wiring.
