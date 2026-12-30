-- In-app notifications: someone assigned you an observation or mentioned you in a comment.
--
-- Unlike other tenant tables, a notification is private to one member, so reads and
-- updates are scoped to both the organisation and the user. Inserts only need the
-- organisation: the person acting creates notifications for someone else.

create table notifications (
  id             uuid primary key,
  org_id         uuid not null references orgs (id) on delete cascade,
  user_id        uuid not null,
  kind           text not null check (kind in ('assigned', 'mentioned')),
  observation_id uuid not null,
  actor_id       uuid references users (id),
  body           text not null,
  read_at        timestamptz,
  created_at     timestamptz not null default now(),
  -- Removing someone from the org removes their notifications with them.
  foreign key (org_id, user_id) references memberships (org_id, user_id) on delete cascade,
  foreign key (org_id, observation_id) references observations (org_id, id) on delete cascade
);
create index notifications_inbox on notifications (org_id, user_id, created_at desc);
create index notifications_unread on notifications (org_id, user_id) where read_at is null;

alter table notifications enable row level security;
alter table notifications force row level security;

create policy notifications_select on notifications for select
  using (org_id = app_org_id() and user_id = app_user_id());
create policy notifications_update on notifications for update
  using (org_id = app_org_id() and user_id = app_user_id())
  with check (org_id = app_org_id() and user_id = app_user_id());
create policy notifications_insert on notifications for insert
  with check (org_id = app_org_id());
