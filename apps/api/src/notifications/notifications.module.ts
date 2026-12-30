import { Body, Controller, Get, Global, HttpCode, Injectable, Module, Post } from '@nestjs/common';
import { markReadSchema, type MarkReadInput, type Notification, type NotificationInbox } from '@fieldwatch/shared';
import { randomUUID } from 'node:crypto';
import { Auth, RequirePermission, type AuthContext } from '../auth/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { DbService, type Tx } from '../db/db.service';
import { notificationsCreated } from '../metrics/metrics';
import { RealtimeGateway } from '../realtime/realtime.gateway';

export interface NewNotification {
  userId: string;
  kind: Notification['kind'];
  observationId: string;
  body: string;
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly db: DbService,
    private readonly realtime: RealtimeGateway,
  ) {}

  /**
   * Create notifications inside the caller's transaction, and push each one to its
   * recipient only after commit. Nobody is notified about their own action.
   */
  async notify(tx: Tx, ctx: AuthContext, items: NewNotification[]): Promise<void> {
    for (const item of items) {
      if (item.userId === ctx.userId) continue;
      const n: Notification = {
        id: randomUUID(),
        kind: item.kind,
        body: item.body,
        observationId: item.observationId,
        actor: { id: ctx.userId, name: ctx.name },
        readAt: null,
        createdAt: new Date().toISOString(),
      };
      // No RETURNING: the row belongs to someone else, so the select policy would hide it.
      await tx.query(
        `insert into notifications (id, org_id, user_id, kind, observation_id, actor_id, body, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [n.id, ctx.orgId, item.userId, n.kind, n.observationId, ctx.userId, n.body, n.createdAt],
      );
      notificationsCreated.inc({ kind: n.kind });
      tx.afterCommit(() => this.realtime.emitToMember(ctx.orgId, item.userId, { type: 'notification.created', notification: n }));
    }
  }

  inbox(ctx: AuthContext): Promise<NotificationInbox> {
    // Row-level security limits these queries to the caller's own notifications.
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.query<{
        id: string;
        kind: Notification['kind'];
        body: string;
        observation_id: string;
        actor_id: string | null;
        actor_name: string | null;
        read_at: Date | null;
        created_at: Date;
      }>(
        `select n.id, n.kind, n.body, n.observation_id, n.actor_id, u.name as actor_name, n.read_at, n.created_at
         from notifications n left join users u on u.id = n.actor_id
         order by n.created_at desc limit 30`,
      );
      const unread = await tx.one<{ n: number }>('select count(*)::int as n from notifications where read_at is null');
      return {
        unread: unread?.n ?? 0,
        items: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          body: r.body,
          observationId: r.observation_id,
          actor: r.actor_id ? { id: r.actor_id, name: r.actor_name ?? '' } : null,
          readAt: r.read_at?.toISOString() ?? null,
          createdAt: r.created_at.toISOString(),
        })),
      };
    });
  }

  markRead(ctx: AuthContext, ids?: string[]): Promise<void> {
    return this.db.tenant(ctx, async (tx) => {
      if (ids) await tx.query('update notifications set read_at = now() where read_at is null and id = any($1::uuid[])', [ids]);
      else await tx.query('update notifications set read_at = now() where read_at is null');
    });
  }
}

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @RequirePermission('observation:read')
  inbox(@Auth() auth: AuthContext) {
    return this.notifications.inbox(auth);
  }

  @Post('read')
  @HttpCode(204)
  @RequirePermission('observation:read')
  markRead(@Auth() auth: AuthContext, @Body(new ZodPipe(markReadSchema)) body: MarkReadInput) {
    return this.notifications.markRead(auth, body.ids);
  }
}

@Global()
@Module({ controllers: [NotificationsController], providers: [NotificationsService], exports: [NotificationsService] })
export class NotificationsModule {}
