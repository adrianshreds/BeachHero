# BeachHero web (`apps/web`)

Next.js App Router + TypeScript public web app. Provisional UI only until Figma designs are approved (HERO-23).

## Routes

| Path | Purpose |
| --- | --- |
| `/` | Product homepage for surfers and photographers |
| `/beaches` | Supported surf-spot directory (sample data) |
| `/beaches/[slug]` | Spot detail + public gallery shell |
| `/photographers` | Photographer marketing entry → Studio sign-in |
| `/sign-in` | Email one-time code authentication |
| `/app` | Surfer home (manual sessions, footage, claims) |
| `/studio` | Photographer Surf Drops and uploads |
| `/rankings/surfhero` | Live SurfHero monthly rankings (approved hours) |

Sample beaches live in `src/data/beaches.ts` for public directory layout. Studio uploads and rankings use live Supabase public beaches.

## Accuracy notes (web MVP)

- Surf sessions are **manual / self-reported**, never GPS-verified on web.
- SurfHero hours require moderator eligibility approval.
- Private footage is not automatically accessible from beach/time overlap.
- Native geofencing remains deferred until real devices exist.

## Requirements

- Node.js 22+ (matches local Omarchy/Linux toolchain)
- npm

## Setup

```bash
cd apps/web
cp .env.example .env.local
# Fill public Supabase values when available. Leave blank for local shell work.
npm install
```

## Commands

```bash
npm run dev        # http://localhost:3000
npm run lint
npm run typecheck
npm run smoke
npm run build
npm start          # serve production build
```

### Verify before pushing

```bash
npm run verify     # lint, then typecheck, then smoke; stops at the first failure
```

`verify` takes about 30 seconds on a warm checkout. It needs no Supabase, no running app and no secrets.

It mirrors these PR Gate steps (`.github/workflows/pr-gate.yml`): **Web lint**, **Web typecheck** and **Web smoke tests**. It does not run:

- **Web production build** (`npm run build`, run it yourself for routing or config changes)
- **Supabase migration structure check** (`node scripts/validate-supabase.mjs` from the repo root)
- **Advisory review classification** (needs the PR base and head SHAs)
- **Checkout complete diff history** and **Set up Node.js** (CI setup; locally you need your own checkout and Node 22)
- **Install web dependencies** (`npm ci`, assumed already done)

These `test:*` scripts are not part of `verify` because they need a running local Supabase (`*.integration.mts`): `test:find-footage`, `test:invite-http`, `test:auth-otp`, `test:media-upload`, `test:surf-drop-lock`, `test:surf-sessions`, `test:surf-confirmation`, `test:surfhero-rankings`, `test:media-galleries`, `test:footage-matching`, `test:moderation-reports` and `test:surf-session-selects`.

`test:public-routes` and the HTTP half of `test:route-access` (`*.http.mts`) need a running app at `PUBLIC_ROUTES_BASE_URL` / `ROUTE_ACCESS_BASE_URL` and skip without it.
