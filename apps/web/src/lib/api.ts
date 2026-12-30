import type { Session } from '@fieldwatch/shared';

/**
 * Fetch wrapper.
 *
 * The access token lives only in memory (never localStorage, where any injected script
 * could read it). The refresh token is an httpOnly cookie the browser sends to
 * /api/auth/refresh. On a 401 we refresh once and retry. Concurrent 401s share one
 * refresh, because refresh tokens rotate: two parallel refreshes would look like a
 * replay attack and revoke the session.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: { message?: string | string[]; issues?: { path: string; message: string }[]; current?: unknown } | null,
  ) {
    const msg = Array.isArray(body?.message) ? body.message.join(', ') : body?.message;
    super(msg ?? `Request failed (${status})`);
  }
}

let accessToken: string | null = null;
let refreshing: Promise<Session | null> | null = null;
const listeners = new Set<(s: Session | null) => void>();

export const getAccessToken = () => accessToken;

export function onSessionChange(fn: (s: Session | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setSession(s: Session | null): void {
  accessToken = s?.accessToken ?? null;
  for (const fn of listeners) fn(s);
}

async function parse(res: Response): Promise<unknown> {
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** Refresh the session; optionally switch organisation. Single-flight. */
export function refreshSession(orgId?: string): Promise<Session | null> {
  if (refreshing && !orgId) return refreshing;
  const run = (async () => {
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fieldwatch' },
      body: JSON.stringify(orgId ? { orgId } : {}),
    });
    if (res.status === 401) {
      setSession(null);
      return null;
    }
    const body = await parse(res);
    if (!res.ok) throw new ApiError(res.status, body as ApiError['body']);
    setSession(body as Session);
    return body as Session;
  })().finally(() => {
    if (refreshing === run) refreshing = null;
  });
  refreshing = run;
  return run;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  ifMatch?: number;
}

export async function api<T>(path: string, opts: RequestOptions = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  if (opts.ifMatch !== undefined) headers['if-match'] = `"${opts.ifMatch}"`;

  const res = await fetch(`/api${path}`, {
    method: opts.method ?? 'GET',
    headers,
    credentials: 'include',
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });

  if (res.status === 401 && !retried && !path.startsWith('/auth/')) {
    const session = await refreshSession();
    if (session) return api<T>(path, opts, true);
  }
  const body = await parse(res);
  if (!res.ok) throw new ApiError(res.status, body as ApiError['body']);
  return body as T;
}

/**
 * Download an authenticated file. A plain <a href> can't send the bearer token, so
 * fetch it, then hand the blob to the browser with the server's file name.
 */
export async function download(path: string, retried = false): Promise<void> {
  const res = await fetch(`/api${path}`, {
    headers: accessToken ? { authorization: `Bearer ${accessToken}` } : {},
    credentials: 'include',
  });
  if (res.status === 401 && !retried && (await refreshSession())) return download(path, true);
  if (!res.ok) throw new ApiError(res.status, (await parse(res).catch(() => null)) as ApiError['body']);
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'download';
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const authApi = {
  login: (email: string, password: string) => api<Session>('/auth/login', { method: 'POST', body: { email, password } }),
  signup: (body: { name: string; email: string; password: string; orgName: string }) =>
    api<Session>('/auth/signup', { method: 'POST', body }),
  logout: () => api<void>('/auth/logout', { method: 'POST' }),
  previewInvite: (token: string) =>
    api<{ orgName: string; email: string; role: string; existingUser: boolean }>(`/auth/invites/${encodeURIComponent(token)}`),
  acceptInvite: (body: { token: string; name?: string; password: string }) =>
    api<Session>('/auth/invites/accept', { method: 'POST', body }),
  forgotPassword: (email: string) => api<{ message: string }>('/auth/password/forgot', { method: 'POST', body: { email } }),
  resetPassword: (token: string, password: string) => api<void>('/auth/password/reset', { method: 'POST', body: { token, password } }),
};
