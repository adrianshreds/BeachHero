<p align="center">
  <img src="apps/web/public/coastal/beachhero-logo.png" alt="BeachHero" width="256">
</p>

# Find the wave someone captured

Photographers tag surf photos and clips of up to 20 seconds by beach and date across Costa Rica's Pacific coast. Surfers can then find and watch their own waves without knowing who filmed them or creating an account.

## 1. Watch the walkthrough

<!-- BEACHHERO_VIDEO_EMBED -->

<p align="center">
  <a href="https://adrianshreds.github.io/BeachHero/">
    <picture>
      <source srcset="docs/judges/video-poster.webp" type="image/webp">
      <img src="docs/judges/video-poster.svg" alt="Play the 2-minute BeachHero founder and architecture walkthrough" width="720">
    </picture>
  </a>
</p>

<p align="center">About 2 minutes (2:06): the founder and architecture walkthrough, from a single Hostinger server with PostgreSQL and sandboxed FFmpeg to the local 5-agent stress test and the 23/23 local-lab blind pixel moderation check.</p>

## 2. Explore the live app

### **[Open live BeachHero: beachhero.app](https://beachhero.app/)**

**Guided judge tour.** Stops 1 to 4 need no sign-in.

1. **[Search and browse 59 Pacific surf beaches on the home page](https://beachhero.app/)**. Try **Search beaches** with Hermosa, Nosara, Guanacaste, or Panama (for Punta Burica), toggle **Map** and **List**, and switch between English and Spanish (es-CR) in the header.
2. **[Watch real published surf footage by beach and date in the gallery](https://beachhero.app/gallery?beach=playa-hermosa-osa-peninsula-r14207463&date=2026-12-09)**. Browse the real surf photos published for Playa Hermosa on Dec 9, 2026, then open the [Playa Hermosa gallery for Nov 12, 2026](https://beachhero.app/gallery?beach=playa-hermosa-osa-peninsula-r14207463&date=2026-11-12) to play and seek a real clip as a guest.
3. **[Check live Beach activity across all 59 beaches on the map](https://beachhero.app/map?beach=playa-hermosa-osa-peninsula-r14207463)**. Inspect the clustered surf spots, the **Surfing** and **Behind a camera** counts, the 12-hour Shaka highlights, and the one-tap **Find footage here** gallery links.
4. **View public photographer profiles and 30-day Capture activity**: [profile of adrian](https://beachhero.app/u/adrian) and [profile of juiceofthejungle](https://beachhero.app/u/juiceofthejungle). Inspect **Lifetime Shakas**, **Pinned clips**, and the interactive 30-day **Capture activity** calendar, which counts published photos and clips.
5. **Review single-account sign-in and privacy**: [sign in to upload](https://beachhero.app/upload) and [privacy page](https://beachhero.app/privacy). One account, signed in with an emailed 8-character code, both downloads and publishes. Please do not upload test or non-surfing files to the live site. The privacy page explains retention in plain language, the 30-day backup window, the automated moderation check after publishing, and how a person can unhide a wrongly hidden capture.

## 3. How BeachHero works

```mermaid
flowchart LR
  V["Visitor browser<br/>English / es-CR"] -->|HTTPS| P["Reverse proxy<br/>(nginx)"]
  P --> A["Next.js 16 app<br/>Better Auth sign-in"]
  A -->|"one transaction per call:<br/>SET LOCAL ROLE anon / authenticated / beachhero_media_reader"| DB[("PostgreSQL 17<br/>RLS, column grants,<br/>SECURITY DEFINER functions")]
  A --> W["Publication step<br/>FFmpeg in Bubblewrap,<br/>Sharp restricted decoders"]
  W --> O[("Private originals<br/>mode 0600")]
  W --> R[("Sanitized public renditions")]
  A -->|"every request re-checked in Postgres,<br/>HTTP range playback"| R
  T["systemd timers<br/>orphan sweep, 7-day draft cleanup,<br/>30-day expiry (dry run), disk alert"] --> DB
  M["Automated moderation every 15 min<br/>restricted SSH: hide only<br/>bhmoderator: 7 operator_* fns, never deletes"] -->|"operator_* functions"| DB
  H["Human moderator on /mod<br/>review and Unhide"] --> A
```

| Area | What it does |
| --- | --- |
| **One server** | A single Hostinger VPS runs everything: Next.js 16, PostgreSQL 17, Better Auth, and media files on local SSD. No Supabase and no third-party media service. |
| **Permissions in Postgres** | Every app call is one transaction that runs `SET LOCAL ROLE anon`, `authenticated` or `beachhero_media_reader` with the caller's claims, so row-level security and column grants decide. The app login owns nothing and never bypasses a policy. |
| **Two-file media isolation** | Each upload keeps a private original (mode 0600) and gets a sanitized public rendition: clips re-encoded by FFmpeg inside a Bubblewrap sandbox and photos re-encoded by Sharp with only JPEG, PNG, and WebP decoders enabled (64-megapixel limit). Viewers only ever receive the public rendition. |
| **Guardrails** | Per-account caps on drafts, storage and publish attempts, one upload at a time, a 20% free-disk reserve, 7-day draft cleanup, and published captures expiring 30 days after publication (currently in dry-run on production). |
| **Moderation** | Every 15 minutes an automated review checks newly published captures and can only hide them: it runs through a restricted SSH command that accepts only list and hide. That command uses the `bhmoderator` database login, a member of `beachhero_operator_moderator`, which can call only the seven `operator_*` hide and unhide functions, has no table grants, cannot bypass row-level security, and none of those functions deletes media. A human moderator reviews and can Unhide on `/mod`. Signed-in viewers can report. |
| **Tests, zero skips** | 316 unit tests, 20 SQL policy suites, 118 integration tests, and 144 Playwright browser checks across 320 px to 1440 px, English and es-CR, 200% text zoom, and forced colors. All run on disposable local stacks with synthetic data. |

## 4. Run and verify locally

This section is optional and is meant for technical judges or developers who want to audit the code and run the automated test suites on their own machine. You do not need to run anything here to explore the live app in section 2.

Every test suite is self-contained and needs no cloud accounts, API keys, mail credentials, or access to `beachhero.app`: the scripts spin up a temporary PostgreSQL 17 database in Docker, create synthetic test accounts and sample media on local disk, use local stand-ins for email and Google Maps, and remove the container when finished.

**Prerequisites:** Node 22 or 24, Docker (running locally), `psql` (PostgreSQL client), `ffmpeg`, and `ffprobe`.

```sh
cd apps/web && npm ci
npm run typecheck && npm run lint
npm test
npm run test:db
npm run build && npm run test:integration
npm run test:browser
```

| Command | What it verifies |
| --- | --- |
| `cd apps/web && npm ci` | Installs the exact locked packages from `package-lock.json`. |
| `npm run typecheck && npm run lint` | Checks TypeScript types and code rules before anything runs. |
| `npm test` | Runs 316 fast unit tests (validation, sign-in codes, map math, media isolation rules) with no database needed. |
| `npm run test:db` | Boots a disposable PostgreSQL 17 container, applies all 49 migrations and role grants, and runs 20 SQL row-level security and permission suites. |
| `npm run build && npm run test:integration` | Builds the production Next.js app and runs 118 end-to-end API, database, upload, moderation, and storage tests against real local files. |
| `npm run test:browser` | Runs 144 Playwright Chromium checks across phone and desktop widths (320 px to 1440 px), English and Spanish (`es-CR`), 200% text zoom, and high-contrast forced colors. |

More detail: [Developer and operator guide](DEVELOPMENT.md) (local environment variables and server operations) and [how the test suites run](apps/web/scripts/TESTING.md) (what each suite covers).

Follow us on Instagram [@beachheroapp](https://www.instagram.com/beachheroapp/).
