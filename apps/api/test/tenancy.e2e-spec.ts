import type { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import request from 'supertest';
import { addMember, createObservation, createSite, PASSWORD, signup, startApp, type TestUser } from './helpers';

/**
 * The most important property of a multi-tenant system: one organisation can never
 * see or touch another's data. These tests attack it through the API and directly
 * through SQL as the application's database role.
 */
describe('tenant isolation', () => {
  let app: INestApplication;
  let acme: TestUser;
  let globex: TestUser;
  let globexObsId: string;
  let globexSiteId: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app } = await startApp());
    acme = await signup(app, 'Acme');
    globex = await signup(app, 'Globex');
    await createSite(app, acme, 'ACM');
    globexSiteId = (await createSite(app, globex, 'GLX')).id;
    globexObsId = (await createObservation(app, globex, globexSiteId, { title: 'Globex secret' }).expect(201)).body.id;
  });
  afterAll(() => app.close());

  it("hides another organisation's observation (404, not 403, so ids don't leak)", async () => {
    await http().get(`/api/observations/${globexObsId}`).set('authorization', `Bearer ${acme.token}`).expect(404);
    await http()
      .patch(`/api/observations/${globexObsId}`)
      .set('authorization', `Bearer ${acme.token}`)
      .set('if-match', '1')
      .send({ title: 'pwned' })
      .expect(404);
    await http().post(`/api/observations/${globexObsId}/comments`).set('authorization', `Bearer ${acme.token}`).send({ body: 'hi' }).expect(404);
  });

  it('never lists or counts it', async () => {
    const list = await http().get('/api/observations?q=Globex').set('authorization', `Bearer ${acme.token}`).expect(200);
    expect(list.body.items).toHaveLength(0);
    const dash = await http().get('/api/dashboard').set('authorization', `Bearer ${acme.token}`).expect(200);
    expect(dash.body.byStatus.open).toBe(0);
  });

  it("refuses to file an observation against another organisation's site", async () => {
    const res = await createObservation(app, acme, globexSiteId);
    expect(res.status).toBe(422);
  });

  it('isolates rows at the database level, even with no WHERE clause', async () => {
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      await db.query('begin');
      await db.query("select set_config('app.org_id', $1, true)", [acme.session.org.id]);
      const visible = await db.query('select id, org_id from observations');
      expect(visible.rows.every((r) => r.org_id === acme.session.org.id)).toBe(true);
      const sneaky = await db.query('select * from observations where id = $1', [globexObsId]);
      expect(sneaky.rowCount).toBe(0);
      // Writing a row for another org fails the policy's WITH CHECK.
      await expect(
        db.query(`insert into sites (org_id, name, code) values ($1, 'Evil', 'EVIL')`, [globex.session.org.id]),
      ).rejects.toThrow(/row-level security/);
      await db.query('rollback');

      // No tenant context at all: nothing is visible.
      const none = await db.query('select count(*)::int as n from observations');
      expect(none.rows[0].n).toBe(0);
    } finally {
      await db.end();
    }
  });

  it('keeps the audit log append-only for the application role', async () => {
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      await expect(db.query('update audit_log set action = $1', ['tampered'])).rejects.toThrow(/permission denied/);
      await expect(db.query('delete from audit_log')).rejects.toThrow(/permission denied/);
    } finally {
      await db.end();
    }
  });

  it('lets one person belong to several organisations and switch between them', async () => {
    const admin = await addMember(app, acme, 'admin');
    // Invite that same person into Globex, and accept with their existing password.
    const invite = await http().post('/api/invites').set('authorization', `Bearer ${globex.token}`).send({ email: admin.email, role: 'viewer' }).expect(201);
    const token = invite.body.acceptUrl.split('/invite/')[1];
    const joined = await http().post('/api/auth/invites/accept').send({ token, password: PASSWORD }).expect(201);
    expect(joined.body.orgs.map((o: { name: string }) => o.name).sort()).toEqual(['Acme', 'Globex']);

    const switched = await http()
      .post('/api/auth/refresh')
      .set('cookie', admin.cookie)
      .set('x-requested-with', 'fieldwatch')
      .send({ orgId: globex.session.org.id })
      .expect(200);
    expect(switched.body.org).toMatchObject({ name: 'Globex', role: 'viewer' });
    await http().get(`/api/observations/${globexObsId}`).set('authorization', `Bearer ${switched.body.accessToken}`).expect(200);
  });

  it("refuses to switch into an organisation you don't belong to", async () => {
    await http()
      .post('/api/auth/refresh')
      .set('cookie', acme.cookie)
      .set('x-requested-with', 'fieldwatch')
      .send({ orgId: globex.session.org.id })
      .expect(403);
  });
});

