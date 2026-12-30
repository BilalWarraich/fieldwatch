import type { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { PASSWORD, signup, startApp } from './helpers';

describe('password reset', () => {
  let app: INestApplication;
  let admin: Client;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app } = await startApp());
    admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await admin.connect();
  });
  afterAll(async () => {
    await admin.end();
    await app.close();
  });

  const forgot = (email: string) => http().post('/api/auth/password/forgot').send({ email });
  const reset = (token: string, password: string) => http().post('/api/auth/password/reset').send({ token, password });
  const outbox = async (email: string) =>
    (await admin.query<{ subject: string; body: string }>('select subject, body from outbox_emails where to_email = $1 order by created_at', [email])).rows;
  const linkToken = (body: string) => /\/reset-password\/([A-Za-z0-9_-]+)/.exec(body)![1]!;
  const newPassword = () => randomBytes(10).toString('hex');

  it('answers the same way for unknown emails and sends nothing', async () => {
    const res = await forgot('nobody@example.test').expect(202);
    expect(res.body.message).toMatch(/if an account exists/i);
    expect(await outbox('nobody@example.test')).toHaveLength(0);
  });

  it('emails a single-use link that sets a new password', async () => {
    const user = await signup(app);
    await forgot(user.email).expect(202);
    const [email] = await outbox(user.email);
    expect(email!.subject).toBe('Reset your Fieldwatch password');
    const token = linkToken(email!.body);

    const fresh = newPassword();
    await reset(token, fresh).expect(204);
    await http().post('/api/auth/login').send({ email: user.email, password: PASSWORD }).expect(401);
    await http().post('/api/auth/login').send({ email: user.email, password: fresh }).expect(200);

    // The same link can't be used twice.
    await reset(token, newPassword()).expect(400);
  });

  it('signs the account out everywhere', async () => {
    const user = await signup(app);
    await forgot(user.email).expect(202);
    await reset(linkToken((await outbox(user.email))[0]!.body), newPassword()).expect(204);
    await http().post('/api/auth/refresh').set('cookie', user.cookie).set('x-requested-with', 'fieldwatch').send({}).expect(401);
  });

  it('invalidates an older link when a new one is requested', async () => {
    const user = await signup(app);
    await forgot(user.email).expect(202);
    await forgot(user.email).expect(202);
    const [first, second] = await outbox(user.email);
    await reset(linkToken(first!.body), newPassword()).expect(400);
    await reset(linkToken(second!.body), newPassword()).expect(204);
  });

  it('rejects expired and made-up links with the same message', async () => {
    const user = await signup(app);
    await forgot(user.email).expect(202);
    await admin.query(
      `update password_reset_tokens set expires_at = now() - interval '1 minute'
       where user_id = (select id from users where email = $1)`,
      [user.email],
    );
    const expired = await reset(linkToken((await outbox(user.email))[0]!.body), newPassword()).expect(400);
    const madeUp = await reset(randomBytes(32).toString('base64url'), newPassword()).expect(400);
    expect(expired.body.message).toBe(madeUp.body.message);
  });

  it('enforces the password policy', async () => {
    const user = await signup(app);
    await forgot(user.email).expect(202);
    await reset(linkToken((await outbox(user.email))[0]!.body), 'short').expect(400);
  });

  it('stores only a hash of the token', async () => {
    const user = await signup(app);
    await forgot(user.email).expect(202);
    const token = linkToken((await outbox(user.email))[0]!.body);
    const stored = await admin.query('select 1 from password_reset_tokens where token_hash = $1', [token]);
    expect(stored.rowCount).toBe(0);
  });

  it('rate-limits requests for the same email', async () => {
    const user = await signup(app);
    for (let i = 0; i < 5; i++) await forgot(user.email).expect(202);
    await forgot(user.email).expect(429);
  });
});
