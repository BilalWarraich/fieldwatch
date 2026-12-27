-- Fieldwatch schema.
--
-- Tenant isolation is enforced by Postgres row-level security (RLS), not only by
-- WHERE clauses in application code. Every request runs inside a transaction that
-- sets app.org_id / app.user_id with SET LOCAL semantics (set_config(..., true)),
-- and the policies below compare rows against those settings. If application code
-- forgets a filter, the database still returns nothing from another organisation.
--
-- The API connects as a non-superuser role that does not own these tables, so RLS
-- always applies to it. FORCE ROW LEVEL SECURITY is set as well, as defence in depth.

create function app_org_id() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.org_id', true), '')::uuid $$;

create function app_user_id() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

create type member_role as enum ('owner', 'admin', 'inspector', 'viewer');
create type obs_category as enum ('unsafe_act', 'unsafe_condition', 'near_miss', 'positive');
create type obs_severity as enum ('low', 'medium', 'high', 'critical');
create type obs_status as enum ('open', 'in_progress', 'resolved', 'closed');

-- Global tables (not tenant-scoped) ------------------------------------------------

create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique check (email = lower(email)),
  name          text not null,
  password_hash text not null,
  created_at    timestamptz not null default now()
);

-- Refresh tokens are stored as SHA-256 hashes. family_id groups a chain of
-- rotations: presenting an already-rotated token revokes the whole family.
create table refresh_tokens (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users (id) on delete cascade,
  family_id   uuid not null,
  token_hash  text not null unique,
  org_id      uuid not null,
  expires_at  timestamptz not null,
  revoked_at  timestamptz,
  replaced_by uuid references refresh_tokens (id),
  created_at  timestamptz not null default now()
);
create index refresh_tokens_family on refresh_tokens (family_id);

-- Tenant tables -----------------------------------------------------------------

create table orgs (
  id         uuid primary key,
  name       text not null,
  slug       text not null unique,
  obs_seq    integer not null default 0,
  created_at timestamptz not null default now()
);

create table memberships (
  org_id     uuid not null references orgs (id) on delete cascade,
  user_id    uuid not null references users (id) on delete cascade,
  role       member_role not null,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index memberships_user on memberships (user_id);

create table sites (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  name       text not null,
  code       text not null,
  created_at timestamptz not null default now(),
  unique (org_id, code),
  unique (org_id, id)
);

create table observations (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs (id) on delete cascade,
  number      integer not null,
  site_id     uuid not null,
  title       text not null,
  description text not null default '',
  category    obs_category not null,
  severity    obs_severity not null,
  status      obs_status not null default 'open',
  reported_by uuid not null references users (id),
  assignee_id uuid,
  due_at      timestamptz,
  resolved_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  version     integer not null default 1,
  search      tsvector generated always as (
                to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(description, ''))
              ) stored,
  unique (org_id, number),
  unique (org_id, id),
  -- Composite foreign keys: a site or assignee from another organisation cannot be
  -- referenced, even by a buggy query, because the org_id must match too.
  foreign key (org_id, site_id) references sites (org_id, id),
  foreign key (org_id, assignee_id) references memberships (org_id, user_id)
    on delete set null (assignee_id)
);
create index observations_board on observations (org_id, status, created_at desc);
create index observations_list on observations (org_id, created_at desc, id desc);
create index observations_assignee on observations (org_id, assignee_id) where assignee_id is not null;
create index observations_search on observations using gin (search);

create table comments (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null,
  observation_id uuid not null,
  author_id      uuid not null references users (id),
  body           text not null,
  kind           text not null default 'comment' check (kind in ('comment', 'status_change')),
  created_at     timestamptz not null default now(),
  foreign key (org_id, observation_id) references observations (org_id, id) on delete cascade
);
create index comments_observation on comments (observation_id, created_at);

create table invites (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs (id) on delete cascade,
  email       text not null check (email = lower(email)),
  role        member_role not null check (role <> 'owner'),
  token_hash  text not null unique,
  invited_by  uuid not null references users (id),
  expires_at  timestamptz not null,
  accepted_at timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index invites_org on invites (org_id) where accepted_at is null and revoked_at is null;

-- Append-only audit trail. The app role is granted INSERT and SELECT only.
create table audit_log (
  id          bigint generated always as identity primary key,
  org_id      uuid not null references orgs (id) on delete cascade,
  actor_id    uuid references users (id),
  action      text not null,
  entity_type text not null,
  entity_id   uuid,
  data        jsonb not null default '{}',
  created_at  timestamptz not null default now()
);
create index audit_log_org on audit_log (org_id, id desc);

-- Row-level security ------------------------------------------------------------

alter table orgs enable row level security;
alter table orgs force row level security;
-- A user sees the active org, plus every org they belong to (for the org switcher).
create policy orgs_tenant on orgs
  using (id = app_org_id() or id in (select org_id from memberships where user_id = app_user_id()))
  with check (id = app_org_id());

alter table memberships enable row level security;
alter table memberships force row level security;
-- A user sees the members of the active org, and their own memberships everywhere.
create policy memberships_tenant on memberships
  using (org_id = app_org_id() or user_id = app_user_id())
  with check (org_id = app_org_id());

do $$
declare t text;
begin
  foreach t in array array['sites', 'observations', 'comments', 'invites', 'audit_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy %I on %I using (org_id = app_org_id()) with check (org_id = app_org_id())',
      t || '_tenant', t
    );
  end loop;
end $$;

-- Accepting an invite happens before we know the org, so the lookup by token hash
-- needs to cross tenants. Instead of loosening the invites policy, this one narrow
-- SECURITY DEFINER function returns a single row for an exact hash match.
create function find_invite(p_token_hash text)
  returns table (id uuid, org_id uuid, email text, role member_role, expires_at timestamptz,
                 accepted_at timestamptz, revoked_at timestamptz, org_name text)
  language sql stable security definer
  set search_path = public
  as $$
    select i.id, i.org_id, i.email, i.role, i.expires_at, i.accepted_at, i.revoked_at, o.name
    from invites i join orgs o on o.id = i.org_id
    where i.token_hash = p_token_hash
  $$;
revoke all on function find_invite(text) from public;
