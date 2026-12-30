import { Logger } from '@nestjs/common';
import { OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { REALTIME_CHANNEL, type PersonRef, type RealtimeEvent } from '@fieldwatch/shared';
import type { Server, Socket } from 'socket.io';
import { TokensService } from '../auth/tokens.service';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { wsConnections } from '../metrics/metrics';
import { RedisService } from '../redis/redis.service';

interface SocketData {
  orgId: string;
  user: PersonRef;
}

export const orgRoom = (orgId: string) => `org:${orgId}`;
export const memberRoom = (orgId: string, userId: string) => `member:${orgId}:${userId}`;

/**
 * One Socket.IO room per organisation. The Redis adapter (see main.ts) fans events out
 * across API replicas; presence counts live in a Redis hash for the same reason.
 */
@WebSocketGateway({
  cors: {
    // Evaluated per request so config is read after startup. No Origin header = non-browser client.
    origin: (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) =>
      cb(null, !origin || origin === config().WEB_ORIGIN),
    credentials: true,
  },
})
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly log = new Logger(RealtimeGateway.name);
  @WebSocketServer() server!: Server;

  constructor(
    private readonly tokens: TokensService,
    private readonly db: DbService,
    private readonly redis: RedisService,
  ) {}

  afterInit(server: Server): void {
    server.use(async (socket, next) => {
      try {
        const token = (socket.handshake.auth as { token?: string } | undefined)?.token;
        if (!token) return next(new Error('unauthorised'));
        const claims = this.tokens.verifyAccess(token);
        const member = await this.db.tenant({ orgId: claims.org, userId: claims.sub }, (tx) =>
          tx.one<{ name: string }>(
            'select u.name from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.user_id = $2',
            [claims.org, claims.sub],
          ),
        );
        if (!member) return next(new Error('unauthorised'));
        (socket.data as SocketData) = { orgId: claims.org, user: { id: claims.sub, name: member.name } };
        next();
      } catch {
        next(new Error('unauthorised'));
      }
    });
  }

  async handleConnection(socket: Socket): Promise<void> {
    const data = socket.data as SocketData | undefined;
    if (!data?.orgId) return;
    wsConnections.inc();
    await socket.join([orgRoom(data.orgId), memberRoom(data.orgId, data.user.id)]);
    await this.redis.client.hincrby(`presence:${data.orgId}`, `${data.user.id}|${data.user.name}`, 1);
    await this.broadcastPresence(data.orgId);
  }

  async handleDisconnect(socket: Socket): Promise<void> {
    const data = socket.data as SocketData | undefined;
    if (!data?.orgId) return;
    wsConnections.dec();
    const key = `presence:${data.orgId}`;
    const field = `${data.user.id}|${data.user.name}`;
    try {
      const left = await this.redis.client.hincrby(key, field, -1);
      if (left <= 0) await this.redis.client.hdel(key, field);
      await this.broadcastPresence(data.orgId);
    } catch (err) {
      // Expected during shutdown, when Redis may close before the last sockets do.
      this.log.warn(`presence update failed: ${(err as Error).message}`);
    }
  }

  emit(orgId: string, event: RealtimeEvent): void {
    this.server?.to(orgRoom(orgId)).emit(REALTIME_CHANNEL, event);
  }

  /** Send an event to one member's open tabs only (notifications). */
  emitToMember(orgId: string, userId: string, event: RealtimeEvent): void {
    this.server?.to(memberRoom(orgId, userId)).emit(REALTIME_CHANNEL, event);
  }

  /** Called when someone is removed from an org: close their live connections at once. */
  disconnectMember(orgId: string, userId: string): void {
    this.server?.in(memberRoom(orgId, userId)).disconnectSockets(true);
  }

  private async broadcastPresence(orgId: string): Promise<void> {
    const raw = await this.redis.client.hgetall(`presence:${orgId}`);
    const online = Object.entries(raw)
      .filter(([, count]) => Number(count) > 0)
      .map(([field]) => {
        const [id, ...name] = field.split('|');
        return { id: id!, name: name.join('|') };
      });
    this.emit(orgId, { type: 'presence', online });
  }
}
