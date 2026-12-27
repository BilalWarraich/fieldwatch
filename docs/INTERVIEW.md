# Fieldwatch: interview guide

Questions this project lets you answer with real code, and where to point.

## "How do you keep tenants' data apart?"

Three layers, strongest first:

1. **Postgres row-level security.** Each request is one transaction that sets `app.org_id` with `set_config(..., true)`, and every tenant table has a policy `org_id = app_org_id()`. The API's database role doesn't own the tables and isn't a superuser, so the policies always apply. Code: `apps/api/migrations/001_init.sql`, `apps/api/src/db/db.service.ts`.
2. **Composite foreign keys.** `observations (org_id, site_id)` references `sites (org_id, id)`. A cross-tenant reference is a constraint violation, not a code review comment.
3. **Application checks.** The permission guard and service-level ownership rules.

Proof: `apps/api/test/tenancy.e2e-spec.ts` connects as the app role, sets org A, and tries to read org B's row and insert a row for org B. Both fail.

*Follow-ups to expect:* "What about connection pooling?" `SET LOCAL` semantics scope the setting to the transaction, so it can't leak across pooled connections. "What if you forget to set the context?" `app_org_id()` returns null and every policy matches nothing, so you get empty results, not someone else's. "Performance?" Policies are simple equality checks on an indexed column; every index leads with `org_id`.

## "Why re-read the role on every request? Isn't that what JWTs are for?"

A JWT is a cache with a 15-minute TTL. For an admin removing someone who's leaving the company, 15 minutes is too long. The guard does one primary-key lookup per request (`memberships (org_id, user_id)`). At much higher scale you'd cache it in Redis and invalidate on role change; the trade-off is explicit in `apps/api/src/auth/auth.guard.ts`.

## "Walk me through your refresh token design."

- Opaque random token, httpOnly cookie, path-scoped to `/api/auth`, SameSite=Lax, plus a required custom header on refresh (forces a CORS preflight).
- Stored as an HMAC, so a database leak doesn't hand out live sessions.
- Rotated on every use. Each token knows its family. If an already-rotated token comes back, someone copied it: revoke the family. (`apps/api/src/auth/tokens.service.ts`)
- The client single-flights refreshes, because two tabs or two parallel requests refreshing at once would look exactly like theft. (`apps/web/src/lib/api.ts`)

## "Two people edit the same record. What happens?"

Edits carry `If-Match: "<version>"`. The update is `... WHERE id = $1 AND version = $2`; zero rows means someone got there first, and the API returns `409` with the current record. The form shows the other person's change and lets you overwrite deliberately. Workflow moves use `SELECT ... FOR UPDATE` and validate the edge from the current state, so two concurrent drags produce one success and one clear `409`.

## "How does realtime work with more than one server?"

Socket.IO with the Redis adapter: an emit on replica 1 is published to Redis and delivered by every replica to its own sockets in the org's room. Compose runs two replicas behind nginx so you can see it. Events are emitted in an `afterCommit` hook, so a rolled-back transaction never produces an event. Presence is a Redis hash of connection counts per user.

*Weak spots to admit:* presence can go stale if a process dies hard (fix: heartbeats with TTL); sockets aren't re-authenticated when the access token expires (fix: server-side expiry timer or periodic re-auth).

## "How would you know it's broken in production?"

`/metrics` with route-templated latency histograms (cardinality-safe), DB latency, business counters, auth outcomes including `refresh_reuse_detected` (a spike there is a security signal), and live connections. Separate liveness and readiness probes. Structured logs with request ids and redacted credentials. A provisioned Grafana dashboard.

## "Why no ORM?"

The tenant context, composite keys, `FOR UPDATE`, generated `tsvector` columns and `SECURITY DEFINER` function are the interesting parts, and an ORM would hide them. With a team I'd consider a query builder like Kysely for types, keeping SQL visible.

## "What would you change at 100x?"

- Cache memberships in Redis with explicit invalidation.
- Move the per-org counter off the org row (a sequence per org, or accept gaps) to remove the create-path lock.
- Partition `audit_log` by month and ship it to cheaper storage.
- Paginate board columns independently; push dashboard aggregates into a materialised view refreshed on change.
- Put the realtime gateway in its own service so API deploys don't drop WebSockets.
- For the largest tenants, offer a dedicated database; RLS keeps the code identical either way.

## Numbers worth knowing from this repo

- 85 automated tests across four suites, 34 of them against real Postgres and Redis, plus 7 Playwright browser tests.
- 4 roles, 11 permissions, 6 workflow edges, all defined once in `packages/shared`.
