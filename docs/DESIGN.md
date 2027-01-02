# Fieldwatch design notes

Why the system is built the way it is, what it costs, and what I'd change at a larger scale.

## Keeping tenants apart

There are three layers, strongest first:

1. **Postgres row-level security.** Each request runs in one transaction that sets `app.org_id` with `set_config(..., true)`, and every tenant table has a policy `org_id = app_org_id()`. The API's database role doesn't own the tables and isn't a superuser, so the policies always apply. See `apps/api/migrations/001_init.sql` and `apps/api/src/db/db.service.ts`.
2. **Composite foreign keys.** `observations (org_id, site_id)` references `sites (org_id, id)`, so a cross-tenant reference is a constraint violation rather than something code review has to catch.
3. **Application checks.** The permission guard and the ownership rules in each service.

`apps/api/test/tenancy.e2e-spec.ts` connects as the app role, sets org A, and tries to read org B's row and insert a row for org B. Both fail.

Connection pooling is safe because `set_config(..., true)` scopes the setting to the transaction. If the context is never set, `app_org_id()` is null and every policy matches nothing, so a bug returns empty results rather than another tenant's data. The policies are equality checks on `org_id`, and every index leads with it.

## Re-reading the role on every request

A JWT is effectively a cache with a 15-minute lifetime. When an admin removes someone who is leaving the company, 15 minutes is too long, so the guard does one primary-key lookup on `memberships (org_id, user_id)` per request (`apps/api/src/auth/auth.guard.ts`). At much higher traffic I'd cache memberships in Redis and invalidate on role change.

## Refresh tokens

- Opaque random token in an httpOnly cookie scoped to `/api/auth`, SameSite=Lax, plus a required custom header on refresh that forces a CORS preflight.
- Stored as an HMAC, so a database leak doesn't hand out live sessions.
- Rotated on every use. Each token belongs to a family; if an already-rotated token comes back, it was copied, and the whole family is revoked (`apps/api/src/auth/tokens.service.ts`).
- The web client sends one refresh at a time, because parallel refreshes would look exactly like theft (`apps/web/src/lib/api.ts`).

## Concurrent edits

Edits carry `If-Match: "<version>"`, and the update is `... WHERE id = $1 AND version = $2`. Zero rows means someone saved first, and the API returns `409` with the current record so the form can show the other change. Workflow moves use `SELECT ... FOR UPDATE` and validate the edge from the current state, so two people dragging the same card get one success and one clear `409`.

## Realtime across replicas

Socket.IO uses the Redis adapter: an emit on one replica is published to Redis and delivered by every replica to its sockets in the organisation's room. Compose runs two replicas behind nginx to exercise this. Events are emitted in an `afterCommit` hook, so a rolled-back transaction never produces an event.

Presence is a sorted set per organisation (`online:<org>`), one member per socket, scored with the time it expires. Each replica renews its own sockets every third of the TTL and sweeps expired entries, broadcasting when anything drops off. A replica that dies stops renewing, so its users disappear within the TTL. During a graceful shutdown the gateway skips presence writes for the same reason: the entries expire on their own (`apps/api/src/realtime/presence.ts`).

A socket is only as good as the token that opened it. The gateway reads the token's expiry at the handshake and closes the socket when it passes, after sending `session.expired`. The client refreshes its session and reconnects, and the handshake re-checks membership, so a revoked session can't keep a live connection.

## Observability

`/metrics` has latency histograms labelled by route template (so cardinality stays bounded), Postgres query latency, business counters, auth outcomes including `refresh_reuse_detected` (a spike there is a security signal) and live connection counts. Liveness and readiness are separate probes. Logs are structured JSON with request ids and redacted credentials, and Grafana is provisioned with a dashboard.

## No ORM

The tenant context, composite keys, `FOR UPDATE`, generated `tsvector` column and the `SECURITY DEFINER` invite lookup are the important parts, and an ORM would hide them. On a team I'd consider a typed query builder such as Kysely while keeping the SQL visible.

## Photos

I kept file bytes away from the API entirely. The browser asks for a signed POST form, uploads to storage directly, then tells the API it's done. The signature fixes the size range and the exact image type, so storage itself rejects a 50 MB video. The API still checks the stored object afterwards, because the declared type and size are just what the client said. Until that check passes the row stays `pending` and nobody else sees it. Storage is behind a small interface with an S3 driver and an in-memory one for tests, so the same code runs against SeaweedFS locally and S3 or R2 in production.

## At 100x scale

- Cache memberships in Redis with explicit invalidation.
- Move the per-org counter off the org row (a sequence per org, or accept gaps) to remove the lock on the create path.
- Partition `audit_log` by month and move old partitions to cheaper storage.
- Paginate board columns independently, and serve dashboard aggregates from a materialised view.
- Run the realtime gateway as its own service so API deploys don't drop WebSockets.
- Give the largest tenants a dedicated database; with RLS the application code stays the same.
