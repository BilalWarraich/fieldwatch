import { HttpException, HttpStatus } from '@nestjs/common';
import type Redis from 'ioredis';

/**
 * Fixed-window limiter in Redis, so the limit holds across API replicas.
 * INCR + EXPIRE NX in one MULTI keeps it atomic.
 */
export async function rateLimit(redis: Redis, key: string, limit: number, windowSeconds: number): Promise<void> {
  const res = await redis.multi().incr(key).expire(key, windowSeconds, 'NX').exec();
  const count = Number(res?.[0]?.[1] ?? 0);
  if (count > limit) {
    throw new HttpException(
      { statusCode: 429, message: 'Too many attempts. Try again in a few minutes.' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
