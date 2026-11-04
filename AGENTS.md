# BeachHero agent notes

Read this file, `docs/PRODUCT.md`, `docs/DESIGN.md`, `docs/WORKFLOW.md`, `docs/WEB_MVP_UX.md` (when working on product UX), and the **current** Linear issue acceptance criteria before implementing.

## Official sources (Beach Hero team)

| Resource | URL |
| --- | --- |
| GitHub | https://github.com/adrianshreds/BeachHero |
| Linear project | https://linear.app/achxvesprojects/project/beachhero-a4e0bfe8c8ce |
| Linear project (UI/UX redesign) | https://linear.app/achxvesprojects/project/beachhero-web-uiux-redesign-fca2fe902fa6 |
| Development order (web first) | https://linear.app/achxvesprojects/document/start-here-beachhero-web-app-first-a60dd595a40e |
| Product requirements | https://linear.app/achxvesprojects/document/beachhero-mvp-requirements-web-first-1f66498fbeba |
| Technical architecture | https://linear.app/achxvesprojects/document/beachhero-technical-architecture-web-first-fa07f8dd59ff |

Use issues from these two projects only (**HERO-xx**, Beach Hero team): the MVP project, and the **Web UI/UX Redesign** project (parent **HERO-23**, sub-issues HERO-29 … HERO-38). Redesign issues are presentation-only: auth, RLS, server-action authorization, SQL and select-string changes belong in the MVP project and need security review. Ignore deleted-team IDs in old PR titles. In the new team, **HERO-18** is photographer scoring — not the old web bootstrap (that was HERO-1/2).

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

## Batch development and review workflow

Read **`docs/BATCH_WORKFLOW.md`** before every development wave. Cursor implements **multiple related issues per wave**, in dependency order, with small reviewable PRs. Web and Supabase checks run in GitHub; `PR Gate` runs on every PR. ChatGPT reviews PRs directly through GitHub and merges approved PRs when the user authorizes; Linear tracks verified outcomes. Avoid stopping after each small independent task, but **never mix sensitive security changes with unrelated UI for an unattended merge**.

**Wave 1: HERO-6 → HERO-7 → HERO-8** (HERO-8 needs approved B logo asset). HERO-6 authentication and roles **always require explicit review before merge**. UI/docs-only updates may be batched after passing checks, while migrations/RLS/private-media/scoring and deployment remain human-reviewed. Do not autonomously merge security-sensitive changes or deploy hosted Supabase.

1. Read current Linear issues and their dependencies.
2. Start from clean/synced `main`, create issue-scoped branches and PRs.
3. Follow `docs/WEB_MVP_UX.md` for routes and user journeys.
4. Run the applicable tests locally and verify CI on the **final commit**.
5. Summarize wave PRs, decisions, checks and limitations; update Linear from verified merged progress.
6. Require approval for security-sensitive merges and all deployments.

## Boundaries

- No live attendance, private GPS trails, private match candidates in public UI, or auto-verified identity.
- Self-reported / media-discovery sessions are labeled clearly and do **not** auto-award SurfHero hours.
- “That’s me” requires independent photographer verification.
- Public client env: `NEXT_PUBLIC_*` only. Service-role secrets stay server-only.
- Do not commit secrets or real user/media/location evidence.
