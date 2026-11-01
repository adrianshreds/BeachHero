# BeachHero web (`apps/web`)

Next.js App Router + TypeScript public web app. Provisional UI only until Figma designs are approved (HERO-36). Product pages for landing, beach directory, and spots are HERO-37.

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
npm run build
npm start          # serve production build
```

## Boundaries

- Browser clients may only use `NEXT_PUBLIC_*` credentials.
- `SUPABASE_SERVICE_ROLE_KEY` is server-only and must never ship to the client.
- Do not render live user location, private visits, or private media match candidates here.
- Background geofencing belongs in `apps/mobile` (Expo), not this web app.
