import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PASSWORD, refreshCookie, signup, startApp } from './helpers';

describe('authentication', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app } = await startApp());
  });
  afterAll(() => app.close());

  it('signs up a user as owner of a new organisation', async () => {
    const owner = await signup(app, 'Acme Refinery');
    expect(owner.session.org).toMatchObject({ name: 'Acme Refinery', role: 'owner' });
    expect(owner.session.orgs).toHaveLength(1);
    expect(owner.cookie).toMatch(/^fw_refresh=/);
  });

  it('rejects a duplicate email', async () => {
    const owner = await signup(app);
    await http().post('/api/auth/signup').send({ name: 'X', email: owner.email, password: PASSWORD, orgName: 'Again' }).expect(409);
  });

  it('validates input with the shared schemas', async () => {
    const res = await http().post('/api/auth/signup').send({ name: '', email: 'nope', password: 'short', orgName: 'A' }).expect(400);
    expect(res.body.issues.map((i: { path: string }) => i.path)).toEqual(expect.arrayContaining(['name', 'email', 'password']));
  });

  it('logs in, and refuses a wrong password without saying which part was wrong', async () => {
    const owner = await signup(app);
    await http().post('/api/auth/login').send({ email: owner.email, password: PASSWORD }).expect(200);
    const bad = await http().post('/api/auth/login').send({ email: owner.email, password: 'wrong-password' }).expect(401);
    const unknown = await http().post('/api/auth/login').send({ email: 'ghost@example.test', password: 'wrong-password' }).expect(401);
    expect(bad.body.message).toBe(unknown.body.message);
  });

  it('requires a bearer token on protected routes', async () => {
    await http().get('/api/observations').expect(401);
    await http().get('/api/observations').set('authorization', 'Bearer not.a.jwt').expect(401);
  });

  it('rotates refresh tokens and revokes the whole family when an old one is replayed', async () => {
    const owner = await signup(app);
    const refresh = (cookie: string) => http().post('/api/auth/refresh').set('cookie', cookie).set('x-requested-with', 'fieldwatch').send({});

    const first = await refresh(owner.cookie).expect(200);
    const rotated = refreshCookie(first);
    expect(rotated).not.toBe(owner.cookie);
    expect(first.body.accessToken).toEqual(expect.any(String));

    // The original token was used already: replaying it is treated as theft.
    const replay = await refresh(owner.cookie).expect(401);
    expect(replay.body.message).toMatch(/reuse/i);
    // ...and the attacker's "good" token from the same family is dead too.
    await refresh(rotated).expect(401);
  });

  it('requires the anti-CSRF header to refresh', async () => {
    const owner = await signup(app);
    await http().post('/api/auth/refresh').set('cookie', owner.cookie).send({}).expect(400);
  });

  it('logs out by revoking the refresh token', async () => {
    const owner = await signup(app);
    await http().post('/api/auth/logout').set('cookie', owner.cookie).expect(204);
    await http().post('/api/auth/refresh').set('cookie', owner.cookie).set('x-requested-with', 'fieldwatch').send({}).expect(401);
  });

  it('rate-limits repeated login attempts', async () => {
    const owner = await signup(app);
    for (let i = 0; i < 5; i++) {
      await http().post('/api/auth/login').send({ email: owner.email, password: 'wrong-password' }).expect(401);
    }
    await http().post('/api/auth/login').send({ email: owner.email, password: PASSWORD }).expect(429);
  });
});
