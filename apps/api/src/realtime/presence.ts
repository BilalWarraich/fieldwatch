import type Redis from 'ioredis';
import type { PersonRef } from '@fieldwatch/shared';

/**
 * Who's online, shared by every API replica.
 *
 * One sorted set per organisation. Each open socket is a member scored with the time it
 * expires; its server pushes that time forward on a heartbeat. If a server dies without
 * running its disconnect handlers, its sockets simply stop being renewed and drop out
 * after the TTL, instead of showing people as online forever.
 */
export class PresenceStore {
  constructor(
    private readonly redis: Redis,
    private readonly ttlMs: number,
  ) {}

  private key(orgId: string): string {
    return `online:${orgId}`;
  }

  private member(socketId: string, user: PersonRef): string {
    return `${socketId}|${user.id}|${user.name}`;
  }

  /** Add or renew a connection. Also used as the heartbeat. */
  async touch(orgId: string, socketId: string, user: PersonRef, now = Date.now()): Promise<void> {
    await this.redis
      .multi()
      .zadd(this.key(orgId), now + this.ttlMs, this.member(socketId, user))
      .pexpire(this.key(orgId), this.ttlMs * 2)
      .exec();
  }

  async remove(orgId: string, socketId: string, user: PersonRef): Promise<void> {
    await this.redis.zrem(this.key(orgId), this.member(socketId, user));
  }

  /** Drop expired connections. Returns how many were removed. */
  async sweep(orgId: string, now = Date.now()): Promise<number> {
    return this.redis.zremrangebyscore(this.key(orgId), '-inf', now);
  }

  /** People with at least one live connection, one entry per person. */
  async online(orgId: string, now = Date.now()): Promise<PersonRef[]> {
    const members = await this.redis.zrangebyscore(this.key(orgId), now, '+inf');
    const people = new Map<string, PersonRef>();
    for (const m of members) {
      const [, id, ...name] = m.split('|');
      if (id) people.set(id, { id, name: name.join('|') });
    }
    return [...people.values()];
  }
}
