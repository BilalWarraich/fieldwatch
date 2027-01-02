import { randomBytes } from 'node:crypto';
import { MemoryStorage, S3Storage } from './storage';

describe('S3Storage', () => {
  // Signing is local: no S3 service is contacted in these tests.
  const storage = new S3Storage({
    endpoint: 'http://storage:9000',
    publicEndpoint: 'http://localhost:9000',
    region: 'us-east-1',
    bucket: 'attachments',
    accessKeyId: randomBytes(8).toString('hex'),
    secretAccessKey: randomBytes(16).toString('hex'),
  });

  it('signs uploads for the public endpoint with a size range and exact content type', async () => {
    const target = await storage.presignUpload('org/obs/att.jpg', 'image/jpeg', 1234);
    expect(target.url).toBe('http://localhost:9000/attachments');
    expect(target.fields.key).toBe('org/obs/att.jpg');
    expect(target.fields['Content-Type']).toBe('image/jpeg');
    const policy = JSON.parse(Buffer.from(target.fields.Policy!, 'base64').toString('utf8')) as { conditions: unknown[] };
    expect(policy.conditions).toEqual(expect.arrayContaining([['content-length-range', 1, 1234], ['eq', '$Content-Type', 'image/jpeg']]));
  });

  it('signs short-lived downloads for the public endpoint', async () => {
    const url = new URL(await storage.presignDownload('org/obs/att.jpg', 'scaffold "east".jpg'));
    expect(url.origin).toBe('http://localhost:9000');
    expect(url.pathname).toBe('/attachments/org/obs/att.jpg');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('response-content-disposition')).toBe('inline; filename="scaffold east.jpg"');
  });
});

describe('S3Storage.ensureBucket', () => {
  function withResponses(...responses: Array<unknown>) {
    const s = new S3Storage({
      endpoint: 'http://storage:9000',
      publicEndpoint: 'http://localhost:9000',
      region: 'us-east-1',
      bucket: 'attachments',
      accessKeyId: randomBytes(8).toString('hex'),
      secretAccessKey: randomBytes(16).toString('hex'),
    });
    const sent: string[] = [];
    const send = jest.fn(async (cmd: { constructor: { name: string } }) => {
      sent.push(cmd.constructor.name);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    });
    (s as unknown as { internal: { send: typeof send } }).internal.send = send;
    return { s, sent };
  }
  const s3Error = (name: string, status: number) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });

  it('does nothing when the bucket exists', async () => {
    const { s, sent } = withResponses({});
    await s.ensureBucket();
    expect(sent).toEqual(['HeadBucketCommand']);
  });

  it('creates a missing bucket', async () => {
    const { s, sent } = withResponses(s3Error('NotFound', 404), {});
    await s.ensureBucket();
    expect(sent).toEqual(['HeadBucketCommand', 'CreateBucketCommand']);
  });

  it('tolerates another replica creating it first', async () => {
    const { s } = withResponses(s3Error('NotFound', 404), s3Error('BucketAlreadyOwnedByYou', 409));
    await expect(s.ensureBucket()).resolves.toBeUndefined();
  });

  it('fails loudly on bad credentials instead of trying to create', async () => {
    const { s, sent } = withResponses(s3Error('Forbidden', 403));
    await expect(s.ensureBucket()).rejects.toThrow('Forbidden');
    expect(sent).toEqual(['HeadBucketCommand']);
  });
});

describe('MemoryStorage', () => {
  it('enforces the signed upload policy', async () => {
    const mem = new MemoryStorage();
    await mem.presignUpload('k', 'image/png', 100);
    expect(() => mem.put('k', 101, 'image/png')).toThrow(/policy/);
    expect(() => mem.put('k', 50, 'image/jpeg')).toThrow(/policy/);
    expect(() => mem.put('other', 50, 'image/png')).toThrow(/no upload/);
    mem.put('k', 50, 'image/png');
    expect(await mem.stat('k')).toEqual({ size: 50, contentType: 'image/png' });
  });
});