describe('role-based access', () => {
  let app: INestApplication;
  let owner: TestUser;
  let siteId: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app } = await startApp());
    owner = await signup(app);
    siteId = (await createSite(app, owner)).id;
  });
  afterAll(() => app.close());

  it('keeps viewers read-only', async () => {
    const viewer = await addMember(app, owner, 'viewer');
    await http().get('/api/observations').set('authorization', `Bearer ${viewer.token}`).expect(200);
    expect((await createObservation(app, viewer, siteId)).status).toBe(403);
    await http().post('/api/sites').set('authorization', `Bearer ${viewer.token}`).send({ name: 'Nope', code: 'NOPE' }).expect(403);
    await http().get('/api/audit').set('authorization', `Bearer ${viewer.token}`).expect(403);
  });

  it('stops admins from inviting or promoting to admin', async () => {
    const admin = await addMember(app, owner, 'admin');
    await http().post('/api/invites').set('authorization', `Bearer ${admin.token}`).send({ email: 'x@example.test', role: 'admin' }).expect(403);
    const inspector = await addMember(app, owner, 'inspector');
    await http()
      .patch(`/api/members/${inspector.session.user.id}`)
      .set('authorization', `Bearer ${admin.token}`)
      .send({ role: 'admin' })
      .expect(403);
  });

  it('applies a demotion immediately, without waiting for the token to expire', async () => {
    const inspector = await addMember(app, owner, 'inspector');
    expect((await createObservation(app, inspector, siteId)).status).toBe(201);
    await http().patch(`/api/members/${inspector.session.user.id}`).set('authorization', `Bearer ${owner.token}`).send({ role: 'viewer' }).expect(200);
    expect((await createObservation(app, inspector, siteId)).status).toBe(403);
  });

  it('locks out removed members at once', async () => {
    const inspector = await addMember(app, owner, 'inspector');
    await http().delete(`/api/members/${inspector.session.user.id}`).set('authorization', `Bearer ${owner.token}`).expect(204);
    await http().get('/api/observations').set('authorization', `Bearer ${inspector.token}`).expect(401);
  });

  it('never leaves an organisation without an owner', async () => {
    await http().patch(`/api/members/${owner.session.user.id}`).set('authorization', `Bearer ${owner.token}`).send({ role: 'admin' }).expect(409);
    await http().delete(`/api/members/${owner.session.user.id}`).set('authorization', `Bearer ${owner.token}`).expect(409);
  });

  it('makes invites single-use', async () => {
    const invite = await http().post('/api/invites').set('authorization', `Bearer ${owner.token}`).send({ email: 'once@example.test', role: 'viewer' }).expect(201);
    const token = invite.body.acceptUrl.split('/invite/')[1];
    await http().get(`/api/auth/invites/${token}`).expect(200);
    await http().post('/api/auth/invites/accept').send({ token, name: 'Once', password: PASSWORD }).expect(201);
    await http().post('/api/auth/invites/accept').send({ token, name: 'Twice', password: PASSWORD }).expect(410);
  });
});
