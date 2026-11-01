# BeachHero Developer Workflow (Web First)

1. Open the repository in Cursor on Omarchy/Linux.
2. Read `AGENTS.md`, Cursor rules, `docs/WEB_MVP_UX.md`, and the Linear issue (**Beach Hero** team).
3. Branch from latest `main`; keep PRs small.
4. **Done:** `apps/web` foundation and public beach pages (HERO-1 / HERO-2).
5. **Done:** HERO-4 UX and HERO-5 Supabase schema/RLS merged to `main` (`docs/SUPABASE.md`). **Next: Wave 1** — HERO-6 email-code auth and role onboarding (mandatory security review), HERO-7 functional web navigation, HERO-8 approved branding (asset dependent).
6. Continue uploads, manual sessions, galleries, claims, rankings, moderation, and web pilot per Linear order.
7. **Defer** HERO-3 / HERO-11 (`apps/mobile`, native GPS) until physical devices exist.
8. Apply approved Figma redesign only via HERO-23.

## Batched development and review

Read [BATCH_WORKFLOW.md](BATCH_WORKFLOW.md) for the full wave plan, PR risk classes, GitHub checks and the human-reviewed merge/deployment policy. Cursor may complete several independent tasks and open multiple PRs in one session; dependent work must wait for its base PR to merge, or use explicitly documented stacked PRs. ChatGPT reviews PRs and can merge approved work through its connected GitHub account. GitHub Auto-merge is disabled until the repository owner enables it; do **not** assume an unattended merge happened. The `PR Gate` check always runs, while Web/Supabase jobs are path-filtered.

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
