# HERO-44: session/hour and SurfHero app retirement

Authored app containment for a fresh MVP launch. Session logging, hour
confirmation/eligibility and SurfHero rankings are no longer MVP features.
Historical data is retained; this wave does not export, separate, migrate or
delete database records. Protected AGENTS.md still needs coordinator alignment.
This supersedes HERO-43's manual-session portion, not its photo/video rules.

## App boundary

- Session list/new/detail and moderator session list/detail render unavailable
  without reading private history, parameters, profiles or the database.
- SurfHero and rankings index render unavailable without querying standings,
  winners, closures or archives. The ranking shell no longer promotes a board.
- All six exported actions retain their signatures and return a refusal before
  reading input or acquiring Auth/DB clients: create, update, draft deletion,
  confirmation, discovery linking and moderator eligibility review.
- Public/app/mod/onboarding promotions and loading-state history promises are
  removed. Report detail returns to reports, not the retired session queue.
- Parent Auth/role/proxy guards are unchanged. No one-account-type redesign or
  date-only search change was approved. Existing beach/date/time search,
  capture metadata, photo/video <=20s preflight, 50 MiB cap, bulk isolation,
  saved-ID retry, Drops, owner publication, reporting and moderation remain.
  No new Drop feature or permission expansion is introduced.

## Historical and direct-access boundaries

Unreferenced legacy session form/status/select helpers and SurfHero formatting/
query helpers remain in source for historical compatibility, with no active
route importing their data paths. Existing offline form/format/privacy tests
remain. Superseded positive navigation/action tests now require app retirement;
unaffected schema/privacy assertions remain.

App containment is NOT a database ACL or direct-RPC cutoff. Legacy
create_surf_session_from_discovery, link_discovery_to_surf_session,
correct_linked_discovery_session, confirm_surf_session and
review_surf_session_eligibility RPCs, direct surf_sessions writes/reads and
SurfHero public views require separate authorization and review. Existing
RLS/constraints/ownership rules are not changed or claimed sufficient for
retirement. Existing native/DB test aliases remain historical tools, not
authorized execution or launch acceptance. No legacy harness was run.

Fresh-launch history separation needs a separately approved export/retention
and endpoint-access plan before any database work. Do not infer permission to
erase data or loosen constraints from app retirement.

## Evidence and gates

session-retirement.test.mjs executes the actual six actions with hostile input
and seven actual page modules with forbidden data dependencies. All must refuse
or render unavailable without input inspection or data access. It is registered
in smoke and test:mvp-integration. Existing navigation tests render active
controls, preserve roles/Studio/report entrypoints, and reject retired links.

Ignored .hero44-* logs retain the original 90-path candidate, exact pre-edit
sources, RED failures, command results and full union/delta hashes. This is
offline source validation, not browser, real JWT, direct RPC or DB acceptance.
Next gate: independent Claude exact-candidate review, then Atlas-owned QA.
Authoritative actual-byte video verification and prior removal/browser holds
remain separate unresolved gates.
