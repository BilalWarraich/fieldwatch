import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, download, getAccessToken, setSession } from './api';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const session = (token: string) => ({
  accessToken: token,
  expiresIn: 900,
  user: { id: 'u', email: 'a@b.c', name: 'A' },
  org: { id: 'o', name: 'Org', slug: 'org', role: 'owner' as const },
  orgs: [],
});

afterEach(() => {
  vi.restoreAllMocks();
  setSession(null);
});

describe('api client', () => {
  it('refreshes once for many concurrent 401s, then retries each request', async () => {
    setSession(session('expired'));
    let refreshes = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/auth/refresh') {
        refreshes++;
        await new Promise((r) => setTimeout(r, 10));
        return json(200, session('fresh'));
      }
      const auth = (init?.headers as Record<string, string>).authorization;
      return auth === 'Bearer fresh' ? json(200, { ok: url }) : json(401, { message: 'expired' });
    });

    const results = await Promise.all([api('/a'), api('/b'), api('/c')]);
    expect(results).toEqual([{ ok: '/api/a' }, { ok: '/api/b' }, { ok: '/api/c' }]);
    // Refresh tokens rotate: a second parallel refresh would be treated as token theft.
    expect(refreshes).toBe(1);
    expect(getAccessToken()).toBe('fresh');
  });

  it('signs out when the refresh itself is rejected', async () => {
    setSession(session('expired'));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(401, { message: 'nope' }));
    await expect(api('/x')).rejects.toBeInstanceOf(ApiError);
    expect(getAccessToken()).toBeNull();
  });

  it('sends If-Match for versioned writes and surfaces conflicts', async () => {
    setSession(session('t'));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(409, { message: 'Someone else changed this', current: { version: 4 } }));
    const err = (await api('/observations/1', { method: 'PATCH', body: { title: 'x' }, ifMatch: 3 }).catch((e: unknown) => e)) as ApiError;
    expect((fetchMock.mock.calls[0]![1]!.headers as Record<string, string>)['if-match']).toBe('"3"');
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(409);
    expect(err.body?.current).toEqual({ version: 4 });
  });
});

describe('download', () => {
  it('fetches with the bearer token and saves under the server file name', async () => {
    setSession(session('t'));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Ref,Title\r\n', { status: 200, headers: { 'content-disposition': 'attachment; filename="observations-2026-12-30.csv"' } }),
    );
    const createUrl = vi.fn(() => 'blob:x');
    URL.createObjectURL = createUrl;
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    await download('/observations/export.csv?severity=high');

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/observations/export.csv?severity=high');
    expect((fetchMock.mock.calls[0]![1]!.headers as Record<string, string>).authorization).toBe('Bearer t');
    expect(createUrl).toHaveBeenCalledOnce();
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('observations-2026-12-30.csv');
  });
});
