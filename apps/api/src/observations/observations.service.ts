import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  HttpException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  can,
  canEditObservation,
  canTransition,
  DEFAULT_DUE_DAYS,
  findMentions,
  isValidEdge,
  observationRef,
  STATUS_LABEL,
  type Comment,
  type CreateObservationInput,
  type ListObservationsQuery,
  type Observation,
  type Page,
  type Status,
  type TransitionInput,
  type UpdateObservationInput,
} from '@fieldwatch/shared';
import type { AuthContext } from '../auth/decorators';
import { audit } from '../common/audit';
import { csvRow } from '../common/csv';
import { decodeCursor, encodeCursor } from '../common/cursor';
import { DbService, type Tx } from '../db/db.service';
import { observationsCreated, transitionsTotal } from '../metrics/metrics';
import { NotificationsService } from '../notifications/notifications.module';
import { RealtimeGateway } from '../realtime/realtime.gateway';

interface ObservationRow {
  id: string;
  number: number;
  title: string;
  description: string;
  category: Observation['category'];
  severity: Observation['severity'];
  status: Status;
  site_id: string;
  site_name: string;
  site_code: string;
  reported_by: string;
  reporter_name: string;
  assignee_id: string | null;
  assignee_name: string | null;
  due_at: Date | null;
  resolved_at: Date | null;
  created_at: Date;
  updated_at: Date;
  version: number;
  comment_count: number;
}

const SELECT = `
  select o.id, o.number, o.title, o.description, o.category, o.severity, o.status,
         o.site_id, s.name as site_name, s.code as site_code,
         o.reported_by, r.name as reporter_name,
         o.assignee_id, a.name as assignee_name,
         o.due_at, o.resolved_at, o.created_at, o.updated_at, o.version,
         (select count(*)::int from comments c where c.observation_id = o.id and c.kind = 'comment') as comment_count
  from observations o
  join sites s on s.id = o.site_id
  join users r on r.id = o.reported_by
  left join users a on a.id = o.assignee_id`;

export function toObservation(r: ObservationRow): Observation {
  return {
    id: r.id,
    number: r.number,
    ref: observationRef(r.number),
    title: r.title,
    description: r.description,
    category: r.category,
    severity: r.severity,
    status: r.status,
    site: { id: r.site_id, name: r.site_name, code: r.site_code },
    reportedBy: { id: r.reported_by, name: r.reporter_name },
    assignee: r.assignee_id ? { id: r.assignee_id, name: r.assignee_name ?? '' } : null,
    dueAt: r.due_at?.toISOString() ?? null,
    resolvedAt: r.resolved_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    version: r.version,
    commentCount: r.comment_count,
  };
}

const CSV_COLUMNS: [string, (o: Observation) => unknown][] = [
  ['Ref', (o) => o.ref],
  ['Title', (o) => o.title],
  ['Category', (o) => o.category],
  ['Severity', (o) => o.severity],
  ['Status', (o) => o.status],
  ['Site', (o) => o.site.name],
  ['Site code', (o) => o.site.code],
  ['Reported by', (o) => o.reportedBy.name],
  ['Assignee', (o) => o.assignee?.name ?? ''],
  ['Due', (o) => o.dueAt],
  ['Resolved', (o) => o.resolvedAt],
  ['Created', (o) => o.createdAt],
  ['Description', (o) => o.description],
];

const ref = (r: { reported_by: string; assignee_id: string | null; status: Status }) => ({
  reportedBy: r.reported_by,
  assigneeId: r.assignee_id,
  status: r.status,
});

@Injectable()
export class ObservationsService {
  constructor(
    private readonly db: DbService,
    private readonly realtime: RealtimeGateway,
    private readonly notifications: NotificationsService,
  ) {}

  list(ctx: AuthContext, q: ListObservationsQuery): Promise<Page<Observation>> {
    return this.db.tenant(ctx, async (tx) => {
      const { rows, nextCursor } = await this.page(tx, ctx, q);
      return { items: rows.map(toObservation), nextCursor };
    });
  }

