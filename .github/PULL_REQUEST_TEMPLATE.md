## Linear issue(s) and development wave
<!-- Current Beach Hero team IDs; e.g. HERO-6, Wave 1. Link the issue(s). -->

## Change category (select one)
- [ ] Routine: docs, approved brand assets, or non-sensitive presentation-only UI
- [ ] Security-sensitive: auth, sessions, RLS, Storage, private media, claims, scoring, moderation, API, workflows, or deployment
- [ ] Mixed/unclear — treat as security-sensitive

## Dependencies
<!-- Which PR/issue must merge first? Avoid building security-sensitive code on an unmerged unrelated branch. -->

## What changed?
<!-- Brief summary of files, behavior, and visual changes -->

## Verification
- [ ] Local lint / typecheck / smoke / build where applicable
- [ ] GitHub PR Gate passed on final head SHA
- [ ] Supabase migrations + runtime role/negative RLS tests passed when database or Storage changed
- [ ] Checked access controls, private media, session permissions and scoring where applicable
- [ ] Screenshots or screen recordings for meaningful UI changes
- [ ] No credentials, real GPS evidence or private user/media data in this PR

## UI/UX status
- [ ] Functional/provisional UI only
- [ ] Matches user-approved Figma frames (provide link)
- [ ] No UI changes

## Security/privacy risk and follow-up
<!-- Distinguish review-required items from routine work. -->

**Merge policy:** Security-sensitive changes require explicit review and approval; never unattended auto-merge. Routine PRs may use squash auto-merge only after CI, a quick reviewer risk check, and repo-owner enablement. No hosted migration push or deployment without explicit approval. See `docs/BATCH_WORKFLOW.md`.
