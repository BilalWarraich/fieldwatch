# Fieldwatch

[![CI](https://github.com/BilalWarraich/fieldwatch/actions/workflows/ci.yml/badge.svg)](https://github.com/BilalWarraich/fieldwatch/actions/workflows/ci.yml)

**A multi-tenant SaaS for safety observations and corrective actions.** Field inspectors report hazards from site, supervisors assign and verify fixes, and everyone in the organisation watches the board update live.

It's a full-stack TypeScript monorepo: a NestJS API on Postgres and Redis, a React app, shared domain rules, and a Docker Compose stack with Prometheus and Grafana. The interesting parts are the ones that are easy to get wrong in real SaaS products: **tenant isolation enforced by the database**, **role and ownership rules shared by the API and UI**, **refresh-token rotation with theft detection**, **optimistic concurrency**, and **realtime fan-out across replicas**.

![Dashboard](docs/screenshots/dashboard.png)

| Live corrective-action board | Observation workflow and activity |
| --- | --- |
| ![Board](docs/screenshots/board.png) | ![Observation](docs/screenshots/observation.png) |

> These screenshots are captured automatically from the seeded demo by the Playwright browser tests (the `Update screenshots` workflow uploads them as an artifact).

## Try it

```bash
./scripts/dev-secrets.sh   # writes .env with random local secrets; nothing secret is committed
docker compose up --build
```

Then open <http://localhost:8080> and pick a demo account on the sign-in page. Every demo password is `fieldwatch-demo`.

| Account | Role | Try this |
| --- | --- | --- |
| `sara@harborpoint.test` | Owner, and admin of a second org | Switch organisation in the sidebar; data changes completely |
| `omar@harborpoint.test` | Admin | Assign, verify and close work; invite people |
| `lina@harborpoint.test` | Inspector | Report a hazard; only your own items are draggable |
| `client@harborpoint.test` | Viewer | Read-only everything |

Open two browsers as different people and report something in one. It appears on the other's board within a second, with a toast. Compose runs **two API replicas** behind nginx, so that event usually crosses instances through Redis.

Grafana is at <http://localhost:3001> (dashboard: *Fieldwatch API*), Prometheus at <http://localhost:9090>.

## Features

- **Organisations and roles.** Sign up to create an organisation as its owner. Invite people as admin, inspector or viewer with a single-use, expiring link. One account can belong to several organisations and switch between them.
- **Observations.** Unsafe acts, unsafe conditions, near misses and positive observations, filed against a site, with severity, a per-org reference (`OBS-42`) and a due date that defaults from severity (critical: 24 h, low: 30 days).
- **Corrective-action workflow.** Open → In progress → Resolved → Closed, with rework and reopen paths. Who may take each step depends on role *and* relationship to the record: the assignee resolves, a manager verifies and closes.
- **Kanban board** with drag and drop. While you drag, only the columns you're allowed to drop into light up, and the move is applied optimistically and rolled back if the server says no.
- **Live updates and presence** over Socket.IO: new reports, moves, reassignments and comments arrive without a reload, and the sidebar shows who's online.
- **Dashboard**: open work, overdue, open critical, mean time to resolve, a 14-day reported-vs-resolved chart, severity mix and open work by site.
- **Notifications** when someone assigns you work or mentions you (`@Lina Qureshi`) in a comment, delivered live to your tabs only, with an unread badge.
- **CSV export** of the filtered list, streamed in batches from one consistent snapshot, with spreadsheet-formula injection defused.
- **Photo attachments** on observations. Browsers upload straight to S3-compatible storage with a short-lived signed form that fixes the size limit and image type; the API only signs, then checks the stored object before showing it.
- **Password reset** by emailed single-use link that expires in an hour and signs the account out everywhere. Emails go through a transactional outbox table.
- **Audit log** of every change, append-only at the database level.
- **Search** by full text or by reference (`OBS-12`), filters, and cursor pagination.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    SPA["React SPA<br/>TanStack Query"]
  end
  SPA -- "HTTPS /api" --> NGX["nginx<br/>static + reverse proxy"]
  SPA -- "WebSocket /socket.io" --> NGX
  NGX --> API1["API replica 1<br/>NestJS"]
  NGX --> API2["API replica 2<br/>NestJS"]
  API1 & API2 -- "one transaction per request<br/>SET LOCAL app.org_id" --> PG[("Postgres 16<br/>row-level security")]
  API1 & API2 <-- "Socket.IO adapter pub/sub<br/>presence, rate limits" --> R[("Redis")]
  SPA -- "signed upload / download" --> S3[("S3-compatible storage<br/>SeaweedFS locally")]
  API1 & API2 -- "sign, verify, delete" --> S3
  PROM["Prometheus"] -- "scrapes /metrics<br/>(DNS discovery)" --> API1 & API2
  GRAF["Grafana"] --> PROM
```

```
packages/shared   Roles, permission matrix, workflow state machine, zod schemas, API types
apps/api          NestJS API, SQL migrations, seed, Jest unit + integration tests
apps/web          React 19 + Vite + Tailwind, Vitest component tests, Playwright e2e
deploy/           nginx, SeaweedFS, Prometheus and Grafana provisioning
```

The **shared package** is the contract. The API validates request bodies with the same zod schemas the forms use, and both sides import one permission matrix and one workflow definition. The UI uses them to decide what to show; the API uses them to decide what to allow.

## Design decisions

### Tenant isolation lives in Postgres, not only in `WHERE` clauses

The most expensive bug a multi-tenant product can have is one customer seeing another's data. Filtering by `org_id` in every query works until one query forgets. Here every request runs in a transaction that starts with `set_config('app.org_id', $1, true)`, and [row-level security policies](apps/api/migrations/001_init.sql) compare each row with that setting. The observation list query has **no tenant filter at all**: the database applies it.

A few details make this hold up:

- The API connects as a **non-superuser role that doesn't own the tables**, so RLS always applies. The [migrator](apps/api/src/db/migrate.ts) creates that role and grants exactly what it needs.
- `set_config(..., true)` is transaction-local, so a pooled connection can't carry one tenant's context into the next request.
- **Composite foreign keys** (`(org_id, site_id) → sites(org_id, id)`) make it impossible to reference another org's site or assignee, even from buggy code.
- Another org's record returns **404, not 403**, so ids can't be probed.
- Accepting an invite has to look up a token before the org is known. Instead of loosening a policy, one narrow `SECURITY DEFINER` function returns a single row for an exact hash.

The [tenancy tests](apps/api/test/tenancy.e2e-spec.ts) attack this through the API and through raw SQL as the app role.

### Authorisation is role-based *and* relationship-based

Roles (owner, admin, inspector, viewer) map to permissions in [one table](packages/shared/src/roles.ts). Some rules need more than a role: an inspector can edit what they reported or own, but not a colleague's item; anyone can resolve work assigned to them, but only a manager can close it. The [workflow](packages/shared/src/workflow.ts) expresses each transition as data (`resolved → closed: [manager]`), and the same function drives the API check, the buttons on the detail page and the drop targets on the board.

The guard **re-reads the role from the database on every request** instead of trusting the JWT. A demotion or removal takes effect on the next request, not 15 minutes later when the token expires. It costs one primary-key lookup.

### Sessions: short access tokens, rotating refresh tokens

- Access tokens are 15-minute JWTs (HS256, issuer and audience checked, `alg` pinned) held **only in memory** in the browser, never in localStorage.
- Refresh tokens are random, stored as an **HMAC hash**, and sent in an **httpOnly, SameSite=Lax cookie** scoped to `/api/auth`. The refresh endpoint also requires a custom header, which forces a CORS preflight that other sites can't pass.
- Every refresh **rotates** the token. Presenting one that was already used means it was copied, so the **whole token family is revoked** and both the thief and the victim must sign in again.
- The web client makes concurrent 401s share **one** refresh call; two parallel refreshes would trip the reuse detector. There's a [test for that](apps/web/src/lib/api.test.ts).
- Passwords use **argon2id**. Unknown emails still run a hash verification, so response time doesn't reveal which accounts exist. Login is **rate-limited in Redis**, so the limit holds across replicas.

### Optimistic concurrency instead of last-write-wins

Each observation has a `version`. Edits must send `If-Match` (missing: `428`); a stale version gets `409` with the current record, and the edit form shows what changed and lets you decide. Workflow moves lock the row (`FOR UPDATE`) and validate the edge from the *current* status, so two people dragging the same card can't both win; the loser's card snaps back with an explanation.

### Realtime that survives more than one server

Socket.IO authenticates the handshake with the same JWT, then joins the socket to its organisation's room. The **Redis adapter** fans events out across replicas, and presence counts live in a Redis hash for the same reason. Events are emitted only **after the transaction commits**, so clients never see a change that was rolled back. Removing a member disconnects their sockets immediately, and every socket is closed when the access token that opened it expires; the client refreshes its session and reconnects, which re-checks membership.

Presence is a sorted set per organisation scored by expiry time. Each replica renews its own sockets on a heartbeat, so if a replica crashes, its users drop off the "online" list within the TTL instead of appearing online forever. The client uses the WebSocket transport only, so the load balancer needs no sticky sessions.

The client patches the React Query cache from event payloads where it can and invalidates aggregate views (dashboard counts) where it can't.

### Observability built in

`/metrics` exposes Prometheus metrics: HTTP latency histograms labelled by **route template** (`/api/observations/:id`, never the raw URL, which would create a time series per record), Postgres query latency, business counters (observations by severity, transitions, auth outcomes including refresh-token reuse) and live connections. `/healthz` and `/readyz` separate liveness from readiness. Logs are structured JSON with request ids and redacted auth headers. Grafana is provisioned with a [dashboard](deploy/grafana/dashboards/fieldwatch.json).

### Smaller choices

- **Keyset pagination** on `(created_at, id)`: stable while new rows arrive, and fast at any depth, unlike `OFFSET`.
- **Per-org human references** (`OBS-42`) from a counter on the org row. The row lock serialises creates within one org, which is fine at this write volume and keeps numbers gap-free.
- **Full-text search** with a generated `tsvector` column and a GIN index.
- **Plain SQL** with `pg` rather than an ORM, because the RLS context, composite keys and locking are the point and should be visible.
- **Uploads never pass through the API.** The API signs a POST policy (`content-length-range`, exact `Content-Type`) and records a `pending` row; only after the browser calls `complete` does the API check the stored object's size and type against what was declared and mark it `ready`. Downloads are signed URLs that expire in five minutes, so a copied link stops working.
- **Audit entries are written in the same transaction** as the change, and the app role is granted `INSERT` and `SELECT` only on that table.

## Tests

| Suite | What it covers | Runs against |
| --- | --- | --- |
| `packages/shared` (Vitest, 24) | Permission matrix, role management, workflow edges, schemas, @mention parsing, attachment limits | Pure functions |
| `apps/api` unit (Jest, 33) | Auth guard, JWT validation, `If-Match` parsing, cursors, CSV escaping, upload signing, bucket setup | Mocks |
| `apps/api` integration (Jest + Supertest, 67) | Auth and token rotation, tenant isolation (API and raw SQL), RBAC, demotion and removal, workflow, concurrency, invites, audit, metrics, Socket.IO rooms and presence, notifications, CSV export, password reset, socket expiry, presence after a crash, photo attachments | Real Postgres and Redis |
| `apps/web` (Vitest + Testing Library, 23) | Single-flight refresh, conflict handling, downloads, workflow buttons per role, cards, notifications, password reset form, photo validation | happy-dom |
| `apps/web/e2e` (Playwright, 10) | Sign-in, live board across two browsers, full workflow, viewer restrictions, org switching, team and audit pages, CSV download, live notifications, forgot password | Full stack, seeded |

GitHub Actions runs all of it on every push, with Postgres and Redis as service containers, and builds the Docker images.

## Run it without Docker

Needs Node 22, Postgres 16 and Redis 7.

```bash
npm install
cp .env.example apps/api/.env            # fill in passwords and secrets (openssl rand -hex 32)
createdb fieldwatch
set -a; . apps/api/.env; set +a
npm run build -w @fieldwatch/shared
npm run migrate                          # creates tables, policies and the app role
npm run seed                             # demo data (wipes the database)
npm run dev:api                          # http://localhost:3000
npm run dev:web                          # http://localhost:5173, proxies /api and /socket.io
```

Tests:

```bash
npm test                                 # unit tests in every workspace
createdb fieldwatch_test
DATABASE_URL=postgres://fieldwatch_app:<any>@localhost:5432/fieldwatch_test \
MIGRATION_DATABASE_URL=postgres://postgres:<pw>@localhost:5432/fieldwatch_test npm run test:e2e:api
npx playwright install chromium && npm run test:e2e:web
```

## API at a glance

All routes are under `/api` and need `Authorization: Bearer <token>` unless marked public.

| Method and path | Permission |
| --- | --- |
| `POST /auth/signup`, `/auth/login`, `/auth/refresh`, `/auth/logout` | public |
| `GET /auth/invites/:token`, `POST /auth/invites/accept` | public |
| `POST /auth/password/forgot`, `POST /auth/password/reset` | public, rate-limited |
| `GET /observations?status&severity&siteId&assigneeId&overdue&q&cursor&limit` | `observation:read` |
| `GET /observations/export.csv` (same filters) | `observation:read` |
| `POST /observations` | `observation:create` |
| `GET /observations/:id` | `observation:read` |
| `PATCH /observations/:id` (requires `If-Match`) | `observation:update` + ownership |
| `POST /observations/:id/transitions` | `observation:update` + workflow rules |
| `PUT /observations/:id/assignee` | `observation:assign` |
| `GET, POST /observations/:id/comments` | `observation:read`, `comment:create` |
| `GET /sites`, `POST /sites`, `PATCH /sites/:id` | read, `site:manage` |
| `GET /members`, `PATCH /members/:userId`, `DELETE /members/:userId` | `member:read`, `member:manage` |
| `GET, POST /invites`, `DELETE /invites/:id` | `member:manage` |
| `GET /dashboard` | `observation:read` |
| `GET, POST /observations/:id/attachments` | `observation:read`, `comment:create` |
| `POST /attachments/:id/complete` | the uploader only |
| `DELETE /attachments/:id` | the uploader, or `observation:assign` |
| `GET /notifications`, `POST /notifications/read` | own notifications only |
| `GET /audit?cursor` | `audit:read` |
| `GET /metrics`, `/healthz`, `/readyz` (no `/api` prefix) | public |

## Known limitations

This is a portfolio project, and some things a production system needs are deliberately out of scope:

- **No email provider.** Password-reset emails are written to an outbox table (`npm run outbox -w @fieldwatch/api` prints them); a worker would deliver them through a provider. Invites still return the accept link for an admin to share.
- **Photos are stored as uploaded.** There's no resizing, thumbnailing or EXIF stripping (phone photos can carry GPS data), and uploads that are started but never completed aren't cleaned up yet; a bucket lifecycle rule or a sweep job would handle both.
- **Integration tests use in-memory storage.** The S3 path is covered by unit tests on the signed policy and was checked by hand against SeaweedFS, but CI doesn't run a real upload.
- **The board loads the 200 most recent items** for the current filters. A large organisation would need per-column pagination.
- **One region, one database.** RLS on a shared schema is the right model for many small tenants; very large tenants might need their own database.
- **No MFA or SSO.** The session design leaves room for them.

## Design notes

[docs/DESIGN.md](docs/DESIGN.md) goes deeper on tenant isolation, authorisation, token theft, concurrency, realtime scaling and what I'd change at 100x scale.

## License

MIT
