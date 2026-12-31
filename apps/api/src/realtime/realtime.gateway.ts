import { Logger, type OnModuleDestroy } from '@nestjs/common';
import { OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { REALTIME_CHANNEL, type PersonRef, type RealtimeEvent } from '@fieldwatch/shared';
import type { Server, Socket } from 'socket.io';
import { TokensService } from '../auth/tokens.service';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { wsConnections } from '../metrics/metrics';
import { RedisService } from '../redis/redis.service';
import { PresenceStore } from './presence';

interface SocketData {
  orgId: string;
  user: PersonRef;
  /** When the access token used for the handshake expires (epoch ms). */
  expiresAt: number;
}

export const orgRoom = (orgId: string) => `org:${orgId}`;
export const memberRoom = (orgId: string, userId: string) => `member:${orgId}:${userId}`;

/**
 * One Socket.IO room per organisation. The Redis adapter (see app.ts) fans events out
 * across API replicas, and presence lives in Redis for the same reason. Each replica
 * renews its own sockets' presence on a heartbeat, so a replica that crashes stops
 * showing its users as online once their entries expire.
 */
@WebSocketGateway({
  cors: {
    // Evaluated per request so config is read after startup. No Origin header = non-browser client.
    origin: (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) =>
      cb(null, !origin || origin === config().WEB_ORIGIN),
    credentials: true,
  },
})
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  private readonly log = new Logger(RealtimeGateway.name);
  private readonly presence: PresenceStore;
  private heartbeat?: NodeJS.Timeout;
  private readonly expiryTimers = new Map<string, NodeJS.Timeout>();
  private closing = false;
  @WebSocketServer() server!: Server;

  constructor(
    private readonly tokens: TokensService,
    private readonly db: DbService,
    private readonly redis: RedisService,
  ) {
    this.presence = new PresenceStore(redis.client, config().PRESENCE_TTL_SECONDS * 1000);
  }

  /**
   * Runs before Nest closes the WebSocket server. From here on we skip presence updates
   * for disconnecting sockets: Redis may already be closing, and their entries expire on
   * their own within the TTL, exactly as they would after a crash.
   */
  onModuleDestroy(): void {
    this.closing = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const timer of this.expiryTimers.values()) clearTimeout(timer);
  }

  afterInit(server: Server): void {
    const every = Math.max(1000, (config().PRESENCE_TTL_SECONDS * 1000) / 3);
    this.heartbeat = setInterval(() => void this.renewPresence().catch((err) => this.log.warn(`presence heartbeat failed: ${(err as Error).message}`)), every);
    this.heartbeat.unref();

    server.use(async (socket, next) => {
      try {
        const token = (socket.handshake.auth as { token?: string } | undefined)?.token;
        if (!token) return next(new Error('unauthorised'));
        const claims = this.tokens.verifyAccessWithExpiry(token);
        const member = await this.db.tenant({ orgId: claims.org, userId: claims.sub }, (tx) =>
          tx.one<{ name: string }>(
            'select u.name from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.user_id = $2',
            [claims.org, claims.sub],
          ),
        );
        if (!member) return next(new Error('unauthorised'));
        (socket.data as SocketData) = { orgId: claims.org, user: { id: claims.sub, name: member.name }, expiresAt: claims.expiresAt };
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
    // A socket is only as good as the token that opened it. When that token expires, tell
    // the client and close the connection; the client refreshes and reconnects, which
    // re-checks membership. Without this, a socket could outlive a revoked session.
    const timer = setTimeout(
      () => {
        socket.emit(REALTIME_CHANNEL, { type: 'session.expired' } satisfies RealtimeEvent);
        socket.disconnect(true);
      },
      Math.max(0, data.expiresAt - Date.now()),
    );
    timer.unref();
    this.expiryTimers.set(socket.id, timer);
    await socket.join([orgRoom(data.orgId), memberRoom(data.orgId, data.user.id)]);
    await this.presence.touch(data.orgId, socket.id, data.user);
    await this.broadcastPresence(data.orgId);
  }

  async handleDisconnect(socket: Socket): Promise<void> {
    const data = socket.data as SocketData | undefined;
    if (!data?.orgId) return;
    wsConnections.dec();
    clearTimeout(this.expiryTimers.get(socket.id));
    this.expiryTimers.delete(socket.id);
    if (this.closing) return;
    try {
      await this.presence.remove(data.orgId, socket.id, data.user);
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

  /** Renew this replica's sockets, and clear out connections whose server stopped renewing them. */
  private async renewPresence(): Promise<void> {
    const orgs = new Set<string>();
    for (const socket of this.server?.sockets.sockets.values() ?? []) {
      const data = socket.data as SocketData | undefined;
      if (!data?.orgId) continue;
      orgs.add(data.orgId);
      await this.presence.touch(data.orgId, socket.id, data.user);
    }
    for (const orgId of orgs) {
      if ((await this.presence.sweep(orgId)) > 0) await this.broadcastPresence(orgId);
    }
  }

  private async broadcastPresence(orgId: string): Promise<void> {
    this.emit(orgId, { type: 'presence', online: await this.presence.online(orgId) });
  }
}
