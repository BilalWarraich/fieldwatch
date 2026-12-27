import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type { INestApplicationContext } from '@nestjs/common';
import type { ServerOptions } from 'socket.io';
import Redis from 'ioredis';

/** Socket.IO adapter backed by Redis pub/sub, so a broadcast reaches clients on every replica. */
export class RedisIoAdapter extends IoAdapter {
  private adapter?: ReturnType<typeof createAdapter>;
  private clients: Redis[] = [];

  constructor(app: INestApplicationContext, private readonly redisUrl: string) {
    super(app);
  }

  connect(): void {
    const pub = new Redis(this.redisUrl);
    const sub = pub.duplicate();
    this.clients = [pub, sub];
    this.adapter = createAdapter(pub, sub);
  }

  override createIOServer(port: number, options?: ServerOptions) {
    const server = super.createIOServer(port, options);
    if (this.adapter) server.adapter(this.adapter);
    return server;
  }

  override async close(server: unknown): Promise<void> {
    await super.close(server as never);
    this.disconnectRedis();
  }

  override async dispose(): Promise<void> {
    await super.dispose();
    this.disconnectRedis();
  }

  private disconnectRedis(): void {
    for (const c of this.clients) c.disconnect();
    this.clients = [];
  }
}
