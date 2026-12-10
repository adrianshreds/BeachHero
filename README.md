<p align="center">
  <img src="apps/web/public/coastal/beachhero-logo.png" alt="BeachHero" width="256">
</p>

# Find the wave someone captured

Photographers tag surf photos and clips of up to 20 seconds by beach and date across Costa Rica's Pacific coast. Surfers can then find and watch their own waves without knowing who filmed them or creating an account.

## 1. Watch the walkthrough

<!-- BEACHHERO_VIDEO_EMBED -->
<!-- Lead / PR Shepherd: replace the marker line above with the GitHub inline video attachment URL of the final render, on a line of its own. -->

<!-- Streaming player: https://adrianshreds.github.io/BeachHero/ is a placeholder. Swap it for the final player URL
     (docs/judges/player.html published with the MP4 and captions on the orphan gh-pages branch, never on main). -->
<p align="center">
  <a href="https://adrianshreds.github.io/BeachHero/">
    <img src="docs/judges/video-poster.svg" alt="Play the 2.5-minute BeachHero walkthrough" width="720">
  </a>
</p>

<p align="center">About 2.5 minutes: the founder and architecture walkthrough, from a single Hostinger server with PostgreSQL and sandboxed FFmpeg to the 5-agent stress test and the 23/23 blind pixel moderation check.</p>

## 2. Explore the live app

### **[Open live BeachHero -> beachhero.app](https://beachhero.app/)**

**Guided judge tour.** Stops 1 to 4 need no sign-in.

1. **Search and browse 59 Pacific surf beaches** ([`/`](https://beachhero.app/)). Try **Search beaches** with Hermosa, Nosara, Guanacaste, or Panama (for Punta Burica), toggle **Map** and **List**, and switch between English and Spanish (es-CR) in the header.
2. **Watch real published surf footage by beach and date** ([`/gallery`](https://beachhero.app/gallery?beach=playa-hermosa-osa-peninsula-r14207463&date=2026-12-09)). Browse the real surf photos published for Playa Hermosa on Dec 9, 2026, then open the [Nov 12, 2026 gallery](https://beachhero.app/gallery?beach=playa-hermosa-osa-peninsula-r14207463&date=2026-11-12) at the same beach to play and seek a real clip as a guest.
3. **Check live Beach activity across all 59 beaches** ([`/map`](https://beachhero.app/map?beach=playa-hermosa-osa-peninsula-r14207463)). Inspect the clustered surf spots, the **Surfing** and **Behind a camera** counts, the 12-hour Shaka highlights, and the one-tap **Find footage here** gallery links.
4. **View public photographer profiles and 30-day Capture activity** ([`/u/adrian`](https://beachhero.app/u/adrian) and [`/u/juiceofthejungle`](https://beachhero.app/u/juiceofthejungle)). Inspect **Lifetime Shakas**, **Pinned clips**, and the interactive 30-day **Capture activity** calendar, which counts published photos and clips.
5. **Review single-account sign-in and privacy** ([`/upload`](https://beachhero.app/upload) and [`/privacy`](https://beachhero.app/privacy)). One account, signed in with an emailed 8-character code, both downloads and publishes. Please do not upload test or non-surfing files to the live site. The privacy page explains retention in plain language, the 30-day backup window, the automated moderation check after publishing, and how a person can unhide a wrongly hidden capture.

## 3. How BeachHero works

```mermaid
flowchart LR
  V["Visitor browser<br/>English / es-CR"] -->|HTTPS| P["Reverse proxy<br/>(nginx)"]
  P --> A["Next.js 16 app<br/>Better Auth sign-in"]
  A -->|"one transaction per call:<br/>SET LOCAL ROLE anon / authenticated / beachhero_media_reader"| DB[("PostgreSQL 17<br/>RLS, column grants,<br/>SECURITY DEFINER functions")]
  A --> W["Publication worker<br/>Sharp + FFmpeg in Bubblewrap"]
  W --> O[("Private originals<br/>mode 0600")]
  W --> R[("Sanitized public renditions")]
  A -->|"every request re-checked in Postgres,<br/>HTTP range playback"| R
  T["systemd timers<br/>orphan sweep, 7-day draft cleanup,<br/>30-day expiry (dry run), disk alert"] --> DB
  M["Automated moderation every 15 min<br/>bhmoderator login: hide only"] -->|"operator_* functions"| DB
  H["Human moderator on /mod<br/>review and Unhide"] --> A
```

| Area | What it does |
| --- | --- |
| **One server** | A single Hostinger VPS runs everything: Next.js 16, PostgreSQL 17, Better Auth, and media files on local SSD. No Supabase and no third-party media service. |
| **Permissions in Postgres** | Every app call is one transaction that runs `SET LOCAL ROLE anon`, `authenticated` or `beachhero_media_reader` with the caller's claims, so row-level security and column grants decide. The app login owns nothing and never bypasses a policy. |
| **Two-file media isolation** | Each upload keeps a private original (mode 0600) and gets a sanitized public rendition built with Sharp and FFmpeg sandboxed by Bubblewrap. Viewers only ever receive the public rendition. |
| **Guardrails** | Per-account caps on drafts, storage and publish attempts, one upload at a time, a 20% free-disk reserve, 7-day draft cleanup, and published captures expiring 30 days after publication (currently in dry-run on production). |
| **Moderation** | Every 15 minutes an automated review checks newly published captures and can only hide them, through the least-privilege `bhmoderator` login (a member of `beachhero_operator_moderator`). A human moderator reviews and can Unhide on `/mod`. Signed-in viewers can report. |
| **Tests, zero skips** | 315 unit tests, 20 SQL policy suites, 118 integration tests, and 142 Playwright browser checks across 320 px to 1440 px, English and es-CR, 200% text zoom, and forced colors. All run on disposable local stacks with synthetic data. |

## 4. Run and verify locally

Needs Node 22 or 24, Docker, `psql`, `ffmpeg` and `ffprobe`. Every suite uses a disposable PostgreSQL container and synthetic data.

```sh
cd apps/web && npm ci
npm run typecheck && npm run lint
npm test                 # unit tests
npm run test:db          # SQL policy suites
npm run build && npm run test:integration
npm run test:browser     # Playwright, after a build
```

More detail: [Developer and operator guide](DEVELOPMENT.md) and [how the test suites run](apps/web/scripts/TESTING.md).

Follow us on Instagram [@beachheroapp](https://www.instagram.com/beachheroapp/).
