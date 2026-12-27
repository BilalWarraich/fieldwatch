import type { INestApplication } from '@nestjs/common';
import { REALTIME_CHANNEL, type RealtimeEvent } from '@fieldwatch/shared';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { addMember, createObservation, createSite, signup, startApp, type TestUser } from './helpers';

describe('corrective-action workflow', () => {
  let app: INestApplication;
  let owner: TestUser;
  let inspector: TestUser;
  let other: TestUser;
  let siteId: string;
  const http = () => request(app.getHttpServer());
  const as = (u: TestUser) => ({ authorization: `Bearer ${u.token}` });

  beforeAll(async () => {
    ({ app } = await startApp());
    owner = await signup(app);
    inspector = await addMember(app, owner, 'inspector', 'Lina');
    other = await addMember(app, owner, 'inspector', 'Yusuf');
    siteId = (await createSite(app, owner)).id;
  });
  afterAll(() => app.close());

  it('numbers observations per organisation and sets a due date from severity', async () => {
    const a = (await createObservation(app, owner, siteId, { severity: 'critical' }).expect(201)).body;
    const b = (await createObservation(app, owner, siteId).expect(201)).body;
    expect(b.number).toBe(a.number + 1);
    expect(a.ref).toBe(`OBS-${a.number}`);
    const hours = (Date.parse(a.dueAt) - Date.parse(a.createdAt)) / 3_600_000;
    expect(Math.round(hours)).toBe(24);
  });

  it('runs an observation from open to closed with the right people at each step', async () => {
    const obs = (await createObservation(app, inspector, siteId).expect(201)).body;
    const move = (u: TestUser, to: string) => http().post(`/api/observations/${obs.id}/transitions`).set(as(u)).send({ to });

    await move(other, 'in_progress').expect(403); // not theirs
    await http().put(`/api/observations/${obs.id}/assignee`).set(as(inspector)).send({ assigneeId: other.session.user.id }).expect(403);
    await http().put(`/api/observations/${obs.id}/assignee`).set(as(owner)).send({ assigneeId: other.session.user.id }).expect(200);

    await move(other, 'in_progress').expect(201);
    await move(other, 'resolved').expect(201);
    await move(other, 'closed').expect(403); // verification is a manager's job
    const closed = (await move(owner, 'closed').expect(201)).body;
    expect(closed.status).toBe('closed');
    expect(closed.resolvedAt).toEqual(expect.any(String));

    await http().patch(`/api/observations/${obs.id}`).set(as(owner)).set('if-match', String(closed.version)).send({ title: 'Edited after close' }).expect(403);

    const history = (await http().get(`/api/observations/${obs.id}/comments`).set(as(owner)).expect(200)).body;
    expect(history.filter((c: { kind: string }) => c.kind === 'status_change').map((c: { body: string }) => c.body)).toEqual([
      'Open → In progress',
      'In progress → Resolved',
      'Resolved → Closed',
    ]);
  });

  it('rejects a move from a stale board with 409 and the current state', async () => {
    const obs = (await createObservation(app, owner, siteId).expect(201)).body;
    await http().post(`/api/observations/${obs.id}/transitions`).set(as(owner)).send({ to: 'in_progress' }).expect(201);
    const stale = await http().post(`/api/observations/${obs.id}/transitions`).set(as(owner)).send({ to: 'in_progress' }).expect(409);
    expect(stale.body.current.status).toBe('in_progress');
  });

  it('refuses to assign work to a viewer', async () => {
    const viewer = await addMember(app, owner, 'viewer');
    const obs = (await createObservation(app, owner, siteId).expect(201)).body;
    await http().put(`/api/observations/${obs.id}/assignee`).set(as(owner)).send({ assigneeId: viewer.session.user.id }).expect(422);
  });

  it('uses optimistic concurrency for edits', async () => {
    const obs = (await createObservation(app, owner, siteId).expect(201)).body;
    const edit = (version: number | null, title: string) => {
      const req = http().patch(`/api/observations/${obs.id}`).set(as(owner));
      if (version !== null) req.set('if-match', `"${version}"`);
      return req.send({ title });
    };
    await edit(null, 'No version').expect(428);
    const first = await edit(obs.version, 'First editor wins').expect(200);
    expect(first.body.version).toBe(obs.version + 1);
    const second = await edit(obs.version, 'Second editor loses').expect(409);
    expect(second.body.current.title).toBe('First editor wins');
  });

  it('paginates with a stable keyset cursor', async () => {
    const first = (await http().get('/api/observations?limit=2').set(as(owner)).expect(200)).body;
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = (await http().get(`/api/observations?limit=2&cursor=${first.nextCursor}`).set(as(owner)).expect(200)).body;
    const ids = new Set([...first.items, ...second.items].map((o: { id: string }) => o.id));
    expect(ids.size).toBe(first.items.length + second.items.length);
  });

  it('finds observations by ref and by full-text search', async () => {
    const obs = (await createObservation(app, owner, siteId, { title: 'Scaffold tag missing', description: 'east elevation' }).expect(201)).body;
    const byRef = (await http().get(`/api/observations?q=${obs.ref}`).set(as(owner)).expect(200)).body;
    expect(byRef.items.map((o: { id: string }) => o.id)).toEqual([obs.id]);
    const byText = (await http().get('/api/observations?q=elevation').set(as(owner)).expect(200)).body;
    expect(byText.items.map((o: { id: string }) => o.id)).toContain(obs.id);
  });

  it('records every change in the audit log', async () => {
    const audit = (await http().get('/api/audit').set(as(owner)).expect(200)).body;
    const actions = new Set(audit.items.map((a: { action: string }) => a.action));
    for (const a of ['org.created', 'member.invited', 'member.joined', 'observation.created', 'observation.transitioned', 'observation.assigned']) {
      expect(actions).toContain(a);
    }
  });

  it('exposes Prometheus metrics labelled by route template, not raw URL', async () => {
    const res = await http().get('/metrics').expect(200);
    expect(res.text).toContain('route="/api/observations/:id"');
    expect(res.text).not.toMatch(/route="\/api\/observations\/[0-9a-f]{8}-/);
    expect(res.text).toContain('fieldwatch_observations_created_total');
  });
});

describe('realtime', () => {
  let app: INestApplication;
  let url: string;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    ({ app, url } = await startApp());
  });
  afterAll(async () => {
    sockets.forEach((s) => s.disconnect());
    await app.close();
  });

  const connect = (token: string) =>
    new Promise<Socket>((resolve, reject) => {
      const s = io(url, { auth: { token }, transports: ['websocket'], reconnection: false });
      sockets.push(s);
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });

  const nextEvent = (s: Socket, type: RealtimeEvent['type'], ms = 3000) =>
    new Promise<RealtimeEvent | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      const handler = (e: RealtimeEvent) => {
        if (e.type !== type) return;
        clearTimeout(timer);
        s.off(REALTIME_CHANNEL, handler);
        resolve(e);
      };
      s.on(REALTIME_CHANNEL, handler);
    });

  it('rejects connections without a valid token', async () => {
    await expect(connect('garbage')).rejects.toThrow(/unauthorised/);
  });

  it("pushes events to the organisation's room and nowhere else", async () => {
    const acme = await signup(app);
    const globex = await signup(app);
    const site = await createSite(app, acme);
    const acmeTeammate = await addMember(app, acme, 'viewer');

    const watcher = await connect(acmeTeammate.token);
    const outsider = await connect(globex.token);
    const seen = nextEvent(watcher, 'observation.created');
    const leaked = nextEvent(outsider, 'observation.created', 800);

    const obs = (await createObservation(app, acme, site.id).expect(201)).body;
    const event = await seen;
    expect(event).toMatchObject({ type: 'observation.created', observation: { id: obs.id }, actor: { name: 'Test Owner' } });
    expect(await leaked).toBeNull();
  });

  it('reports who is online', async () => {
    const owner = await signup(app);
    const first = await connect(owner.token);
    const teammate = await addMember(app, owner, 'inspector', 'Mei');
    const presence = nextEvent(first, 'presence');
    await connect(teammate.token);
    const event = (await presence) as Extract<RealtimeEvent, { type: 'presence' }>;
    expect(event.online.map((p) => p.name).sort()).toEqual(['Mei', 'Test Owner']);
  });
});
