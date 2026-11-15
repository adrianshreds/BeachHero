# BeachHero — Batched development and review workflow

## Current operating contract

The foreground coordinator releases explicit scoped stages in one assigned isolated worktree, one writer per checkout. Builder → independent exact-candidate Reviewer → QA → coordinator acceptance. CLOCK IN/OUT and blockers stay in the assigned Engineering group; handoff does not auto-release another worker. Preserve dirty work and complete candidate hashes, including inherited uncommitted sources.

Active product direction: capture/upload with beach-local metadata → moderated public beach/time discovery, plus optional consented and explicitly authorized private preview. HERO-44 removes session/hour tracking and SurfHero rankings from the MVP; historical records remain separate and untouched. **No identity claim/review/dispute or claim-based BeachHero scoring work remains in the roadmap.** Shakas are proposed recognition only, not implemented or replacement points. Reports/copyright/takedown, media ownership/credit and JWT claims are not removed.

The old Wave 4 HERO-17/18 dependency chain is superseded; do not “finish claims first.” Remaining retirement stages are exact-source review, separately scoped runtime/CI/alias migration and authorized historical disposition—not revival of legacy success fixtures. See [PRODUCT.md](./PRODUCT.md#retirement-status-and-remaining-gates) and [TESTING.md](./TESTING.md) for current status and unrun gates. CI/alias replacement is still pending.

### Delivery gates

1. Require task ID, owner, scope, acceptance, input/output contract and assigned branch/base/worktree. Read current criteria and repository guidance; explicit retirement supersedes old identity-success goals.
2. Freeze inherited hashes before edits. Run scoped offline tests, smoke, typecheck, lint and diff checks; preserve RED/failure/final evidence and full union manifest. Do not run build/services/DB/browser or old harnesses without explicit separate authority.
3. Hand off exact source identity for independent review and QA. A source PASS or successful model turn is not deployed/runtime product acceptance. Budgets and historical holds remain attached to their lineages.
4. No spending, production access, credentials, policy changes, shared-service resets, commits/pushes/merges, tracker edits or deploys without explicit task authority. DB/Storage work additionally requires endpoint/fixture/cleanup/failure scope. Current access/takedown holds remain; stale runtime bindings must not execute.

Native background GPS is canceled by HERO-43. Session/hour entry is retired by HERO-44; manual photographer capture metadata remains. Approved Figma work is separate; preserve established accessible mobile-first styles. Historical PRs/completion records below are provenance, not new permissions.

<details>
<summary>Original batch workflow and wave plan — superseded historical process</summary>

The former autonomous Cursor/ChatGPT workflow, Wave 1 handoff, claim-scoring roadmap and merge automation advice below are historical only. They do not override current scoped authority, review gates or retirement direction.

**Active for the new [Beach Hero Linear project](https://linear.app/achxvesprojects/project/beachhero-a4e0bfe8c8ce).** This workflow replaces the stop-after-every-issue habit, but does **not** authorize unreviewed changes to authentication, data permissions, uploads, ranking/scoring, moderation or production deployments.

## Roles and single source of truth

- **Cursor (local Omarchy/Linux):** implement a *wave* of related Linear issues, in dependency order; run local tests; commit/push feature branches and open PRs. Continue to the next **independent** task while waiting for review, but don't build dependent work on an unmerged, unstable branch. Don't mark issues Done based only on generated code.
- **GitHub:** run Web, Supabase and always-on PR Gate automated checks. Collect PR details and show a file-based **advisory** risk classification. GitHub's checks do not replace security review.
- **ChatGPT, via connected GitHub/Linear:** examine submitted PRs, report risks and required corrections, merge PRs through GitHub **when their risk level and the user's approval allow**, then update Linear. It cannot control the local Cursor GUI or silently monitor future PRs; send the wave's PR links when review is needed.
- **User:** approve the wave, sensitive design decisions and release/deployment; configure GitHub repository settings that integrations cannot change.

## Wave plan (web first)

| Wave | Issues | Outcome | Merge approach |
| --- | --- | --- | --- |
| 1 — Accounts and navigation | **HERO-6 → HERO-7 → HERO-8** | Email OTP, optional password in role-neutral settings, roles/onboarding, usable web shells; approved B logo **only if the official asset is supplied** | **HERO-6 security review is mandatory.** HERO-7 UI can be routine after tests if it does not modify auth/permissions. HERO-8 depends on approved artwork. |
| 2 — Photographer tools | **HERO-9 → HERO-10** | Private-first moderated individual upload, Surf Drops, desktop bulk uploads | Human security review for private media/Storage policies and upload authorization. |
| 3 — Surf sessions | **HERO-13 → HERO-12 → HERO-14** | Manual self-reported beach sessions, review/eligibility, SurfHero per-beach monthly approved hours | Human review for eligibility, anti-abuse and scoring logic. |
| 4 — Discovery and claims | **HERO-15 → HERO-16 → HERO-24 → HERO-17 → HERO-18** | Public/private media, referral flow, secure matching, independent claims, BeachHero photographer points | Human privacy/security review. |
| 5 — Quality and web pilot | **HERO-19 → HERO-20 → HERO-22 → HERO-21** | Moderation, E2E/security/accessibility, web deployment and consenting-adult pilot | Human review plus explicit deploy approval. |

**Deferred:** HERO-3 and HERO-11 (Expo/native background geofencing on real devices). **Later:** HERO-23 Figma polish when approved. Issue numbers are identifiers, not a reason to build out of dependency order.

## PR delivery contract

1. Start from current `main` after `git status` is clean and `git pull --ff-only origin main` succeeds.
2. Use **one reviewable PR per issue or tightly coupled change**. Several PRs may be produced in one Cursor session; label the wave in their PR titles. Don't combine security migrations and unrelated UI polish into an unreviewable mega-PR.
3. Each PR description must list current Linear issue(s), dependencies, changed files, tests and evidence, privacy impact, and any manual follow-up. Link screenshots for meaningful UI changes.
4. Run the local relevant checks (web lint/typecheck/smoke/build; Supabase reset + runtime RLS tests when SQL/Storage changes). CI checks must pass on the final head SHA.
5. **Routine candidates:** docs, non-sensitive presentation-only web changes and approved static brand assets. After checks and a quick review, these can be squash-merged in batches. *Only docs/static assets are automatically considered low-risk by the PR Gate heuristic*; a reviewer must classify UI behavior changes.
6. **Security-sensitive:** auth/OTP/password/session handling, permissions/RLS, personal surf sessions, private media/matching/claims, upload endpoints, moderation, scoring, GitHub workflows, secrets, migrations and deployments. **Never turn on unattended auto-merge** for these. ChatGPT reviews and reports required changes and can merge directly after explicit user approval.
7. After merging, synchronize `main`, update the task's Linear status, and let Cursor continue to the next unblocked work item.
8. Never force-push `main`, merge failing checks, bypass a denied permission test, publish private user info or run `supabase db push` against a hosted project without explicit approval.

## GitHub repository setup

The GitHub integration can write code/PRs and merge PRs, **but cannot currently update this repository's branch protection or global auto-merge setting**. A repository owner should visit [BeachHero repository settings](https://github.com/adrianshreds/BeachHero/settings):

- Under **General → Pull Requests**, enable **Allow auto-merge** *if available*. This alone will not auto-merge every PR; it allows opted-in PRs to be auto-merged when requirements are met.
- In **Rules → Rulesets** (or Branches), protect `main`, disallow force pushes/deletion, and require status check **`PR Gate / Repository checks + risk summary`** once it has appeared on a PR. Require the Supabase CI checks in addition when configuring context-dependent requirements; **path-filtered workflows can be absent on docs-only PRs and should not be made globally required** without adjustment.
- If you're the sole author/owner, avoid adding an impossible "one other person must approve" rule until you have a collaborator. A ChatGPT review comment does not count as an independent GitHub approval.
- Auto-merge should be opted into **only for a review-confirmed routine PR**. `gh pr merge --squash --auto` needs authenticated GitHub CLI and enabled repository settings; otherwise use connected GitHub merge action after approval.

The `PR Gate` file classification is advisory: it is **not** a semantic security analyzer. It cannot guarantee that a change is safe.

## Cursor wave handoff

> Follow `docs/BATCH_WORKFLOW.md` and our current Linear project. Start **Wave 1**, first read the acceptance criteria for HERO-6, HERO-7 and HERO-8. Check the repository and current branch, then implement HERO-6 in a dedicated PR first. Work ahead on unrelated accessible UI tasks without merging dependent security work early. Keep all auth, OTP, credential, RLS and role authorization work behind a mandatory human/ChatGPT review checkpoint. Create PRs for completed, tested issue-sized chunks, report links and test evidence in one concise **wave summary**, and only mark an issue Done once merged/accepted. No native Expo or hosted deploy. Ask for the official B logo asset before claiming HERO-8 complete.

## Definition of done for each issue

Acceptance criteria met, documented tests passed on final commit, appropriate privacy/security review completed, PR safely merged to `main`, follow-up recorded, Linear issue marked Done. Figma polish, phone geofencing and hosted Supabase deploy are separate future activities.

</details>
