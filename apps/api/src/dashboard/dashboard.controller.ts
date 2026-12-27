import { BadRequestException, Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { SEVERITIES, STATUSES, type AuditEntry, type DashboardSummary, type Page, type Severity, type Status } from '@fieldwatch/shared';
import { Auth, RequirePermission, type AuthContext } from '../auth/decorators';
import { DbService } from '../db/db.service';

@Injectable()
export class DashboardService {
  constructor(private readonly db: DbService) {}

  summary(ctx: AuthContext, days = 14): Promise<DashboardSummary> {
    return this.db.tenant(ctx, async (tx) => {
      // Sequential on purpose: one transaction means one connection, and pg runs one query at a time.
      const counts = await tx.query<{ status: Status; severity: Severity; n: number }>(
          'select status, severity, count(*)::int as n from observations group by status, severity',
        );
      const totals = await tx.one<{ overdue: number; open_critical: number; mttr_hours: number | null }>(
          `select
             count(*) filter (where due_at < now() and status in ('open', 'in_progress'))::int as overdue,
             count(*) filter (where severity = 'critical' and status in ('open', 'in_progress'))::int as open_critical,
             (avg(extract(epoch from resolved_at - created_at)) filter (where resolved_at is not null) / 3600)::float as mttr_hours
           from observations`,
        );
      // generate_series fills days with no activity, so the chart has no gaps.
      const trend = await tx.query<{ day: string; reported: number; resolved: number }>(
          `with days as (
             select generate_series(current_date - ($1::int - 1), current_date, interval '1 day')::date as day
           )
           select to_char(d.day, 'YYYY-MM-DD') as day,
             (select count(*)::int from observations o where o.created_at::date = d.day) as reported,
             (select count(*)::int from observations o where o.resolved_at::date = d.day) as resolved
           from days d order by d.day`,
          [days],
        );
      const bySite = await tx.query<{ siteId: string; name: string; code: string; open: number }>(
          `select s.id as "siteId", s.name, s.code, count(o.id)::int as open
           from sites s left join observations o on o.site_id = s.id and o.status in ('open', 'in_progress')
           group by s.id order by open desc, s.name limit 8`,
        );
      const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
      const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0])) as Record<Severity, number>;
      for (const c of counts) {
        byStatus[c.status] += c.n;
        if (c.status === 'open' || c.status === 'in_progress') bySeverity[c.severity] += c.n;
      }
      return {
        byStatus,
        bySeverity,
        overdue: totals?.overdue ?? 0,
        openCritical: totals?.open_critical ?? 0,
        meanHoursToResolve: totals?.mttr_hours == null ? null : Math.round(totals.mttr_hours * 10) / 10,
        trend,
        bySite,
      };
    });
  }

  audit(ctx: AuthContext, before?: string, limit = 50): Promise<Page<AuditEntry>> {
    if (before && !/^\d+$/.test(before)) throw new BadRequestException('Invalid cursor');
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.query<{
        id: string;
        action: string;
        entity_type: string;
        entity_id: string | null;
        actor_id: string | null;
        actor_name: string | null;
        data: Record<string, unknown>;
        created_at: Date;
      }>(
        `select a.id::text, a.action, a.entity_type, a.entity_id, a.actor_id, u.name as actor_name, a.data, a.created_at
         from audit_log a left join users u on u.id = a.actor_id
         ${before ? 'where a.id < $2::bigint' : ''}
         order by a.id desc limit $1`,
        before ? [limit + 1, before] : [limit + 1],
      );
      const page = rows.slice(0, limit);
      return {
        items: page.map((r) => ({
          id: r.id,
          action: r.action,
          entityType: r.entity_type,
          entityId: r.entity_id,
          actor: r.actor_id ? { id: r.actor_id, name: r.actor_name ?? '' } : null,
          data: r.data,
          createdAt: r.created_at.toISOString(),
        })),
        nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }
}

@Controller()
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('dashboard')
  @RequirePermission('observation:read')
  summary(@Auth() auth: AuthContext) {
    return this.dashboard.summary(auth);
  }

  @Get('audit')
  @RequirePermission('audit:read')
  audit(@Auth() auth: AuthContext, @Query('cursor') cursor?: string) {
    return this.dashboard.audit(auth, cursor);
  }
}

@Module({ controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
