# RLS role matrix (HERO-5)

Run against a local or staging database after migrations. Expected outcomes:

| Actor | Action | Expected |
| --- | --- | --- |
| `anon` | `select` public beaches | allow |
| `anon` | `select` another user's `surf_sessions` | deny |
| `anon` | `select` `footage_search_requests` | deny |
| `anon` | `select` approved public `media_assets` | allow |
| `anon` | `select` private `media_assets` | deny |
| surfer A | `select` own sessions / discovery requests | allow |
| surfer A | `select` surfer B sessions | deny |
| photographer P | `select` surfer discovery `approx_*` rows | deny |
| photographer P | `select` own private media | allow |
| surfer A | `select` private media without `visible_to_surfer` candidate | deny |
| surfer A | `select` private media with authorized candidate | allow row metadata (signed URL still server-minted) |
| photographer P | insert second BeachHero ledger row same surfer/beach/day | unique index / trigger no-op |
| any client | insert plaintext password column | N/A — column does not exist |

Automated offline coverage: `node scripts/validate-supabase.mjs` + `supabase/tests/rls_policy_contract.sql`.
