# Owner-publication report eligibility (HERO-19 slice)

The forward migration `20261112100000_owner_publication_report_eligibility.sql`
replaces only the public branch of `submit_media_report` with
`public_media_eligible(m.id)`. The signature, security-definer context, grants,
authentication, reason/details normalization, errors, owner/moderator/private
exceptions and report insertion remain unchanged. CREATE OR REPLACE retains
existing ownership, ACL and function comment. The server caller is unchanged.
Repeated calls still create separate open reports; this slice adds no rate limit
or idempotency mechanism. Existing triage/audit behavior is untouched.

Reports alone do not remove or unpublish footage. Only verified policy violations
justify moderator takedown. This slice changes no takedown or Storage lifecycle
behavior and does not complete HERO-19 or release any existing hold.

Run the focused **offline source-contract checks** from the repository root:

```sh
node --test scripts/report-eligibility.test.mjs
```

The source checks compare the complete effective function against the historical
function with exactly the allowed substitution. They are not a SQL interpreter
or engine proof. Before the migration existed, the first two checks failed.

`supabase/tests/owner_publication_reports.sql` is a rollback-only SQL fixture for Atlas.
The prior parent-owned run failed at the false anon-EXECUTE assertion before
report assertions; selected projections were restored and its owned session
was absent. This corrected fixture is **not yet executed**. It requires an explicitly admitted disposable
Postgres/Supabase target with all migrations installed and a postgres session.
Use psql with `-X --no-password -v ON_ERROR_STOP=1` and the admitted target.
The parent harness must assemble one session and one outer rollback transaction:

1. Outer `BEGIN`.
2. Execute `supabase/tests/owner_publication_reports_acl_before.sql` to snapshot
   the existing function OID, owner, raw ACL (including NULL), and effective
   anon/authenticated EXECUTE privileges into a transaction-local setting.
3. Execute the unchanged report migration body, omitting its BEGIN/COMMIT wrapper.
4. Execute the report fixture body, omitting its BEGIN but retaining its ROLLBACK.

The fixture fails closed without the pre-migration snapshot and compares it both
before synthetic setup and after all reporting assertions. Do not reuse the old
parent assembly unchanged: it lacked this snapshot prelude. No harness or real
SQL execution is performed by the builder.
Do not run it through an existing shared-service harness. It refuses occupied
synthetic IDs/paths, creates its own beach/users/media/consent/candidate/receipts,
and performs no existing-row cleanup. Successful execution ends in ROLLBACK;
on SQL failure, ON_ERROR_STOP and connection closure abort the transaction.

The fixture calls the actual RPC as an authenticated nonowner for published
pending footage, legacy approved footage and authorized private footage. It
checks anonymous and unrelated-private/withdrawn/removed denials, missing targets,
blank reasons/details, truncation and repeated calls, owner/moderator exceptions,
and complete media/publication row preservation. Positive controls establish
public eligibility, anonymous discovery, private authorization and persisted
report rows. Synthetic Storage metadata and receipts are setup only, not physical
object delivery or publication-lifecycle validation. Independent review and real
rollback database execution remain required; no CI/runtime registration is added
by this scoped offline task.

The historical `REVOKE ... FROM PUBLIC` removes the PUBLIC grant only; explicit
role grants, including grants installed by default privileges when a function
was created, may remain. No repository default-ACL declaration was found for
this function. The parent observed explicit anon/authenticated/service_role
EXECUTE grants already present; CREATE OR REPLACE preserves that existing ACL.
The previous failure does not demonstrate an ACL change by the report migration.

Anonymous reporting must still fail: when anon can execute, require SQLSTATE
P0001 with exactly `authentication required`; when it cannot execute, require
`insufficient_privilege`. Unexpected exceptions and successful report creation
fail the fixture. Positive authenticated cases, exact report counts and
media/publication preservation remain required. Offline source guards cover the
false ACL assumption and exact exception branches; they are not engine proof.
