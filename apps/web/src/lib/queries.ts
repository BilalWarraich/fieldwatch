import type {
  AuditEntry,
  Attachment,
  AttachmentUpload,
  Comment,
  CreatedInvite,
  CreateObservationInput,
  DashboardSummary,
  Invite,
  Member,
  NotificationInbox,
  Observation,
  Page,
  Role,
  Site,
  SiteInput,
  Status,
  UpdateObservationInput,
} from '@fieldwatch/shared';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export interface ObservationFilters {
  status?: Status;
  severity?: string;
  siteId?: string;
  assigneeId?: string;
  overdue?: boolean;
  q?: string;
}

export const keys = {
  observations: (f?: ObservationFilters) => (f ? ['observations', f] : ['observations']) as readonly unknown[],
  observation: (id: string) => ['observation', id] as const,
  comments: (id: string) => ['comments', id] as const,
  attachments: (id: string) => ['attachments', id] as const,
  dashboard: () => ['dashboard'] as const,
  sites: () => ['sites'] as const,
  members: () => ['members'] as const,
  invites: () => ['invites'] as const,
  audit: () => ['audit'] as const,
  notifications: () => ['notifications'] as const,
};

export function qs(f: ObservationFilters & { limit?: number; cursor?: string }): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** The CSV export takes the same filters as the list, minus paging. */
export const exportPath = (f: ObservationFilters) => `/observations/export.csv${qs(f)}`;

/** The board loads one page of up to 200 recent items for the current filters. */
export const useObservations = (f: ObservationFilters) =>
  useQuery({
    queryKey: keys.observations(f),
    queryFn: () => api<Page<Observation>>(`/observations${qs({ ...f, limit: 200 })}`),
    placeholderData: keepPreviousData,
  });

/** The list view pages through everything with the keyset cursor. */
export const useObservationPages = (f: ObservationFilters) =>
  useInfiniteQuery({
    queryKey: [...keys.observations(f), 'pages'],
    queryFn: ({ pageParam }) => api<Page<Observation>>(`/observations${qs({ ...f, limit: 25, cursor: pageParam })}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export const useObservation = (id: string) =>
  useQuery({ queryKey: keys.observation(id), queryFn: () => api<Observation>(`/observations/${id}`) });

/** Download links are signed for five minutes, so refetch a little before they lapse. */
export const useAttachments = (id: string) =>
  useQuery({ queryKey: keys.attachments(id), queryFn: () => api<Attachment[]>(`/observations/${id}/attachments`), staleTime: 240_000, refetchInterval: 240_000 });

/**
 * Three steps: ask the API for a signed upload, send the file straight to storage, then
 * ask the API to check it. The file never passes through our servers.
 */
export async function uploadPhoto(observationId: string, file: File): Promise<Attachment> {
  const { attachment, upload } = await api<AttachmentUpload>(`/observations/${observationId}/attachments`, {
    method: 'POST',
    body: { fileName: file.name, contentType: file.type, size: file.size },
  });
  if (upload.url.startsWith('memory://')) {
    throw new Error('Photo uploads need object storage. Run the API with STORAGE_DRIVER=s3 (Docker Compose does).');
  }
  const form = new FormData();
  for (const [k, v] of Object.entries(upload.fields)) form.append(k, v);
  form.append('file', file);
  const res = await fetch(upload.url, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`Storage refused the upload (${res.status})`);
  return api<Attachment>(`/attachments/${attachment.id}/complete`, { method: 'POST' });
}

export function useUploadPhoto(observationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => uploadPhoto(observationId, file),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.attachments(observationId) }),
  });
}

export function useRemoveAttachment(observationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/attachments/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.attachments(observationId) }),
  });
}

export const useComments = (id: string) =>
  useQuery({ queryKey: keys.comments(id), queryFn: () => api<Comment[]>(`/observations/${id}/comments`) });

export const useDashboard = () => useQuery({ queryKey: keys.dashboard(), queryFn: () => api<DashboardSummary>('/dashboard') });
export const useSites = () => useQuery({ queryKey: keys.sites(), queryFn: () => api<Site[]>('/sites') });
export const useMembers = () => useQuery({ queryKey: keys.members(), queryFn: () => api<Member[]>('/members') });
export const useInvites = (enabled: boolean) =>
  useQuery({ queryKey: keys.invites(), queryFn: () => api<Invite[]>('/invites'), enabled });
export const useAudit = () =>
  useInfiniteQuery({
    queryKey: keys.audit(),
    queryFn: ({ pageParam }) => api<Page<AuditEntry>>(`/audit${pageParam ? `?cursor=${pageParam}` : ''}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

function useInvalidate() {
  const qc = useQueryClient();
  return (...queryKeys: (readonly unknown[])[]) => Promise.all(queryKeys.map((queryKey) => qc.invalidateQueries({ queryKey })));
}

export function useCreateObservation() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (body: CreateObservationInput) => api<Observation>('/observations', { method: 'POST', body }),
    onSuccess: () => invalidate(keys.observations(), keys.dashboard(), keys.sites()),
  });
}

