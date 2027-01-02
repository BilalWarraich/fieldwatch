import type { INestApplication } from '@nestjs/common';
import type { Attachment, AttachmentUpload } from '@fieldwatch/shared';
import request from 'supertest';
import { OBJECT_STORAGE, type MemoryStorage } from '../src/storage/storage';
import { addMember, createObservation, createSite, signup, startApp, type TestUser } from './helpers';

describe('photo attachments', () => {
  let app: INestApplication;
  let storage: MemoryStorage;
  let owner: TestUser;
  let inspector: TestUser;
  let obsId: string;
  const http = () => request(app.getHttpServer());
  const as = (u: TestUser) => ({ authorization: `Bearer ${u.token}` });

  beforeAll(async () => {
    ({ app } = await startApp());
    storage = app.get(OBJECT_STORAGE);
    owner = await signup(app, 'Photo Co');
    inspector = await addMember(app, owner, 'inspector', 'Lina');
    const site = await createSite(app, owner);
    obsId = (await createObservation(app, owner, site.id).expect(201)).body.id;
  });
  afterAll(() => app.close());

  const start = (u: TestUser, body: Record<string, unknown> = {}) =>
    http()
      .post(`/api/observations/${obsId}/attachments`)
      .set(as(u))
      .send({ fileName: 'guard-rail.jpg', contentType: 'image/jpeg', size: 2048, ...body });
  const complete = (u: TestUser, id: string) => http().post(`/api/attachments/${id}/complete`).set(as(u));

  it('signs an upload, then marks it ready once the file is really there', async () => {
    const started = (await start(inspector).expect(201)).body as AttachmentUpload;
    expect(started.upload.fields.key).toMatch(new RegExp(`^${owner.session.org.id}/${obsId}/[0-9a-f-]+\\.jpg$`));
    expect(storage.uploads.get(started.upload.fields.key!)).toEqual({ contentType: 'image/jpeg', maxBytes: 2048 });

    // Nothing uploaded yet.
    await complete(inspector, started.attachment.id).expect(409);
    expect((await http().get(`/api/observations/${obsId}/attachments`).set(as(owner)).expect(200)).body).toHaveLength(0);

    storage.put(started.upload.fields.key!, 2048, 'image/jpeg');
    const ready = (await complete(inspector, started.attachment.id).expect(200)).body as Attachment;
    expect(ready.url).toMatch(/^memory:\/\/objects\//);

    const list = (await http().get(`/api/observations/${obsId}/attachments`).set(as(owner)).expect(200)).body as Attachment[];
    expect(list.map((a) => a.fileName)).toEqual(['guard-rail.jpg']);
    expect(list[0]!.uploadedBy.name).toBe('Lina');
  });

  it('rejects files that are not photos or are too large', async () => {
    await start(inspector, { contentType: 'application/pdf', fileName: 'x.pdf' }).expect(400);
    await start(inspector, { size: 11 * 1024 * 1024 }).expect(400);
  });

  it('throws away an upload that differs from what was declared', async () => {
    const started = (await start(inspector, { contentType: 'image/png', fileName: 'a.png', size: 500 }).expect(201)).body as AttachmentUpload;
    // Simulate storage that accepted a different type (the real POST policy would refuse it).
    storage.objects.set(started.upload.fields.key!, { size: 500, contentType: 'image/jpeg' });
    await complete(inspector, started.attachment.id).expect(422);
    expect(await storage.stat(started.upload.fields.key!)).toBeNull();
    await complete(inspector, started.attachment.id).expect(404);
  });

  it('lets only the uploader finish an upload', async () => {
    const started = (await start(inspector).expect(201)).body as AttachmentUpload;
    storage.put(started.upload.fields.key!, 2048, 'image/jpeg');
    await complete(owner, started.attachment.id).expect(403);
  });

  it('keeps viewers and other organisations out', async () => {
    const viewer = await addMember(app, owner, 'viewer');
    await start(viewer).expect(403);
    await http().get(`/api/observations/${obsId}/attachments`).set(as(viewer)).expect(200);

    const outsider = await signup(app, 'Elsewhere');
    await start(outsider).expect(404);
    await http().get(`/api/observations/${obsId}/attachments`).set(as(outsider)).expect(404);
  });

  it('lets the uploader or an admin remove a photo, and deletes the file', async () => {
    const other = await addMember(app, owner, 'inspector', 'Yusuf');
    const started = (await start(inspector, { fileName: 'remove-me.jpg' }).expect(201)).body as AttachmentUpload;
    storage.put(started.upload.fields.key!, 2048, 'image/jpeg');
    await complete(inspector, started.attachment.id).expect(200);

    await http().delete(`/api/attachments/${started.attachment.id}`).set(as(other)).expect(403);
    await http().delete(`/api/attachments/${started.attachment.id}`).set(as(owner)).expect(204);
    expect(await storage.stat(started.upload.fields.key!)).toBeNull();
  });

  it('caps the number of photos per observation', async () => {
    const site = await createSite(app, owner);
    const fresh = (await createObservation(app, owner, site.id).expect(201)).body.id as string;
    for (let i = 0; i < 12; i++) {
      await http().post(`/api/observations/${fresh}/attachments`).set(as(owner)).send({ fileName: `p${i}.jpg`, contentType: 'image/jpeg', size: 10 }).expect(201);
    }
    await http().post(`/api/observations/${fresh}/attachments`).set(as(owner)).send({ fileName: 'p12.jpg', contentType: 'image/jpeg', size: 10 }).expect(409);
  });
});
