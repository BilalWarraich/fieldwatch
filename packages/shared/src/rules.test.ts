import { describe, expect, it } from 'vitest';
import {
  allowedTargets,
  can,
  canChangeRole,
  canEditObservation,
  canInviteAs,
  canTransition,
  createObservationSchema,
  isOverdue,
  isValidEdge,
  PERMISSIONS,
  ROLES,
  type Actor,
  type ObservationRef,
} from './index';

const owner: Actor = { userId: 'u-owner', role: 'owner' };
const admin: Actor = { userId: 'u-admin', role: 'admin' };
const inspector: Actor = { userId: 'u-insp', role: 'inspector' };
const viewer: Actor = { userId: 'u-view', role: 'viewer' };

const obs = (o: Partial<ObservationRef> = {}): ObservationRef => ({
  status: 'open',
  reportedBy: 'u-someone',
  assigneeId: null,
  ...o,
});

describe('permission matrix', () => {
  it('gives owners every permission', () => {
    for (const p of PERMISSIONS) expect(can('owner', p)).toBe(true);
  });

  it('keeps viewers read-only', () => {
    expect(can('viewer', 'observation:read')).toBe(true);
    expect(can('viewer', 'observation:create')).toBe(false);
    expect(can('viewer', 'comment:create')).toBe(false);
  });

  it('only lets owners manage the organisation itself', () => {
    expect(ROLES.filter((r) => can(r, 'org:manage'))).toEqual(['owner']);
  });

  it('denies everything without a role', () => {
    expect(can(null, 'observation:read')).toBe(false);
  });
});

describe('role management', () => {
  it('lets admins manage only roles below them', () => {
    expect(canChangeRole('admin', 'viewer', 'inspector')).toBe(true);
    expect(canChangeRole('admin', 'viewer', 'admin')).toBe(false);
    expect(canChangeRole('admin', 'admin', 'viewer')).toBe(false);
    expect(canChangeRole('admin', 'owner', 'viewer')).toBe(false);
  });

  it('lets owners manage anyone', () => {
    expect(canChangeRole('owner', 'admin', 'viewer')).toBe(true);
    expect(canInviteAs('owner', 'admin')).toBe(true);
  });

  it('stops inspectors managing anyone', () => {
    expect(canChangeRole('inspector', 'viewer', 'viewer')).toBe(false);
    expect(canInviteAs('inspector', 'viewer')).toBe(false);
    expect(canInviteAs('admin', 'admin')).toBe(false);
  });
});

describe('corrective-action workflow', () => {
  it('lets the reporter start work but not resolve unassigned work', () => {
    const o = obs({ reportedBy: inspector.userId });
    expect(allowedTargets(inspector, o)).toEqual(['in_progress']);
    expect(canTransition(inspector, { ...o, status: 'in_progress' }, 'resolved')).toBe(false);
  });

  it('lets the assignee resolve but only a manager close', () => {
    const o = obs({ status: 'resolved', assigneeId: inspector.userId });
    expect(canTransition(inspector, { ...o, status: 'in_progress' }, 'resolved')).toBe(true);
    expect(canTransition(inspector, o, 'closed')).toBe(false);
    expect(canTransition(admin, o, 'closed')).toBe(true);
  });

  it('gives an unrelated inspector no transitions', () => {
    expect(allowedTargets(inspector, obs())).toEqual([]);
  });

  it('gives viewers no transitions even if assigned', () => {
    expect(allowedTargets(viewer, obs({ assigneeId: viewer.userId }))).toEqual([]);
  });

  it('only lets managers reopen closed items', () => {
    const closed = obs({ status: 'closed', reportedBy: inspector.userId });
    expect(allowedTargets(inspector, closed)).toEqual([]);
    expect(allowedTargets(owner, closed)).toEqual(['open']);
  });

  it('rejects edges that do not exist', () => {
    expect(isValidEdge('open', 'closed')).toBe(false);
    expect(canTransition(owner, obs(), 'closed')).toBe(false);
  });

  it('freezes closed observations for editing', () => {
    expect(canEditObservation(owner, obs({ status: 'closed' }))).toBe(false);
    expect(canEditObservation(inspector, obs({ reportedBy: inspector.userId }))).toBe(true);
    expect(canEditObservation(inspector, obs())).toBe(false);
  });
});

describe('overdue', () => {
  const now = new Date('2026-06-10T12:00:00Z');
  it('counts open work past its due date', () => {
    expect(isOverdue({ status: 'open', dueAt: '2026-06-09T00:00:00Z' }, now)).toBe(true);
    expect(isOverdue({ status: 'open', dueAt: '2026-06-11T00:00:00Z' }, now)).toBe(false);
  });
  it('ignores resolved work and missing dates', () => {
    expect(isOverdue({ status: 'resolved', dueAt: '2026-06-01T00:00:00Z' }, now)).toBe(false);
    expect(isOverdue({ status: 'open', dueAt: null }, now)).toBe(false);
  });
});

describe('schemas', () => {
  it('normalises and validates new observations', () => {
    const parsed = createObservationSchema.parse({
      title: '  Missing guard rail  ',
      category: 'unsafe_condition',
      severity: 'high',
      siteId: '6f1f0c52-4c1b-4d4e-9d8a-1f2a3b4c5d6e',
    });
    expect(parsed.title).toBe('Missing guard rail');
    expect(parsed.description).toBe('');
  });

  it('rejects unknown severities', () => {
    const r = createObservationSchema.safeParse({
      title: 'Spill',
      category: 'unsafe_condition',
      severity: 'apocalyptic',
      siteId: '6f1f0c52-4c1b-4d4e-9d8a-1f2a3b4c5d6e',
    });
    expect(r.success).toBe(false);
  });
});
