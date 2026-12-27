import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { config } from '../config';
import { dbQueryDuration } from '../metrics/metrics';

export interface TenantContext {
  orgId: string;
  userId: string;
}

/** A transaction handle. Side effects (realtime pushes) wait for COMMIT via afterCommit. */
export interface Tx {
  query<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<R[]>;
  one<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<R | undefined>;
  afterCommit(fn: () => void | Promise<void>): void;
}

@Injectable()
export class DbService implements OnApplicationShutdown {
  private readonly log = new Logger(DbService.name);
  readonly pool: Pool;

  constructor() {
    this.pool = new Pool({ connectionString: config().DATABASE_URL, max: 20 });
    this.pool.on('error', (err) => this.log.error(`idle client error: ${err.message}`));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }

  /** Run fn inside a transaction scoped to one organisation. RLS policies read these settings. */
  tenant<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction({ 'app.org_id': ctx.orgId, 'app.user_id': ctx.userId }, fn);
  }

  /** A user acting outside any one organisation: they can see only their own memberships. */
  asUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction({ 'app.user_id': userId }, fn);
  }

  /** No tenant context at all: only the global tables (users, refresh_tokens) are visible. */
  global<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction({}, fn);
  }

  private async transaction<T>(settings: Record<string, string>, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const hooks: Array<() => void | Promise<void>> = [];
    try {
      await client.query('begin');
      for (const [key, value] of Object.entries(settings)) {
        // is_local = true: the setting dies with the transaction, so a pooled
        // connection can never leak one tenant's context into the next request.
        await client.query('select set_config($1, $2, true)', [key, value]);
      }
      const result = await fn(makeTx(client, hooks));
      await client.query('commit');
      for (const hook of hooks) {
        try {
          await hook();
        } catch (err) {
          this.log.warn(`afterCommit hook failed: ${(err as Error).message}`);
        }
      }
      return result;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

function makeTx(client: PoolClient, hooks: Array<() => void | Promise<void>>): Tx {
  async function query<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<R[]> {
    const end = dbQueryDuration.startTimer();
    try {
      const res = await client.query<R>(text, params as unknown[]);
      return res.rows;
    } finally {
      end();
    }
  }
  async function one<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<R | undefined> {
    const rows = await query<R>(text, params);
    return rows[0];
  }
  return { query, one, afterCommit: (fn) => hooks.push(fn) };
}
