import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addMember, createObservation, createSite, signup, startApp, type TestUser } from './helpers';

/** Parse the export with a tiny RFC 4180 reader so the assertions see what a spreadsheet sees. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += c;
  }
  return rows;
}

describe('CSV export', () => {
  let app: INestApplication;
  let owner: TestUser;
  let siteId: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app } = await startApp());
    owner = await signup(app, 'Export Co');
    siteId = (await createSite(app, owner, 'EXP')).id;
    await createObservation(app, owner, siteId, { title: 'Ladder, broken "rung"', severity: 'low' }).expect(201);
    await createObservation(app, owner, siteId, { title: '=HYPERLINK("http://evil.test")', description: 'line one\nline two' }).expect(201);
    await createObservation(app, owner, siteId, { title: 'Exposed wiring', severity: 'critical' }).expect(201);
  });
  afterAll(() => app.close());

  const exportCsv = (user: TestUser, query = '') =>
    http().get(`/api/observations/export.csv${query}`).set('authorization', `Bearer ${user.token}`).buffer(true).parse((res, cb) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (data += chunk));
      res.on('end', () => cb(null, data));
    });

  it('downloads every observation as a CSV attachment', async () => {
    const res = await exportCsv(owner).expect(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="observations-\d{4}-\d{2}-\d{2}\.csv"$/);
    const rows = parseCsv(res.body as string);
    expect(rows[0]).toEqual(['Ref', 'Title', 'Category', 'Severity', 'Status', 'Site', 'Site code', 'Reported by', 'Assignee', 'Due', 'Resolved', 'Created', 'Description']);
    expect(rows).toHaveLength(4);
  });

  it('escapes commas, quotes and line breaks, and defuses formulas', async () => {
    const rows = parseCsv((await exportCsv(owner).expect(200)).body as string);
    const titles = rows.slice(1).map((r) => r[1]);
    expect(titles).toContain('Ladder, broken "rung"');
    expect(titles).toContain('\'=HYPERLINK("http://evil.test")');
    expect(rows.some((r) => r[12] === 'line one\nline two')).toBe(true);
  });

  it('applies the same filters as the list', async () => {
    const rows = parseCsv((await exportCsv(owner, '?severity=critical').expect(200)).body as string);
    expect(rows.slice(1).map((r) => r[1])).toEqual(['Exposed wiring']);
  });

  it("only ever contains the caller's organisation", async () => {
    const other = await signup(app, 'Someone Else');
    const rows = parseCsv((await exportCsv(other).expect(200)).body as string);
    expect(rows).toHaveLength(1);
  });

  it('is available to read-only members and requires sign-in', async () => {
    const viewer = await addMember(app, owner, 'viewer');
    await exportCsv(viewer).expect(200);
    await http().get('/api/observations/export.csv').expect(401);
  });
});
