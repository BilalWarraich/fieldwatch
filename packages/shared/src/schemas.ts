import { z } from 'zod';
import { ROLES } from './roles';
import { CATEGORIES, SEVERITIES, STATUSES } from './workflow';

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const password = z.string().min(10, 'Use at least 10 characters').max(200);
const name = z.string().trim().min(1).max(120);
const uuid = z.uuid();

export const signupSchema = z.object({
  name,
  email,
  password,
  orgName: z.string().trim().min(2).max(120),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(200),
  orgId: uuid.optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const switchOrgSchema = z.object({ orgId: uuid });

export const siteSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{2,12}$/, '2-12 letters, digits or dashes'),
});
export type SiteInput = z.infer<typeof siteSchema>;

export const createObservationSchema = z.object({
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(5000).default(''),
  category: z.enum(CATEGORIES),
  severity: z.enum(SEVERITIES),
  siteId: uuid,
  assigneeId: uuid.nullable().optional(),
  dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
export type CreateObservationInput = z.infer<typeof createObservationSchema>;

export const updateObservationSchema = z
  .object({
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().max(5000),
    category: z.enum(CATEGORIES),
    severity: z.enum(SEVERITIES),
    siteId: uuid,
    dueAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateObservationInput = z.infer<typeof updateObservationSchema>;

export const transitionSchema = z.object({
  to: z.enum(STATUSES),
  note: z.string().trim().max(2000).optional(),
});
export type TransitionInput = z.infer<typeof transitionSchema>;

export const assignSchema = z.object({ assigneeId: uuid.nullable() });

export const commentSchema = z.object({ body: z.string().trim().min(1).max(4000) });

export const listObservationsQuery = z.object({
  status: z.enum(STATUSES).optional(),
  severity: z.enum(SEVERITIES).optional(),
  siteId: uuid.optional(),
  assigneeId: z.union([uuid, z.literal('me'), z.literal('none')]).optional(),
  overdue: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  q: z.string().trim().max(100).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListObservationsQuery = z.infer<typeof listObservationsQuery>;

export const inviteSchema = z.object({ email, role: z.enum(ROLES).exclude(['owner']) });
export type InviteInput = z.infer<typeof inviteSchema>;

export const acceptInviteSchema = z.object({
  token: z.string().min(20).max(200),
  name: name.optional(),
  password,
});
export type AcceptInviteInput = z.infer<typeof acceptInviteSchema>;

export const changeRoleSchema = z.object({ role: z.enum(ROLES) });

export const ATTACHMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_OBSERVATION = 12;

export const createAttachmentSchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(200)
    // Keep names readable but harmless wherever they're shown or used in headers.
    .transform((n) => n.replace(/[^\p{L}\p{N} ._()-]/gu, '_')),
  contentType: z.enum(ATTACHMENT_TYPES, { message: 'Photos must be JPEG, PNG or WebP' }),
  size: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES, { message: 'Photos can be up to 10 MB' }),
});
export type CreateAttachmentInput = z.infer<typeof createAttachmentSchema>;

export const forgotPasswordSchema = z.object({ email });
export const resetPasswordSchema = z.object({ token: z.string().min(20).max(200), password });
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/** Mark specific notifications read, or all of them when ids is omitted. */
export const markReadSchema = z.object({ ids: z.array(uuid).max(200).optional() }).default({});
export type MarkReadInput = z.infer<typeof markReadSchema>;

/**
 * Find @mentions of known members in a comment. Names can contain spaces, so match
 * against the member list rather than guessing where a name ends. Longest names first,
 * so "@Ana Maria" doesn't also count as "@Ana".
 */
export function findMentions<T extends { name: string }>(body: string, members: T[]): T[] {
  const lower = body.toLowerCase();
  const found: T[] = [];
  let rest = lower;
  for (const m of [...members].sort((a, b) => b.name.length - a.name.length)) {
    const token = `@${m.name.toLowerCase()}`;
    const at = rest.indexOf(token);
    if (at === -1) continue;
    const next = rest[at + token.length];
    if (next !== undefined && /[\p{L}\p{N}]/u.test(next)) continue;
    found.push(m);
    rest = rest.slice(0, at) + ' '.repeat(token.length) + rest.slice(at + token.length);
  }
  return found;
}
