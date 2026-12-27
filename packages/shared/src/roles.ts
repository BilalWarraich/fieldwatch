/**
 * Roles and permissions.
 *
 * This file is the single source of truth for authorisation. The API enforces it
 * (PermissionsGuard + per-record ownership checks) and the web app imports the same
 * table to decide what to render. The UI check is a convenience; the API check is
 * the security boundary.
 */

export const ROLES = ['owner', 'admin', 'inspector', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'observation:read',
  'observation:create',
  'observation:update',
  'observation:assign',
  'observation:close',
  'comment:create',
  'site:manage',
  'member:read',
  'member:manage',
  'audit:read',
  'org:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const MATRIX: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: [
    'observation:read',
    'observation:create',
    'observation:update',
    'observation:assign',
    'observation:close',
    'comment:create',
    'site:manage',
    'member:read',
    'member:manage',
    'audit:read',
  ],
  inspector: [
    'observation:read',
    'observation:create',
    'observation:update',
    'comment:create',
    'member:read',
  ],
  viewer: ['observation:read', 'member:read'],
};

const ROLE_SETS: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set(MATRIX.owner),
  admin: new Set(MATRIX.admin),
  inspector: new Set(MATRIX.inspector),
  viewer: new Set(MATRIX.viewer),
};

export function can(role: Role | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_SETS[role].has(permission);
}

export function permissionsFor(role: Role): readonly Permission[] {
  return MATRIX[role];
}

/** Higher number = more privileged. Used for "you can only manage people below you". */
export const ROLE_RANK: Record<Role, number> = { owner: 3, admin: 2, inspector: 1, viewer: 0 };

/**
 * Can `actor` give `target` the role `next`? Owners can do anything except demote the
 * last owner (enforced in the API, which can count owners). Admins can only manage
 * inspectors and viewers, and only hand out those roles.
 */
export function canChangeRole(actor: Role, targetCurrent: Role, next: Role): boolean {
  if (!can(actor, 'member:manage')) return false;
  if (actor === 'owner') return true;
  return ROLE_RANK[targetCurrent] < ROLE_RANK[actor] && ROLE_RANK[next] < ROLE_RANK[actor];
}

export function canInviteAs(actor: Role, role: Role): boolean {
  if (!can(actor, 'member:manage')) return false;
  if (actor === 'owner') return true;
  return ROLE_RANK[role] < ROLE_RANK[actor];
}
