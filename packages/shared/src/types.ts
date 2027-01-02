import type { Role } from './roles';
import type { Category, Severity, Status } from './workflow';

/** Shapes the API returns. Dates are ISO strings on the wire. */

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  role: Role;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

export interface Session {
  accessToken: string;
  expiresIn: number;
  user: SessionUser;
  org: OrgSummary;
  orgs: OrgSummary[];
}

export interface Site {
  id: string;
  name: string;
  code: string;
  openCount: number;
}

export interface PersonRef {
  id: string;
  name: string;
}

export interface Observation {
  id: string;
  number: number;
  ref: string;
  title: string;
  description: string;
  category: Category;
  severity: Severity;
  status: Status;
  site: { id: string; name: string; code: string };
  reportedBy: PersonRef;
  assignee: PersonRef | null;
  dueAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  commentCount: number;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Comment {
  id: string;
  body: string;
  author: PersonRef;
  createdAt: string;
  kind: 'comment' | 'status_change';
}

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}

export interface Invite {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
  createdAt: string;
  invitedBy: PersonRef;
}

export interface CreatedInvite extends Invite {
  /** Email delivery is stubbed: the API returns the accept link so an admin can share it. */
  acceptUrl: string;
}

export interface AuditEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actor: PersonRef | null;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface DashboardSummary {
  byStatus: Record<Status, number>;
  bySeverity: Record<Severity, number>;
  overdue: number;
  openCritical: number;
  meanHoursToResolve: number | null;
  trend: { day: string; reported: number; resolved: number }[];
  bySite: { siteId: string; name: string; code: string; open: number }[];
}

export interface Attachment {
  id: string;
  fileName: string;
  contentType: string;
  size: number;
  uploadedBy: PersonRef;
  createdAt: string;
  /** Short-lived signed link, only on ready attachments. */
  url?: string;
}

export interface AttachmentUpload {
  attachment: Attachment;
  upload: { url: string; fields: Record<string, string> };
}

export interface Notification {
  id: string;
  kind: 'assigned' | 'mentioned';
  body: string;
  observationId: string;
  actor: PersonRef | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationInbox {
  items: Notification[];
  unread: number;
}

/**
 * Realtime events. Most go to everyone in an organisation's room; notification.created
 * goes only to the member it is for.
 */
export type RealtimeEvent =
  | { type: 'observation.created'; observation: Observation; actor: PersonRef }
  | { type: 'observation.updated'; observation: Observation; actor: PersonRef; change: string }
  | { type: 'comment.created'; observationId: string; ref: string; comment: Comment; actor: PersonRef }
  | { type: 'notification.created'; notification: Notification }
  | { type: 'session.expired' }
  | { type: 'presence'; online: PersonRef[] };

export const REALTIME_CHANNEL = 'fw:event';
