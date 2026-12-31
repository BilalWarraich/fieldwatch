import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { authEvents } from '../metrics/metrics';

export interface AccessClaims {
  sub: string;
  org: string;
}

/**
 * Short-lived JWT access tokens (kept in memory by the browser) plus opaque refresh
 * tokens in an httpOnly cookie. Refresh tokens rotate on every use; presenting one
 * that was already used means it leaked, so the whole family is revoked.
 */
@Injectable()
export class TokensService {
  constructor(private readonly db: DbService) {}

  signAccess(claims: AccessClaims): { token: string; expiresIn: number } {
    const expiresIn = config().ACCESS_TOKEN_TTL_SECONDS;
    const token = jwt.sign(claims, config().JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
      expiresIn,
      issuer: 'fieldwatch',
      audience: 'fieldwatch-web',
    });
    return { token, expiresIn };
  }

  verifyAccess(token: string): AccessClaims {
    const { sub, org } = this.verifyAccessWithExpiry(token);
    return { sub, org };
  }

  /** Same checks, plus when the token expires (epoch ms). The realtime gateway uses it. */
  verifyAccessWithExpiry(token: string): AccessClaims & { expiresAt: number } {
    try {
      const payload = jwt.verify(token, config().JWT_ACCESS_SECRET, {
        algorithms: ['HS256'],
        issuer: 'fieldwatch',
        audience: 'fieldwatch-web',
      });
      if (
        typeof payload === 'string' ||
        typeof payload.sub !== 'string' ||
        typeof payload.org !== 'string' ||
        typeof payload.exp !== 'number'
      ) {
        throw new Error('malformed claims');
      }
      return { sub: payload.sub, org: payload.org, expiresAt: payload.exp * 1000 };
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
  }

  hash(raw: string): string {
    return createHmac('sha256', config().JWT_REFRESH_SECRET).update(raw).digest('hex');
  }

  async issueRefresh(userId: string, orgId: string, familyId: string = randomUUID()): Promise<string> {
    const raw = randomBytes(32).toString('base64url');
    await this.db.global((tx) =>
      tx.query(
        `insert into refresh_tokens (user_id, family_id, token_hash, org_id, expires_at)
         values ($1, $2, $3, $4, now() + make_interval(days => $5))`,
        [userId, familyId, this.hash(raw), orgId, config().REFRESH_TOKEN_TTL_DAYS],
      ),
    );
    return raw;
  }

  /** Exchange a refresh token for a new one. Returns who it belongs to. */
  async rotate(raw: string, orgId?: string): Promise<{ userId: string; orgId: string; refreshToken: string }> {
    const outcome = await this.db.global(async (tx) => {
      const row = await tx.one<{
        id: string;
        user_id: string;
        family_id: string;
        org_id: string;
        revoked_at: Date | null;
        expired: boolean;
      }>(
        `select id, user_id, family_id, org_id, revoked_at, expires_at < now() as expired
         from refresh_tokens where token_hash = $1 for update`,
        [this.hash(raw)],
      );
      if (!row) return { kind: 'unknown' as const };
      if (row.revoked_at) {
        await tx.query(
          'update refresh_tokens set revoked_at = coalesce(revoked_at, now()) where family_id = $1',
          [row.family_id],
        );
        return { kind: 'reuse' as const };
      }
      if (row.expired) return { kind: 'expired' as const };

      const nextRaw = randomBytes(32).toString('base64url');
      const targetOrg = orgId ?? row.org_id;
      const next = await tx.one<{ id: string }>(
        `insert into refresh_tokens (user_id, family_id, token_hash, org_id, expires_at)
         values ($1, $2, $3, $4, now() + make_interval(days => $5)) returning id`,
        [row.user_id, row.family_id, this.hash(nextRaw), targetOrg, config().REFRESH_TOKEN_TTL_DAYS],
      );
      await tx.query('update refresh_tokens set revoked_at = now(), replaced_by = $2 where id = $1', [
        row.id,
        next!.id,
      ]);
      return { kind: 'ok' as const, userId: row.user_id, orgId: targetOrg, refreshToken: nextRaw };
    });

    if (outcome.kind === 'ok') {
      authEvents.inc({ event: 'refresh' });
      return outcome;
    }
    authEvents.inc({ event: outcome.kind === 'reuse' ? 'refresh_reuse_detected' : 'refresh_rejected' });
    throw new UnauthorizedException(
      outcome.kind === 'reuse' ? 'Refresh token reuse detected; please sign in again' : 'Session expired',
    );
  }

  async revoke(raw: string): Promise<void> {
    await this.db.global((tx) =>
      tx.query(
        `update refresh_tokens set revoked_at = coalesce(revoked_at, now())
         where family_id = (select family_id from refresh_tokens where token_hash = $1)`,
        [this.hash(raw)],
      ),
    );
  }
}
