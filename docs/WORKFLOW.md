# BeachHero Developer Workflow (Web First)

1. Open the repository in Cursor on Omarchy/Linux.
2. Read `AGENTS.md`, Cursor rules, `docs/WEB_MVP_UX.md`, and the Linear issue (**Beach Hero** team).
3. Branch from latest `main`; keep PRs small.
4. **Done:** `apps/web` foundation and public beach pages (HERO-1 / HERO-2).
5. **Now:** After HERO-4 UX, implement HERO-5 Supabase schema/RLS (`docs/SUPABASE.md`), then HERO-6 email-code auth UI and HERO-7 screens.
6. Continue uploads, manual sessions, galleries, claims, rankings, moderation, and web pilot per Linear order.
7. **Defer** HERO-3 / HERO-11 (`apps/mobile`, native GPS) until physical devices exist.
8. Apply approved Figma redesign only via HERO-23.

## Local web commands

```bash
cd apps/web
cp .env.example .env.local
npm install
npm run dev
npm run lint
npm run typecheck
npm run smoke
npm run build
```

## Boundaries reminder

- Web ≠ always-on GPS client; sessions are self-reported until native ships.
- Tracking/matching is opt-in and private by default.
- Keep service-role secrets server-only.
- No nested Git repositories.
- Do not merge or deploy without review/approval.
