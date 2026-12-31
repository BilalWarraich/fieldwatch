import type { INestApplication } from '@nestjs/common';
import type { Session } from '@fieldwatch/shared';
import { randomBytes, randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';

// Integration tests need a real Postgres and Redis. Point them at a throwaway database:
//   DATABASE_URL            app role, e.g. postgres://fieldwatch_app:<any password>@localhost:5432/fieldwatch_test
//   MIGRATION_DATABASE_URL  owner,    e.g. postgres://postgres@localhost:5432/fieldwatch_test
for (const key of ['DATABASE_URL', 'MIGRATION_DATABASE_URL']) {
  if (!process.env[key]) throw new Error(`${key} must be set to run the integration tests (see apps/api/test/helpers.ts)`);
}
process.env.NODE_ENV = 'test';
process.env.REDIS_URL ??= 'redis://localhost:6379/1';
// Random per run: no signing keys live in the repository.
process.env.JWT_ACCESS_SECRET ??= randomBytes(32).toString('hex');
process.env.JWT_REFRESH_SECRET ??= randomBytes(32).toString('hex');
process.env.LOGIN_RATE_LIMIT = '5';
// Short presence TTL so the expiry tests run in seconds (heartbeat every second).
process.env.PRESENCE_TTL_SECONDS = '3';
process.env.WEB_ORIGIN = 'http://localhost:5173';

// Imported after the environment is set, because config() reads it once.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createApp } = require('../src/app') as typeof import('../src/app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { migrate } = require('../src/db/migrate') as typeof import('../src/db/migrate');

export async function startApp(): Promise<{ app: INestApplication; url: string }> {
  await migrate(process.env.MIGRATION_DATABASE_URL!, process.env.DATABASE_URL!, () => undefined);
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  await admin.query('truncate audit_log, comments, observations, sites, invites, memberships, orgs, refresh_tokens, password_reset_tokens, outbox_emails, users cascade');
  await admin.end();
  const redis = new Redis(process.env.REDIS_URL!);
  await redis.flushdb();
  redis.disconnect();

  const app = await createApp({ logger: false });
  await app.listen(0, '127.0.0.1');
  return { app, url: await app.getUrl() };
}

export interface TestUser {
  session: Session;
  token: string;
  cookie: string;
  email: string;
  password: string;
}

/** Random per run, like the signing keys above. */
export const PASSWORD = randomBytes(12).toString('hex');

export function refreshCookie(res: request.Response): string {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const cookie = raw?.find((c) => c.startsWith('fw_refresh='));
  if (!cookie) throw new Error('no refresh cookie set');
  return cookie.split(';')[0]!;
}

export async function signup(app: INestApplication, orgName = `Org ${randomUUID().slice(0, 6)}`): Promise<TestUser> {
  const email = `owner-${randomUUID().slice(0, 8)}@example.test`;
  const res = await request(app.getHttpServer())
    .post('/api/auth/signup')
    .send({ name: 'Test Owner', email, password: PASSWORD, orgName })
    .expect(201);
  return { session: res.body, token: res.body.accessToken, cookie: refreshCookie(res), email, password: PASSWORD };
}

/** Invite someone with a role and accept the invite as a brand-new user. */
export async function addMember(app: INestApplication, owner: TestUser, role: 'admin' | 'inspector' | 'viewer', name: string = role): Promise<TestUser> {
  const email = `${role}-${randomUUID().slice(0, 8)}@example.test`;
  const invite = await request(app.getHttpServer())
    .post('/api/invites')
    .set('authorization', `Bearer ${owner.token}`)
    .send({ email, role })
    .expect(201);
  const token = (invite.body.acceptUrl as string).split('/invite/')[1];
  const res = await request(app.getHttpServer())
    .post('/api/auth/invites/accept')
    .send({ token, name, password: PASSWORD })
    .expect(201);
  return { session: res.body, token: res.body.accessToken, cookie: refreshCookie(res), email, password: PASSWORD };
}

export async function createSite(app: INestApplication, user: TestUser, code = `S${randomUUID().slice(0, 4).toUpperCase()}`) {
  const res = await request(app.getHttpServer())
    .post('/api/sites')
    .set('authorization', `Bearer ${user.token}`)
    .send({ name: `Site ${code}`, code })
    .expect(201);
  return res.body as { id: string; code: string };
}

export function createObservation(app: INestApplication, user: TestUser, siteId: string, extra: Record<string, unknown> = {}) {
  return request(app.getHttpServer())
    .post('/api/observations')
    .set('authorization', `Bearer ${user.token}`)
    .send({ title: 'Unguarded slab edge', category: 'unsafe_condition', severity: 'high', siteId, ...extra });
}
