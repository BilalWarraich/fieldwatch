import { can, type Role } from './roles';

export const STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;
export type Status = (typeof STATUSES)[number];

export const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const CATEGORIES = ['unsafe_act', 'unsafe_condition', 'near_miss', 'positive'] as const;
export type Category = (typeof CATEGORIES)[number];

export const STATUS_LABEL: Record<Status, string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
};

export const CATEGORY_LABEL: Record<Category, string> = {
  unsafe_act: 'Unsafe act',
  unsafe_condition: 'Unsafe condition',
  near_miss: 'Near miss',
  positive: 'Positive observation',
};

/** Days until a corrective action is due, by severity, when the reporter gives no date. */
export const DEFAULT_DUE_DAYS: Record<Severity, number> = { low: 30, medium: 14, high: 7, critical: 1 };

export interface Actor {
  userId: string;
  role: Role;
}

export interface ObservationRef {
  status: Status;
  reportedBy: string;
  assigneeId: string | null;
}

type Who = 'manager' | 'assignee' | 'reporter';

/**
 * The corrective-action workflow as data. Each edge lists who may take it.
 * "manager" means anyone holding observation:assign (owner, admin).
 */
const TRANSITIONS: Record<Status, Partial<Record<Status, readonly Who[]>>> = {
  open: { in_progress: ['manager', 'assignee', 'reporter'] },
  in_progress: { open: ['manager', 'assignee'], resolved: ['manager', 'assignee'] },
  // Verification: a manager closes, or the item goes back to work.
  resolved: { closed: ['manager'], in_progress: ['manager', 'reporter'] },
  closed: { open: ['manager'] },
};

function rolesOf(actor: Actor, obs: ObservationRef): Set<Who> {
  const who = new Set<Who>();
  if (can(actor.role, 'observation:assign')) who.add('manager');
  if (obs.assigneeId === actor.userId) who.add('assignee');
  if (obs.reportedBy === actor.userId) who.add('reporter');
  return who;
}

export function allowedTargets(actor: Actor, obs: ObservationRef): Status[] {
  if (!can(actor.role, 'observation:update')) return [];
  const who = rolesOf(actor, obs);
  const edges = TRANSITIONS[obs.status];
  return (Object.keys(edges) as Status[]).filter((to) => edges[to]?.some((w) => who.has(w)));
}

export function canTransition(actor: Actor, obs: ObservationRef, to: Status): boolean {
  return allowedTargets(actor, obs).includes(to);
}

export function isValidEdge(from: Status, to: Status): boolean {
  return Boolean(TRANSITIONS[from][to]);
}

/** Managers can edit anything that is not closed; inspectors only what they reported or own. */
export function canEditObservation(actor: Actor, obs: ObservationRef): boolean {
  if (!can(actor.role, 'observation:update')) return false;
  if (obs.status === 'closed') return false;
  if (can(actor.role, 'observation:assign')) return true;
  return obs.reportedBy === actor.userId || obs.assigneeId === actor.userId;
}

export function isOverdue(o: { status: Status; dueAt: string | null }, now = new Date()): boolean {
  if (!o.dueAt) return false;
  if (o.status === 'resolved' || o.status === 'closed') return false;
  return new Date(o.dueAt).getTime() < now.getTime();
}
