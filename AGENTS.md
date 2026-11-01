# BeachHero agent notes

Read this file, `docs/PRODUCT.md`, `docs/DESIGN.md`, `docs/WORKFLOW.md`, `docs/WEB_MVP_UX.md` (when working on product UX), and the **current** Linear issue acceptance criteria before implementing.

## Official sources (Beach Hero team)

| Resource | URL |
| --- | --- |
| GitHub | https://github.com/adrianshreds/BeachHero |
| Linear project | https://linear.app/achxvesprojects/project/beachhero-a4e0bfe8c8ce |
| Development order (web first) | https://linear.app/achxvesprojects/document/start-here-beachhero-web-app-first-a60dd595a40e |
| Product requirements | https://linear.app/achxvesprojects/document/beachhero-mvp-requirements-web-first-1f66498fbeba |
| Technical architecture | https://linear.app/achxvesprojects/document/beachhero-technical-architecture-web-first-fa07f8dd59ff |

Use issues from this project only (**HERO-1 … HERO-24+**). Ignore deleted-team IDs in old PR titles. In the new team, **HERO-18** is photographer scoring — not the old web bootstrap (that was HERO-1/2).

## Strategy — web MVP first

- Build a complete **Next.js** web app now.
- **Do not implement HERO-3 or HERO-11** (native Expo geofencing) until physical test devices exist.
- Browser users **manually** log surf sessions; the web app must not claim background GPS.
- Preserve existing `apps/web` public pages from HERO-1 / HERO-2.

## Official naming

- **BeachHero** — product name and photographer title / monthly photographer ranking
- **SurfHero** — surfer title / per-beach monthly surfer ranking

## Workspace layout

| Path | Status | Purpose |
| --- | --- | --- |
| `apps/web` | Active | Next.js App Router public + upcoming authenticated MVP |
| `docs/WEB_MVP_UX.md` | HERO-4 | Screen inventory, journeys, routes, permissions |
| `apps/mobile` | Deferred | Expo PoC later (HERO-3) |
| `supabase/` | Active (HERO-5) | Migrations, RLS, storage policies — see `docs/SUPABASE.md` |
| `packages/` | Optional later | Shared types when needed |

Do not create nested Git repositories.

## Stack

- Web: Next.js + React + TypeScript (`apps/web`)
- Auth (HERO-6): Supabase Auth — **email one-time code** by default; optional password only in Settings
- Backend: Supabase Auth, PostgreSQL + RLS, Storage
- Native later: React Native + Expo
- Design: provisional UI now; approved Figma in HERO-23; official B logo in HERO-8

## Workflow

1. Read the Linear issue for the Beach Hero team.
2. Branch from latest `main`; small PRs.
3. Follow `docs/WEB_MVP_UX.md` for routes and journeys.
4. Run lint / typecheck / tests / builds that apply.
5. Summarize changes and limitations; update Linear from verified progress.
6. Do not merge or deploy without approval.

## Boundaries

- No live attendance, private GPS trails, private match candidates in public UI, or auto-verified identity.
- Self-reported / media-discovery sessions are labeled clearly and do **not** auto-award SurfHero hours.
- “That’s me” requires independent photographer verification.
- Public client env: `NEXT_PUBLIC_*` only. Service-role secrets stay server-only.
- Do not commit secrets or real user/media/location evidence.
