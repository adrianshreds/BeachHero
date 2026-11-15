# BeachHero

BeachHero connects surfers and photographers through surf photo and video discovery. Session/hour tracking and SurfHero rankings are removed from the MVP (HERO-44).

## Official tracking

- **Linear (Beach Hero team):** https://linear.app/achxvesprojects/project/beachhero-a4e0bfe8c8ce
- **Start here (web first):** https://linear.app/achxvesprojects/document/start-here-beachhero-web-app-first-a60dd595a40e
- **Web MVP UX (HERO-4):** [`docs/WEB_MVP_UX.md`](docs/WEB_MVP_UX.md)

Native Expo geofencing (HERO-3 / HERO-11) is **canceled** under HERO-43. Session/hour tracking is retired from the MVP; photographer capture metadata remains manual.

## Status

| Item | State |
| --- | --- |
| `apps/web` Next.js foundation + CI | Done (HERO-1) |
| Public homepage / beaches / photographer entry | Done (HERO-2) |
| Web MVP UX journeys & routes | HERO-4 (`docs/WEB_MVP_UX.md`) |
| Supabase schema / RLS / storage | HERO-5 (`supabase/`, `docs/SUPABASE.md`) |
| Email-code auth UI | HERO-6 |
| `apps/mobile` | Historical prototype; geofencing canceled |

## Repository layout

| Path | Purpose |
| --- | --- |
| `apps/web` | Next.js + TypeScript web app |
| `apps/mobile` | Historical Expo prototype; outside active scope |
| `supabase/` | Postgres migrations, RLS, storage policies (HERO-5) |
| `docs/` | Product, UX, design, and workflow notes |

## Web local development

Requirements: Node.js 22+ and npm.

```bash
cd apps/web
cp .env.example .env.local
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

Public routes today: `/`, `/beaches`, `/beaches/[slug]`, `/photographers`. Full authenticated route map: `docs/WEB_MVP_UX.md`.

```bash
cd apps/web
npm run lint
npm run typecheck
npm run smoke
npm run build
```

## Environment variables

Copy root `.env.example` and/or `apps/web/.env.example` into ignored local files. Never commit real keys.

- **Public:** `NEXT_PUBLIC_SUPABASE_*`, `EXPO_PUBLIC_SUPABASE_*` (when mobile exists)
- **Server-only:** `SUPABASE_SERVICE_ROLE_KEY`

Schema/RLS: [`docs/SUPABASE.md`](docs/SUPABASE.md). Offline check: `node scripts/validate-supabase.mjs`.

## Design status

Functional / provisional UI only. Final screens await approved Figma (HERO-23). See `docs/DESIGN.md`.
