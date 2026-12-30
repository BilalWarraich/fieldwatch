import type { INestApplication } from '@nestjs/common';
import { REALTIME_CHANNEL, type NotificationInbox, type RealtimeEvent } from '@fieldwatch/shared';
import { Client } from 'pg';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { addMember, createObservation, createSite, signup, startApp, type TestUser } from './helpers';

describe('notifications', () => {
  let app: INestApplication;
  let url: string;
  let owner: TestUser;
  let lina: TestUser;
  let yusuf: TestUser;
  let siteId: string;
  const sockets: Socket[] = [];
  const http = () => request(app.getHttpServer());
  const as = (u: TestUser) => ({ authorization: `Bearer ${u.token}` });
  const inbox = async (u: TestUser) => (await http().get('/api/notifications').set(as(u)).expect(200)).body as NotificationInbox;

  beforeAll(async () => {
    ({ app, url } = await startApp());
    owner = await signup(app, 'Notify Co');
    lina = await addMember(app, owner, 'inspector', 'Lina Qureshi');
    yusuf = await addMember(app, owner, 'inspector', 'Yusuf Rahman');
    siteId = (await createSite(app, owner)).id;
  });
  afterAll(async () => {
    sockets.forEach((s) => s.disconnect());
    await app.close();
  });

  it('tells the assignee, and only the assignee', async () => {
    const obs = (await createObservation(app, owner, siteId, { title: 'Loose scaffold board' }).expect(201)).body;
    await http().put(`/api/observations/${obs.id}/assignee`).set(as(owner)).send({ assigneeId: lina.session.user.id }).expect(200);

    const linas = await inbox(lina);
    expect(linas.unread).toBe(1);
    expect(linas.items[0]).toMatchObject({ kind: 'assigned', observationId: obs.id, actor: { name: 'Test Owner' } });
    expect(linas.items[0]!.body).toContain(`assigned you ${obs.ref}`);

    expect((await inbox(yusuf)).items).toHaveLength(0);
    expect((await inbox(owner)).items).toHaveLength(0); // no notification for your own action
  });

  it('notifies on assignment at creation too', async () => {
    const obs = (await createObservation(app, owner, siteId, { title: 'Missing fire blanket', assigneeId: yusuf.session.user.id }).expect(201)).body;
    expect((await inbox(yusuf)).items.map((n) => n.observationId)).toContain(obs.id);
  });

  it('notifies people mentioned by name in a comment', async () => {
    const obs = (await createObservation(app, lina, siteId).expect(201)).body;
    await http()
      .post(`/api/observations/${obs.id}/comments`)
      .set(as(lina))
      .send({ body: '@yusuf rahman can you check this? @Lina Qureshi is me' })
      .expect(201);
    const yusufs = await inbox(yusuf);
    expect(yusufs.items[0]).toMatchObject({ kind: 'mentioned', observationId: obs.id, actor: { name: 'Lina Qureshi' } });
    // Mentioning yourself does nothing.
    expect((await inbox(lina)).items.some((n) => n.kind === 'mentioned')).toBe(false);
  });

  it('marks some or all as read', async () => {
    const before = await inbox(yusuf);
    expect(before.unread).toBeGreaterThanOrEqual(2);
    await http().post('/api/notifications/read').set(as(yusuf)).send({ ids: [before.items[0]!.id] }).expect(204);
    expect((await inbox(yusuf)).unread).toBe(before.unread - 1);
    await http().post('/api/notifications/read').set(as(yusuf)).send({}).expect(204);
    const after = await inbox(yusuf);
    expect(after.unread).toBe(0);
    expect(after.items.every((n) => n.readAt)).toBe(true);
  });

  it("can't mark someone else's notifications read", async () => {
    const obs = (await createObservation(app, owner, siteId).expect(201)).body;
    await http().put(`/api/observations/${obs.id}/assignee`).set(as(owner)).send({ assigneeId: lina.session.user.id }).expect(200);
    const target = (await inbox(lina)).items[0]!;
    await http().post('/api/notifications/read').set(as(yusuf)).send({ ids: [target.id] }).expect(204);
    expect((await inbox(lina)).items[0]!.readAt).toBeNull();
  });

  it('keeps notifications private at the database level', async () => {
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      await db.query('begin');
      await db.query("select set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)", [owner.session.org.id, yusuf.session.user.id]);
      const rows = await db.query<{ user_id: string }>('select user_id from notifications');
      expect(rows.rows.length).toBeGreaterThan(0);
      expect(rows.rows.every((r) => r.user_id === yusuf.session.user.id)).toBe(true);
      await db.query('rollback');
    } finally {
      await db.end();
    }
  });

  it('pushes a live notification to the recipient only', async () => {
    const connect = (token: string) =>
      new Promise<Socket>((resolve, reject) => {
        const s = io(url, { auth: { token }, transports: ['websocket'], reconnection: false });
        sockets.push(s);
        s.on('connect', () => resolve(s));
        s.on('connect_error', reject);
      });
    const wait = (s: Socket, ms: number) =>
      new Promise<RealtimeEvent | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), ms);
        s.on(REALTIME_CHANNEL, (e: RealtimeEvent) => {
          if (e.type !== 'notification.created') return;
          clearTimeout(timer);
          resolve(e);
        });
      });

    const linaSocket = await connect(lina.token);
    const yusufSocket = await connect(yusuf.token);
    const forLina = wait(linaSocket, 3000);
    const forYusuf = wait(yusufSocket, 800);

    const obs = (await createObservation(app, owner, siteId).expect(201)).body;
    await http().put(`/api/observations/${obs.id}/assignee`).set(as(owner)).send({ assigneeId: lina.session.user.id }).expect(200);

    expect(await forLina).toMatchObject({ type: 'notification.created', notification: { kind: 'assigned', observationId: obs.id } });
    expect(await forYusuf).toBeNull();
  });

  it('removes notifications when the member leaves', async () => {
    const temp = await addMember(app, owner, 'inspector', 'Temp Worker');
    const obs = (await createObservation(app, owner, siteId).expect(201)).body;
    await http().put(`/api/observations/${obs.id}/assignee`).set(as(owner)).send({ assigneeId: temp.session.user.id }).expect(200);
    await http().delete(`/api/members/${temp.session.user.id}`).set(as(owner)).expect(204);

    const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await admin.connect();
    try {
      const left = await admin.query('select count(*)::int as n from notifications where user_id = $1', [temp.session.user.id]);
      expect(left.rows[0].n).toBe(0);
    } finally {
      await admin.end();
    }
  });
});
