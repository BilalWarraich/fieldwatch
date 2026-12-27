import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../auth/decorators';
import { DbService } from '../db/db.service';
import { RedisService } from '../redis/redis.service';

@Controller()
export class HealthController {
  constructor(
    private readonly db: DbService,
    private readonly redis: RedisService,
  ) {}

  /** Liveness: the process is up. */
  @Public()
  @Get('healthz')
  live() {
    return { status: 'ok' };
  }

  /** Readiness: dependencies answer. Load balancers should route only to ready instances. */
  @Public()
  @Get('readyz')
  async ready() {
    const checks = await Promise.allSettled([this.db.pool.query('select 1'), this.redis.client.ping()]);
    const [db, redis] = checks.map((c) => (c.status === 'fulfilled' ? 'ok' : 'down'));
    if (db !== 'ok' || redis !== 'ok') throw new ServiceUnavailableException({ db, redis });
    return { status: 'ok', db, redis };
  }
}
