-- HERO-16 restore proof: the fence row of deploy/recovery/restore-proof.sh.
--
-- Before a database restore the operator stops and blocks every application writer, and then the capture
-- step commits one row here (a random session id and nonce) and records the final WAL position, the
-- cluster's system identifier and its timeline in a root-only file outside the database. The restored
-- cluster is accepted only if it reached that position on the recorded history AND contains this exact row,
-- so every deletion committed before the writers were blocked is included. A restored snapshot that never
-- had the row (an older backup, or a stale copy that went on writing on the same timeline) is refused, and
-- the app and the expiry job stay stopped.
--
-- Ids and times only; no personal data. Only the database owner (the superuser running the runbook) reads
-- or writes it: no application login has any privilege on it.
create table beachhero_private.restore_fences (
  session_id text primary key check (session_id ~ '^[0-9a-f]{32}$'),
  nonce text not null check (nonce ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  released_at timestamptz
);
alter table beachhero_private.restore_fences enable row level security;
revoke all on beachhero_private.restore_fences
  from public, anon, authenticated, beachhero_media_reader, beachhero_sweeper;
