# BeachHero (scaled-back MVP)

Photographers publish surf photos and short clips once, tagged with a beach and a date.
Anyone can browse a beach/date gallery, open a photo or play and seek a clip.
Signed-in viewers can report media, and moderators can hide it. Only the owner can change or delete their own media.

This branch replaces the earlier, larger app. That work is preserved in git history and in the
`BeachHero-Legacy` backup repository. Out of scope here: GPS, sessions, hour tracking, ranks,
identity claims and matching.

## Scope (Linear TES-1 to TES-4)

| Issue | What it covers | Where |
| --- | --- | --- |
| TES-1 | Photographer signs in, uploads a photo (JPEG/PNG/WebP) or clip (MP4/WebM/MOV, at most 60 s, 50 MB) with a beach and date, and publishes it once | `/login`, `/upload`, `publish_media()` |
| TES-2 | Anonymous gallery by beach and date, detail page, clip playback with seeking (HTTP range) | `/`, `/gallery`, `/media/[id]`, `/api/media/[id]` |
| TES-3 | Report (signed-in, once per viewer), moderator hide with a reason, audit log, owner-only edit/delete | `/media/[id]`, `/mod`, `hide_media()`, `dismiss_report()` |
| TES-4 | End-to-end journey check | `apps/web/scripts/mvp.integration.mts` in CI |

## Layout

- `supabase/migrations/20261202000000_scaled_back_mvp.sql`: tables, RLS, column grants, RPCs, the private `media` bucket and its Storage policies.
- `supabase/tests/scaled_back_mvp.sql`: transactional policy tests (run with `psql -v ON_ERROR_STOP=1`).
- `apps/web`: Next.js 16 App Router app using `@supabase/ssr`. It uses only the publishable/anon key, so every read and write is checked by RLS and Storage policies. No service-role key in the app.

## Run locally

```bash
supabase start            # needs Docker
supabase db reset         # applies the migration and seed
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/scaled_back_mvp.sql

cd apps/web
cp .env.example .env.local   # fill in API URL and anon/publishable key from `supabase status`
npm ci
npm run dev                  # http://127.0.0.1:3000
```

Checks: `npm run lint`, `npm run typecheck`, `npm test` (offline unit tests), `npm run build`.
The live lifecycle test needs a running local Supabase and, for the HTTP part, a running app:

```bash
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key> \
SUPABASE_SERVICE_ROLE_KEY=<service role key, test setup only> \
APP_URL=http://127.0.0.1:3000 \
npm run test:integration
```

It creates synthetic users and random bytes, and deletes them afterwards.

## Making a moderator

There is no self-service moderator role. Grant it in SQL as the database owner:

```sql
update public.profiles set is_moderator = true where id = '<auth user id>';
```

## Known limits

- The media route streams through the app and buffers the whole object (up to 50 MB) before slicing a range.
- Clip length (60 s) is checked in the browser only. Size and type are also enforced by the bucket.
- A signed Storage URL the owner made before a hide keeps working until it expires. The app itself never hands out signed URLs.
- Signed-in users can read `owner_id` on published media. Anonymous visitors cannot.
- Not deployed. The migration has not been applied to a hosted Supabase project.
