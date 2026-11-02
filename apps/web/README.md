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
