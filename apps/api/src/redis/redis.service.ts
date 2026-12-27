import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { config } from '../config';

@Injectable()
export class RedisService implements OnApplicationShutdown {
  readonly client: Redis;

  constructor() {
    this.client = new Redis(config().REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: false });
  }

  /** A second connection, for pub/sub subscribers (a subscribed connection can't run commands). */
  duplicate(): Redis {
    return this.client.duplicate();
  }

  /** Runs after the HTTP and WebSocket servers have closed, so in-flight work can finish. */
  async onApplicationShutdown(): Promise<void> {
    await this.client.quit().catch(() => this.client.disconnect());
  }
}
