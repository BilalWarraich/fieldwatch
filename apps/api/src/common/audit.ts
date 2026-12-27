import type { AuthContext } from '../auth/decorators';
import type { Tx } from '../db/db.service';

/** Write an audit entry in the same transaction as the change it describes. */
export async function audit(
  tx: Tx,
  ctx: Pick<AuthContext, 'orgId' | 'userId'>,
  action: string,
  entityType: string,
  entityId: string | null,
  data: Record<string, unknown> = {},
): Promise<void> {
  await tx.query(
    `insert into audit_log (org_id, actor_id, action, entity_type, entity_id, data)
     values ($1, $2, $3, $4, $5, $6)`,
    [ctx.orgId, ctx.userId, action, entityType, entityId, JSON.stringify(data)],
  );
}
