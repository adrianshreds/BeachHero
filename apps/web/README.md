# BeachHero web (`apps/web`)

Next.js App Router + TypeScript public web app. Provisional UI only until Figma designs are approved (HERO-23).

## Routes (HERO-2)

| Path | Purpose |
| --- | --- |
| `/` | Product homepage for surfers and photographers |
| `/beaches` | Supported surf-spot directory (sample data) |
| `/beaches/[slug]` | Spot detail + public gallery placeholder |
| `/photographers` | Future dashboard / sign-in entry (auth not implemented) |

Sample beaches live in `src/data/beaches.ts`. Swap for secure Supabase public views after HERO-5.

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

## Boundaries

- Browser clients may only use `NEXT_PUBLIC_*` credentials.
- `SUPABASE_SERVICE_ROLE_KEY` is server-only and must never ship to the client.
- Do not render live user location, private visits, or private media match candidates here.
- Web sessions are manual/self-reported. Native Expo geofencing (`apps/mobile`, HERO-3/11) is deferred until devices exist.
- Authenticated route map: `docs/WEB_MVP_UX.md`.
