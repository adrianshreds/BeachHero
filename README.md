# BeachHero

BeachHero connects surfers and photographers through automatic surf tracking, local leaderboards, and personalized photo and video discovery.

## Repository layout

| Path | Purpose |
| --- | --- |
| `apps/web` | Next.js + TypeScript public web app (bootstrapped first) |
| `apps/mobile` | Planned Expo + React Native app for opt-in background geofencing |
| `supabase/` | Planned shared Postgres/Auth/Storage migrations and RLS |
| `packages/` | Optional shared types later — only when needed |
| `docs/` | Product, design, and workflow notes |

Background surf tracking requires the native app. The browser app is for public discovery and photographer/admin features, not a guaranteed always-running location client.

## Web local development

Requirements: Node.js 22+ and npm.

```bash
cd apps/web
cp .env.example .env.local
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

Public routes: `/`, `/beaches`, `/beaches/[slug]`, `/photographers`.

Useful checks:

```bash
cd apps/web
npm run lint
npm run typecheck
npm run smoke
npm run build
```


## Environment variables

Copy root `.env.example` and/or `apps/web/.env.example` into ignored local files (`.env`, `.env.local`). Never commit real keys.

- **Public (browser / Expo):** `NEXT_PUBLIC_SUPABASE_*`, `EXPO_PUBLIC_SUPABASE_*`
- **Server-only:** `SUPABASE_SERVICE_ROLE_KEY` — never prefix with `NEXT_PUBLIC_` or `EXPO_PUBLIC_`

Full schema and RLS land in HERO-20. Do not put live location or private media into public web pages.

## Design status

Functional / provisional UI only. Final screens await approved Figma redesign (HERO-36). See `docs/DESIGN.md`.

## Product tracking

Requirements and milestones live in [Linear](https://linear.app/achxvesprojects/project/beachhero-aa485660b16a).
