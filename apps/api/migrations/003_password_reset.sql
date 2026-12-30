-- Password reset, plus an outbox that stands in for an email provider.
--
-- Both tables are global (a reset happens before anyone is signed in to an org), like
-- users and refresh_tokens. Reset tokens are stored as HMAC hashes and work once.

create table password_reset_tokens (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users (id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create index password_reset_tokens_user on password_reset_tokens (user_id) where used_at is null;

-- Every email the app sends lands here first. A worker would deliver and stamp sent_at;
-- in development, `npm run outbox -w @fieldwatch/api` prints the latest messages.
create table outbox_emails (
  id         uuid primary key default gen_random_uuid(),
  to_email   text not null,
  subject    text not null,
  body       text not null,
  created_at timestamptz not null default now(),
  sent_at    timestamptz
);
create index outbox_emails_pending on outbox_emails (created_at) where sent_at is null;
