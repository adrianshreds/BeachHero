# HERO-43: manual capture and short videos

> HERO-80 (stacked draft) moves the 20-second rule into the database for direct
> RPC and trusted-write paths too. See `docs/HERO80_TRUSTED_VIDEO_DURATION.md`.

Status: PARTIAL implementation; not runtime/product acceptance. Geofencing is
canceled, not waiting for phones or Mac/Xcode. Historical documentation and
database enums remain historical; protected AGENTS.md still needs coordinator
alignment with this direction.

## Manual entry

Reuse the existing mobile-first session form: beach, date, start/end local time.
Existing timezone, overnight/DST checks, offline guards, and input retention stay
in place. Entries are self-reported, not GPS verified. They do not automatically
award SurfHero credit or expose public live attendance. No session is required
to browse published media. Photographer capture beach/date/time is entered
manually; it is separate from upload time. Existing Surf Drop capture locks
remain unchanged.

## Implemented local video preflight

Both single and bulk uploads use uploadPrivateMediaFile. After MIME/50 MiB
validation, before reservation or Storage upload, video files are inspected via
a local object URL and the browser video metadata decoder. Positive finite
duration at most 20 seconds is accepted, including exactly 20. Longer clips must
be trimmed by the photographer before upload; no transcoding or automatic trim
is performed. Unreadable, zero, unknown, nonfinite, and timed-out metadata fail
closed locally. The object URL and media source are released after completion.
The preflight never plays the video, sends bytes, or trusts a File.duration field.

Photos skip decoding. Bulk concurrency remains two, with failures isolated per
file. Completed uploads and saved-ID publication retries are unchanged; retries
only publish the existing saved ID and do not decode/reupload it. Publication
remains explicit and default off; reports do not remove media.

## Blocking authoritative verification gap

Browser metadata is untrusted and cannot establish actual-media compliance.
No authoritative verifier is implemented in this wave, and no migration is
added or applied. Do not deploy this as enforcement of the 20-second policy.

Source trace:

- app/actions/studio.ts prepares owner-scoped reservations and calls
  finalize_media_upload; it does not inspect video bytes.
- 20261101172800_media_finalize_enforcement.sql grants authenticated callers
  finalize_media_upload. It checks owner/role, private path, and Storage object
  size/MIME, then sets ready and explicitly clears duration_seconds.
- 20261101173000_media_ready_provenance_lock.sql blocks ordinary client
  ready/provenance updates, but the authorized finalize RPC remains callable.
- 20261111140000_owner_publication.sql checks owner, ready state, linked capture
  metadata, and the current object's size/MIME; public_media_eligible and
  publish_owned_media do not require verified video duration.

Thus a modified authenticated client can bypass the browser preflight by using
the existing reservation/Storage/finalize/publication path. Supplying a forged
duration does not solve this: finalize clears the field, and neither it nor
publication verifies bytes. This is a source finding, not an executed DB exploit.
No new bypass, relaxed guard, or retroactive deletion is introduced.

The installed package manifests provide no server media parser, and there is
no existing Supabase function verifier to reuse. Adding an invented parser or
new service is outside this bounded offline wave.

Next separately authorized design/implementation gate: select a maintained
actual-byte parser in an approved runtime; parse the exact private Storage
object with bounded resources; bind trusted positive finite duration <=20 to
its immutable version/hash. A server-owned verification record must be required
atomically by finalize and publication/public eligibility for new videos.
Unverified/changed/unreadable objects must not become ready/public. Clients must
not write verification records. Photos, existing media, ownership, explicit
publication and retry identity need migration compatibility tests. Enforce the
same rule on direct authenticated RPC and raw-update paths, not just web actions.

## Offline evidence and remaining gates

Correction 1 tightens the 20.001-second regression to require the complete trim
guidance, not a regex that also accepts an unreadable-duration error. A scratch
mutation substitutes the unreadable message for that over-limit branch; the
focused suite must reject it. Unreadable feedback now distinguishes possible
browser encoding incompatibility from damaged/missing metadata and does not
promise MP4/MOV codec acceptance. Existing combined pending states are described
as checking then uploading if valid; ordinary retry says to check the file.
Saved-ID publication retry wording and behavior remain unchanged.

Atlas reports independent Claude partial-source PASS for the initial candidate,
with release HOLD for the missing authoritative byte verifier. This correction
requires independent review; it does not clear that release hold.

video-duration.test.mjs executes the imported production upload pipeline and
queue with synthetic browser decoding and stubbed action/Storage boundaries.
It covers exactly20/over20, invalid duration, unreadable/timeout, spoofed File
metadata, photo/size behavior, saved-ID retry and mixed bulk isolation. It is
registered in smoke and test:mvp-integration. It is not an actual media decoder,
JWT/RLS, browser, or direct-RPC acceptance test.

Before release, independent Claude source review and a separately authorized
backend verifier design are required. Then test synthetic actual MP4/MOV bytes
(20s, just over, corrupt, forged container metadata, unsupported codecs), direct
RPC/raw updates, object substitution, publication retries and photo compatibility.
Browser accessibility/mobile decoding and backend/Storage acceptance are NOT RUN
here. Existing browser harness and removal-design holds remain held.