export function useUpdateObservation(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ version, ...body }: UpdateObservationInput & { version: number }) =>
      api<Observation>(`/observations/${id}`, { method: 'PATCH', body, ifMatch: version }),
    onSuccess: (o) => {
      qc.setQueryData(keys.observation(id), o);
      void qc.invalidateQueries({ queryKey: keys.observations() });
    },
  });
}

/**
 * Optimistic transition: the card moves on the board immediately, and moves back if the
 * server says no (wrong role, or someone else moved it first).
 */
export function useTransition() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, to, note }: { id: string; to: Status; note?: string }) =>
      api<Observation>(`/observations/${id}/transitions`, { method: 'POST', body: { to, note } }),
    onMutate: async ({ id, to }) => {
      await qc.cancelQueries({ queryKey: keys.observations() });
      const snapshot = qc.getQueriesData<Page<Observation>>({ queryKey: keys.observations() });
      qc.setQueriesData<Page<Observation>>({ queryKey: keys.observations() }, (page) =>
        page?.items ? { ...page, items: page.items.map((o) => (o.id === id ? { ...o, status: to } : o)) } : page,
      );
      return { snapshot };
    },
    onError: (_err, _vars, ctx) => ctx?.snapshot.forEach(([key, data]) => qc.setQueryData(key, data)),
    onSuccess: (o) => qc.setQueryData(keys.observation(o.id), o),
    onSettled: (_o, _e, { id }) =>
      Promise.all([
        qc.invalidateQueries({ queryKey: keys.observations() }),
        qc.invalidateQueries({ queryKey: keys.comments(id) }),
        qc.invalidateQueries({ queryKey: keys.dashboard() }),
      ]),
  });
}

export function useAssign(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (assigneeId: string | null) => api<Observation>(`/observations/${id}/assignee`, { method: 'PUT', body: { assigneeId } }),
    onSuccess: (o) => {
      qc.setQueryData(keys.observation(id), o);
      void qc.invalidateQueries({ queryKey: keys.observations() });
      void qc.invalidateQueries({ queryKey: keys.comments(id) });
    },
  });
}

export function useAddComment(id: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (body: string) => api<Comment>(`/observations/${id}/comments`, { method: 'POST', body: { body } }),
    onSuccess: () => invalidate(keys.comments(id), keys.observation(id)),
  });
}

export function useCreateSite() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (body: SiteInput) => api<Site>('/sites', { method: 'POST', body }),
    onSuccess: () => invalidate(keys.sites()),
  });
}

export function useInvite() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (body: { email: string; role: Exclude<Role, 'owner'> }) => api<CreatedInvite>('/invites', { method: 'POST', body }),
    onSuccess: () => invalidate(keys.invites(), keys.audit()),
  });
}

export function useRevokeInvite() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/invites/${id}`, { method: 'DELETE' }),
    onSuccess: () => invalidate(keys.invites()),
  });
}

export function useChangeRole() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) => api<Member>(`/members/${userId}`, { method: 'PATCH', body: { role } }),
    onSuccess: () => invalidate(keys.members(), keys.audit()),
  });
}

export const useNotifications = () =>
  useQuery({ queryKey: keys.notifications(), queryFn: () => api<NotificationInbox>('/notifications'), staleTime: 60_000 });

/** Mark notifications read (all of them when no ids are given), updating the badge at once. */
export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[] | undefined) => api<void>('/notifications/read', { method: 'POST', body: ids ? { ids } : {} }),
    onMutate: (ids) => {
      const now = new Date().toISOString();
      qc.setQueryData<NotificationInbox>(keys.notifications(), (inbox) => {
        if (!inbox) return inbox;
        const items = inbox.items.map((n) => (!n.readAt && (!ids || ids.includes(n.id)) ? { ...n, readAt: now } : n));
        const cleared = inbox.items.filter((n) => !n.readAt).length - items.filter((n) => !n.readAt).length;
        return { items, unread: ids ? Math.max(0, inbox.unread - cleared) : 0 };
      });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.notifications() }),
  });
}

export function useRemoveMember() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (userId: string) => api<void>(`/members/${userId}`, { method: 'DELETE' }),
    onSuccess: () => invalidate(keys.members(), keys.observations()),
  });
}
