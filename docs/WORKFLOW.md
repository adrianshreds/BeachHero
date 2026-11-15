# BeachHero Developer Workflow (Web First)

## Current development order

1. Read assigned criteria, `AGENTS.md`, current [PRODUCT](./PRODUCT.md), [WEB_MVP_UX](./WEB_MVP_UX.md) and [BATCH_WORKFLOW](./BATCH_WORKFLOW.md). Use the explicit coordinator-assigned isolated branch/base/worktree; preserve inherited dirty work.
2. Active journey: capture/upload with beach-local metadata → moderated public discovery; optional private previews retain explicit authorization/live consent. Maintain account/security and reports/takedown safeguards. HERO-44 retires session/hour tracking and SurfHero from the app, while preserving historical data and existing role/security boundaries. Identity claims, verification, identity disputes and claim-derived BeachHero points are retired, not prerequisites.
3. For this lineage, app/SQL/UI retirement source is authored/reviewed; the DB migration is unexecuted and the candidate is unmerged/undeployed. Access/revocation/takedown holds and historical repair budgets remain. Full status is in [PRODUCT.md](./PRODUCT.md#retirement-status-and-remaining-gates).
4. Run applicable offline smoke/typecheck, scoped lint and diff checks. See [TESTING.md](./TESTING.md): legacy success aliases/CI still await migration; no service/reset/browser/old-harness execution follows from this guide.
5. Deliver exact diff, full union hashes and actual checks to independent review then QA; foreground coordinator alone accepts/releases next stages. Commit/push/merge/deploy/tracker work needs explicit authority.
6. Native HERO-3/11 background GPS is canceled by HERO-43; preserve historical records and enums. Approved HERO-23 redesign remains separate. Shakas are only proposed recognition, not implemented scoring.

```bash
# Existing dependencies, assigned apps/web checkout only
npm run smoke
npm run typecheck
```

<details>
<summary>Original workflow and completion notes — superseded historical record</summary>

Former “Next Wave 1,” claims build order, setup/start/build commands and automation permissions below are history, not current stage instructions. Checked/Done statements retain their original provenance, not new acceptance.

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

</details>
