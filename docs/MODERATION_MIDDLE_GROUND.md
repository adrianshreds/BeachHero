# HERO-19: grouped reports, stage one

Implemented app stage; full moderation/removal acceptance remains blocked.
Reports have a required reason and optional explanation using the existing
authenticated submit_media_report RPC. Submission never alters publication.

## Implemented

The moderator-only queue groups by (target_table, target_id), including legacy
non-media targets without merging their IDs into media. It scans reports with
an ascending immutable ID cursor before grouping, then pages 20 complete groups.
Short backend pages are followed until empty. A 10,000-row/101-read budget,
query failure or nonadvancing cursor returns an unavailable result, never
partial counts. This bounded app strategy needs a server aggregate at larger
scale. Concurrent inserts/triage are not a transactional snapshot; refresh is
explicit, and cursor pagination avoids offset shifts but cannot freeze new rows.

Detail deep links still accept a report ID, resolve its target, and show all
sibling reports in 20-report cursor pages. Per-report dismissal/status changes
use the unchanged atomic triage_moderation_report RPC. The existing
20261102150000 migration enforces moderator authority, locks the report, and
inserts a private moderation_actions record in the same transaction. Failure
does not imply success. No group-wide mutation or removal is inferred.

Moderators see available upload/capture metadata without Storage paths or
reporter identities. Public footage uses public_media_eligible and the existing
per-request /api/media/[id]/content proxy. Private moderator byte preview is
unavailable, with explicit guidance; no signed URL or new access authority is
introduced. Private audit shows the latest 100 entries for displayed reports,
explicitly labels truncation, and distinguishes errors from empty history.
Repeated triage forms now have distinct accessible label/input IDs.

Correction 1 distinguishes confirmed public, confirmed not-public, and failed
eligibility checks. Only confirmed public renders footage; RPC errors, transport
exceptions or unexpected results withhold it with truthful retry guidance.
Media-query failure also withholds metadata/preview without issuing an
eligibility RPC. Login return paths retain the report detail only for a complete
UUID, otherwise falling back to the queue. Audit test stubs now apply in()
membership and ordering; positive, foreign-target, cross-page and 101-to-100
truncation cases exercise the actual loader and rendered detail.

Atlas reported parent typecheck/integration/smoke/lint PASS on the initial
candidate. That parent evidence is distinct from correction checks here and
does not clear the independent review hold or runtime/lifecycle gates.

## Blocked backend dependencies — proposed contract, NOT implemented APIs

No accepted removal RPC or authoritative sanitized owner reason exists in the
inspected schema. moderation_actions.notes is internal free text, not an
uploader-safe removal reason. No owner-list reason is fabricated or derived
from reporter details. No enabled Remove button is shipped. Unpublish,
resolved, dismissed, and removed metadata are not proof that bytes are gone.

The next separately scoped backend contract must define:

- A moderator-only verified-violation removal operation (proposed name
  remove_media_for_verified_violation) accepting media ID, idempotency key,
  structured violation code, sanitized owner-facing reason and separate
  private verification/evidence notes. Exact SQL signature/lock order remain
  subject to effective-schema review; this app does not call it.
- A private immutable lifecycle audit with actor, target object/version,
  operation ID, verified violation, private notes, timestamps and outcome.
  A separate owner-scoped projection must expose only media ID, lifecycle
  status, sanitized reason and removal time, never reporter IDs/internal notes.
- Durable deletion/access-revocation state and retry semantics for the fresh
  immutable/delete-only architecture, including direct object/RPC accesses.
  A completed removal may be claimed only after required byte revocation is
  verified, with truthful in-progress/failure outcomes beforehand.
- Owner-initiated removal as a distinct ownership-authorized operation that
  requires no violation. It is not equivalent to owner unpublication.
- Authorized private moderator footage review without reusable signed URLs;
  target/object checks and bounded delivery must be independently reviewed.
- Abuse controls/rate limits/deduplication for reporting at the authoritative
  boundary. Existing authenticated eligibility remains; grouping is not an
  abuse-prevention or report-count removal policy.

No AI moderation, appeals, messaging, uploader predecision conversation, Shaka
policy or account/search redesign is included. No old held lifecycle design
is imported, and no lifecycle/legacy harness budget is reset.

## Verification boundaries

moderation-middle.test.mjs executes actual loaders/actions with offline stubs:
cross-fetch grouping, target-key separation, short pages, budget failure,
sibling pagination, moderator-before-client checks, public preview eligibility,
audit error handling, audited dismissal and optional report explanation.
It is registered in smoke and test:mvp-integration. Existing reliability and
security assertions are retained.

Ignored .mod-middle-* files preserve pre-edit sources, RED and command logs,
delta/full-union hashes. DB/Storage/Auth runtime, browser/mobile rendering,
real JWT enforcement, report eligibility deployment and deletion/revocation
acceptance are NOT RUN. The reporting eligibility migration has only prior
rollback evidence, not persistent installation. Next gate: Claude independent
source review, Atlas parent tests, then separately authorized backend design
and implementation against effective schema/lock invariants.
