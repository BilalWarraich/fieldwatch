import type { INestApplication } from '@nestjs/common';
import { REALTIME_CHANNEL, type PersonRef, type RealtimeEvent } from '@fieldwatch/shared';
import Redis from 'ioredis';
import jwt from 'jsonwebtoken';
import { io, type Socket } from 'socket.io-client';
import { signup, startApp, type TestUser } from './helpers';

/** Hardening: sockets don't outlive their token, and presence survives a crashed server. */
describe('realtime hardening', () => {
  let app: INestApplication;
  let url: string;
  let redis: Redis;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    ({ app, url } = await startApp());
    redis = new Redis(process.env.REDIS_URL!);
  });
  afterAll(async () => {
    sockets.forEach((s) => s.disconnect());
    redis.disconnect();
    await app.close();
  });

  const tokenFor = (u: TestUser, secondsLeft: number) =>
    jwt.sign({ sub: u.session.user.id, org: u.session.org.id }, process.env.JWT_ACCESS_SECRET!, {
      algorithm: 'HS256',
      issuer: 'fieldwatch',
      audience: 'fieldwatch-web',
      expiresIn: secondsLeft,
    });

  const connect = (token: string) =>
    new Promise<Socket>((resolve, reject) => {
      const s = io(url, { auth: { token }, transports: ['websocket'], reconnection: false });
      sockets.push(s);
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });

  it('refuses a token that has already expired', async () => {
    const owner = await signup(app);
    await expect(connect(tokenFor(owner, -10))).rejects.toThrow(/unauthorised/);
  });

  it('tells the client and closes the socket when the token expires', async () => {
    const owner = await signup(app);
    const socket = await connect(tokenFor(owner, 2));
    const events: RealtimeEvent['type'][] = [];
    socket.on(REALTIME_CHANNEL, (e: RealtimeEvent) => events.push(e.type));
    const reason = await new Promise<string>((resolve) => socket.on('disconnect', resolve));
    expect(reason).toBe('io server disconnect');
    expect(events).toContain('session.expired');
  });

  it('keeps a socket with a valid token connected', async () => {
    const owner = await signup(app);
    const socket = await connect(owner.token);
    await new Promise((r) => setTimeout(r, 1500));
    expect(socket.connected).toBe(true);
  });

  it('never shows connections that have already expired', async () => {
    const owner = await signup(app);
    await redis.zadd(`online:${owner.session.org.id}`, Date.now() - 1000, 'dead-socket|ghost-1|Ghost From Yesterday');
    const socket = await connect(owner.token);
    const online = await new Promise<PersonRef[]>((resolve) =>
      socket.on(REALTIME_CHANNEL, (e: RealtimeEvent) => e.type === 'presence' && resolve(e.online)),
    );
    expect(online.map((p) => p.name)).toEqual(['Test Owner']);
  });

  it('drops people whose server stopped renewing them (a crash) and tells everyone', async () => {
    const owner = await signup(app);
    // A connection held by a replica that dies now: it will never be renewed.
    await redis.zadd(`online:${owner.session.org.id}`, Date.now() + 1500, 'crashed-socket|ghost-2|Crashed Replica User');
    const socket = await connect(owner.token);
    const snapshots: string[][] = [];
    const cleared = new Promise<void>((resolve) =>
      socket.on(REALTIME_CHANNEL, (e: RealtimeEvent) => {
        if (e.type !== 'presence') return;
        snapshots.push(e.online.map((p) => p.name).sort());
        if (!e.online.some((p) => p.name === 'Crashed Replica User')) resolve();
      }),
    );
    await cleared;
    expect(snapshots[0]).toEqual(['Crashed Replica User', 'Test Owner']);
    expect(snapshots.at(-1)).toEqual(['Test Owner']);
  });
});