  /**
   * Stream every observation matching the filters as CSV. Walks the keyset cursor in
   * batches inside one transaction, so memory stays flat and the file is a consistent
   * snapshot even while people keep reporting.
   */
  exportCsv(ctx: AuthContext, filters: ListObservationsQuery, write: (chunk: string) => void): Promise<number> {
    return this.db.tenant(ctx, async (tx) => {
      write(csvRow(CSV_COLUMNS.map(([header]) => header)));
      let cursor: string | undefined;
      let count = 0;
      do {
        const { rows, nextCursor } = await this.page(tx, ctx, { ...filters, cursor, limit: 500 });
        if (rows.length) write(rows.map((r) => csvRow(CSV_COLUMNS.map(([, get]) => get(toObservation(r))))).join(''));
        count += rows.length;
        cursor = nextCursor ?? undefined;
      } while (cursor);
      return count;
    });
  }

  private async page(tx: Tx, ctx: AuthContext, q: ListObservationsQuery): Promise<{ rows: ObservationRow[]; nextCursor: string | null }> {
    const where: string[] = [];
    const params: unknown[] = [];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (q.status) where.push(`o.status = ${p(q.status)}`);
    if (q.severity) where.push(`o.severity = ${p(q.severity)}`);
    if (q.siteId) where.push(`o.site_id = ${p(q.siteId)}`);
    if (q.assigneeId === 'none') where.push('o.assignee_id is null');
    else if (q.assigneeId) where.push(`o.assignee_id = ${p(q.assigneeId === 'me' ? ctx.userId : q.assigneeId)}`);
    if (q.overdue) where.push(`o.due_at < now() and o.status in ('open', 'in_progress')`);
    if (q.q) {
      const byRef = /^obs-?(\d+)$/i.exec(q.q);
      if (byRef) where.push(`o.number = ${p(Number(byRef[1]))}`);
      else where.push(`o.search @@ websearch_to_tsquery('simple', ${p(q.q)})`);
    }
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      where.push(`(o.created_at, o.id) < (${p(c.createdAt)}::timestamptz, ${p(c.id)}::uuid)`);
    }
    // Note: no "where org_id = ..." here. Row-level security scopes every query.
    const sql = `${SELECT} ${where.length ? `where ${where.join(' and ')}` : ''}
      order by o.created_at desc, o.id desc limit ${p(q.limit + 1)}`;
    const rows = await tx.query<ObservationRow>(sql, params);
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      rows: page,
      nextCursor: rows.length > q.limit && last ? encodeCursor({ createdAt: last.created_at.toISOString(), id: last.id }) : null,
    };
  }

  get(ctx: AuthContext, id: string): Promise<Observation> {
    return this.db.tenant(ctx, async (tx) => toObservation(await this.load(tx, id)));
  }

  create(ctx: AuthContext, input: CreateObservationInput): Promise<Observation> {
    if (input.assigneeId && !can(ctx.role, 'observation:assign') && input.assigneeId !== ctx.userId) {
      throw new ForbiddenException('Only admins can assign observations to other people');
    }
    return this.db.tenant(ctx, async (tx) => {
      if (input.assigneeId) await this.assertAssignable(tx, input.assigneeId);
      // Per-organisation sequence for human-friendly refs (OBS-42). The row lock on
      // orgs serialises creates within one org, which is fine at this write volume.
      const seq = await tx.one<{ obs_seq: number }>('update orgs set obs_seq = obs_seq + 1 where id = $1 returning obs_seq', [ctx.orgId]);
      const dueAt = input.dueAt ?? new Date(Date.now() + DEFAULT_DUE_DAYS[input.severity] * 86_400_000).toISOString();
      const row = await tx.one<{ id: string }>(
        `insert into observations (org_id, number, site_id, title, description, category, severity, reported_by, assignee_id, due_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
        [ctx.orgId, seq!.obs_seq, input.siteId, input.title, input.description, input.category, input.severity, ctx.userId, input.assigneeId ?? null, dueAt],
      );
      const obs = toObservation(await this.load(tx, row!.id));
      await audit(tx, ctx, 'observation.created', 'observation', obs.id, { ref: obs.ref, severity: obs.severity, title: obs.title });
      observationsCreated.inc({ severity: obs.severity });
      if (obs.assignee) {
        await this.notifications.notify(tx, ctx, [
          { userId: obs.assignee.id, kind: 'assigned', observationId: obs.id, body: `${ctx.name} assigned you ${obs.ref}: ${obs.title}` },
        ]);
      }
      tx.afterCommit(() =>
        this.realtime.emit(ctx.orgId, { type: 'observation.created', observation: obs, actor: { id: ctx.userId, name: ctx.name } }),
      );
      return obs;
    });
  }

  /** Optimistic concurrency: the caller sends the version it edited (If-Match). Stale edits get 409. */
  update(ctx: AuthContext, id: string, expectedVersion: number, input: UpdateObservationInput): Promise<Observation> {
    return this.db.tenant(ctx, async (tx) => {
      const current = await this.load(tx, id);
      if (!canEditObservation({ userId: ctx.userId, role: ctx.role }, ref(current))) {
        throw new ForbiddenException('You cannot edit this observation');
      }
      if (current.version !== expectedVersion) throw this.stale(current);

      const columns: Record<keyof UpdateObservationInput, string> = {
        title: 'title',
        description: 'description',
        category: 'category',
        severity: 'severity',
        siteId: 'site_id',
        dueAt: 'due_at',
      };
      const sets: string[] = [];
      const params: unknown[] = [id, expectedVersion];
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const [key, value] of Object.entries(input) as [keyof UpdateObservationInput, unknown][]) {
        if (value === undefined) continue;
        params.push(value);
        sets.push(`${columns[key]} = $${params.length}`);
        const before = toObservation(current);
        changes[key] = { from: key === 'siteId' ? before.site.id : before[key as keyof Observation], to: value };
      }
      const updated = await tx.query(
        `update observations set ${sets.join(', ')}, version = version + 1, updated_at = now()
         where id = $1 and version = $2 returning id`,
        params,
      );
      if (!updated.length) throw this.stale(await this.load(tx, id));
      return this.finish(tx, ctx, id, 'observation.updated', changes, 'edited');
    });
  }

  transition(ctx: AuthContext, id: string, input: TransitionInput): Promise<Observation> {
    return this.db.tenant(ctx, async (tx) => {
      const current = await this.load(tx, id, true);
      if (!isValidEdge(current.status, input.to)) {
        // Usually a stale board: someone else moved it first.
        throw new ConflictException({
          message: `${observationRef(current.number)} is ${STATUS_LABEL[current.status]}; it can't move to ${STATUS_LABEL[input.to]}`,
          current: toObservation(current),
        });
      }
      if (!canTransition({ userId: ctx.userId, role: ctx.role }, ref(current), input.to)) {
        throw new ForbiddenException(`You cannot move this observation to ${STATUS_LABEL[input.to]}`);
      }
      await tx.query(
        `update observations set status = $2::obs_status,
           resolved_at = case when $2::obs_status = 'resolved' then now()
                              when $2::obs_status in ('open', 'in_progress') then null else resolved_at end,
           version = version + 1, updated_at = now()
         where id = $1`,
        [id, input.to],
      );
      const body = `${STATUS_LABEL[current.status]} → ${STATUS_LABEL[input.to]}${input.note ? `: ${input.note}` : ''}`;
      await tx.query(
        `insert into comments (org_id, observation_id, author_id, body, kind) values ($1, $2, $3, $4, 'status_change')`,
        [ctx.orgId, id, ctx.userId, body],
      );
      transitionsTotal.inc({ to: input.to });
      return this.finish(tx, ctx, id, 'observation.transitioned', { from: current.status, to: input.to, note: input.note }, `moved to ${STATUS_LABEL[input.to]}`);
    });
  }

  assign(ctx: AuthContext, id: string, assigneeId: string | null): Promise<Observation> {
    return this.db.tenant(ctx, async (tx) => {
      const current = await this.load(tx, id, true);
      if (current.status === 'closed') throw new ConflictException('Closed observations cannot be reassigned');
      if (assigneeId) await this.assertAssignable(tx, assigneeId);
      await tx.query('update observations set assignee_id = $2, version = version + 1, updated_at = now() where id = $1', [id, assigneeId]);
      const name = assigneeId ? (await tx.one<{ name: string }>('select name from users where id = $1', [assigneeId]))?.name : null;
      if (assigneeId && assigneeId !== current.assignee_id) {
        const ref = observationRef(current.number);
        await this.notifications.notify(tx, ctx, [
          { userId: assigneeId, kind: 'assigned', observationId: id, body: `${ctx.name} assigned you ${ref}: ${current.title}` },
        ]);
      }
      return this.finish(tx, ctx, id, 'observation.assigned', { from: current.assignee_id, to: assigneeId }, name ? `assigned to ${name}` : 'unassigned');
    });
  }

  comments(ctx: AuthContext, id: string): Promise<Comment[]> {
    return this.db.tenant(ctx, async (tx) => {
      await this.load(tx, id);
      const rows = await tx.query<{ id: string; body: string; kind: Comment['kind']; created_at: Date; author_id: string; author_name: string }>(
        `select c.id, c.body, c.kind, c.created_at, c.author_id, u.name as author_name
         from comments c join users u on u.id = c.author_id
         where c.observation_id = $1 order by c.created_at, c.id`,
        [id],
      );
      return rows.map((r) => ({ id: r.id, body: r.body, kind: r.kind, createdAt: r.created_at.toISOString(), author: { id: r.author_id, name: r.author_name } }));
    });
  }

  addComment(ctx: AuthContext, id: string, body: string): Promise<Comment> {
    return this.db.tenant(ctx, async (tx) => {
      const obs = await this.load(tx, id);
      const row = await tx.one<{ id: string; created_at: Date }>(
        `insert into comments (org_id, observation_id, author_id, body) values ($1, $2, $3, $4) returning id, created_at`,
        [ctx.orgId, id, ctx.userId, body],
      );
      const comment: Comment = { id: row!.id, body, kind: 'comment', createdAt: row!.created_at.toISOString(), author: { id: ctx.userId, name: ctx.name } };
      await audit(tx, ctx, 'comment.created', 'observation', id, { ref: observationRef(obs.number) });
      if (body.includes('@')) {
        const members = await tx.query<{ id: string; name: string }>(
          `select u.id, u.name from memberships m join users u on u.id = m.user_id where m.org_id = app_org_id()`,
        );
        await this.notifications.notify(
          tx,
          ctx,
          findMentions(body, members).map((m) => ({
            userId: m.id,
            kind: 'mentioned' as const,
            observationId: id,
            body: `${ctx.name} mentioned you on ${observationRef(obs.number)}: ${body.length > 120 ? `${body.slice(0, 117)}...` : body}`,
          })),
        );
      }
      tx.afterCommit(() =>
        this.realtime.emit(ctx.orgId, {
          type: 'comment.created',
          observationId: id,
          ref: observationRef(obs.number),
          comment,
          actor: { id: ctx.userId, name: ctx.name },
        }),
      );
      return comment;
    });
  }

  private async finish(tx: Tx, ctx: AuthContext, id: string, action: string, data: Record<string, unknown>, change: string) {
    const obs = toObservation(await this.load(tx, id));
    await audit(tx, ctx, action, 'observation', id, { ref: obs.ref, ...data });
    tx.afterCommit(() =>
      this.realtime.emit(ctx.orgId, { type: 'observation.updated', observation: obs, actor: { id: ctx.userId, name: ctx.name }, change }),
    );
    return obs;
  }

  private async load(tx: Tx, id: string, lock = false): Promise<ObservationRow> {
    const row = await tx.one<ObservationRow>(`${SELECT} where o.id = $1 ${lock ? 'for update of o' : ''}`, [id]);
    // Another org's observation is indistinguishable from a missing one: RLS hides it.
    if (!row) throw new NotFoundException('Observation not found');
    return row;
  }

  private async assertAssignable(tx: Tx, userId: string): Promise<void> {
    const m = await tx.one<{ role: string }>('select role from memberships where org_id = app_org_id() and user_id = $1', [userId]);
    if (!m) throw new UnprocessableEntityException('Assignee is not a member of this organisation');
    if (m.role === 'viewer') throw new UnprocessableEntityException('Viewers cannot be assigned corrective actions');
  }

  private stale(current: ObservationRow): ConflictException {
    return new ConflictException({
      message: 'Someone else changed this observation. Review their changes and try again.',
      current: toObservation(current),
    });
  }
}

export function parseIfMatch(header: string | undefined): number {
  const v = header?.replace(/^W\//, '').replace(/"/g, '').trim();
  const n = Number(v);
  if (!v || !Number.isInteger(n) || n < 1) {
    throw new HttpException({ statusCode: 428, message: 'Send If-Match with the version you edited' }, 428);
  }
  return n;
}
