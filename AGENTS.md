# BeachHero agent notes

Read `docs/PRODUCT.md`, `docs/DESIGN.md`, `docs/WORKFLOW.md`, and the Linear issue acceptance criteria before implementing.

## Official naming

- **BeachHero** — product name and photographer title
- **SurfHero** — surfer title only

## Workspace layout

| Path | Status | Purpose |
| --- | --- | --- |
| `apps/web` | Active (HERO-18) | Next.js App Router public web + photographer/admin entry |
| `apps/mobile` | Planned (HERO-31 / Phase 0B) | Expo React Native for opt-in background geofencing |
| `supabase/` | Planned (HERO-20) | Migrations, RLS, edge functions |
| `packages/` | Optional later | Shared types only when duplication becomes real |

Do not create nested Git repositories. Keep work in this repo.

## Boundaries

- Web is for public discovery and photographer/admin flows, not always-on GPS.
- Background tracking requires the native app and explicit opt-in.
- Never publish real-time user location or private media match candidates.
- Public client env: `NEXT_PUBLIC_*` / `EXPO_PUBLIC_*` only.
- Server-only secrets (including Supabase service role) stay off clients.
- Provisional UI until user Figma designs are approved (HERO-36).
- Do not commit secrets or real user/media/location data. Do not deploy or merge without asking.
