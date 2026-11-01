# BeachHero Developer Workflow

1. Open the repository in Cursor.
2. Read the Cursor rules, `AGENTS.md`, and MVP product document.
3. Work from Linear acceptance criteria in small reviewed branches.
4. **Web first:** develop and verify `apps/web` (Next.js App Router + TypeScript) on Linux.
5. Prepare shared Supabase conventions early; implement schema/RLS via HERO-20 before relying on live data.
6. After the web foundation boots, initialize a minimal Expo React Native TypeScript app in `apps/mobile` for HERO-31 geofence proof of concept (prefer a physical Android device first).
7. Validate one-beach background geofencing on real Android and iOS phones. Use development builds for background location; do not assume Expo Go is enough.
8. Build uploads, matching, claims, and remaining backend features in small feature branches.
9. Apply the user's Figma redesign only after it is approved (HERO-36).

## Local web commands

```bash
cd apps/web
cp .env.example .env.local
npm install
npm run dev
npm run lint
npm run typecheck
npm run build
```

## Boundaries reminder

- Web ≠ always-on GPS client.
- Tracking is opt-in and private by default.
- Keep service-role secrets server-only.
