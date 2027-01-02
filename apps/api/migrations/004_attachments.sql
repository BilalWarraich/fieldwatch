-- Photo attachments on observations. The bytes live in object storage; this table holds
-- what we know about them. A row starts 'pending' when an upload is signed and becomes
-- 'ready' only after the API has checked the stored object's size and type.

create table attachments (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs (id) on delete cascade,
  observation_id uuid not null,
  uploaded_by    uuid not null references users (id),
  file_name      text not null,
  content_type   text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes     integer not null check (size_bytes between 1 and 10485760),
  storage_key    text not null unique,
  status         text not null default 'pending' check (status in ('pending', 'ready')),
  created_at     timestamptz not null default now(),
  foreign key (org_id, observation_id) references observations (org_id, id) on delete cascade
);
create index attachments_observation on attachments (observation_id, created_at) where status = 'ready';

alter table attachments enable row level security;
alter table attachments force row level security;
create policy attachments_tenant on attachments
  using (org_id = app_org_id()) with check (org_id = app_org_id());
