import { BadRequestException, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import * as argon2 from 'argon2';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { MailService } from '../mail/mail.service';
import { authEvents } from '../metrics/metrics';
import { ARGON_OPTS } from './auth.service';
import { TokensService } from './tokens.service';

const RESET_TTL_MINUTES = 60;

@Injectable()
export class PasswordResetService {
  constructor(
    private readonly db: DbService,
    private readonly tokens: TokensService,
    private readonly mail: MailService,
  ) {}

  /**
   * Always succeeds from the caller's point of view, so the endpoint can't be used to
   * find out which emails have accounts. Any earlier unused link stops working.
   */
  async request(email: string): Promise<void> {
    const token = randomBytes(32).toString('base64url');
    await this.db.global(async (tx) => {
      const user = await tx.one<{ id: string; name: string }>('select id, name from users where email = $1', [email]);
      if (!user) return;
      await tx.query('update password_reset_tokens set used_at = now() where user_id = $1 and used_at is null', [user.id]);
      await tx.query(
        `insert into password_reset_tokens (user_id, token_hash, expires_at)
         values ($1, $2, now() + make_interval(mins => $3))`,
        [user.id, this.tokens.hash(token), RESET_TTL_MINUTES],
      );
      await this.mail.enqueue(tx, {
        to: email,
        subject: 'Reset your Fieldwatch password',
        body: [
          `Hi ${user.name},`,
          '',
          `Someone asked to reset the password for this Fieldwatch account. To choose a new one, open this link within ${RESET_TTL_MINUTES} minutes:`,
          '',
          `${config().WEB_ORIGIN}/reset-password/${token}`,
          '',
          "If it wasn't you, you can ignore this email. Your password won't change.",
        ].join('\n'),
      });
      authEvents.inc({ event: 'password_reset_requested' });
    });
  }

  /** Set a new password and sign the account out everywhere. */
  async reset(token: string, password: string): Promise<void> {
    const hash = await argon2.hash(password, ARGON_OPTS);
    await this.db.global(async (tx) => {
      const row = await tx.one<{ id: string; user_id: string }>(
        `select id, user_id from password_reset_tokens
         where token_hash = $1 and used_at is null and expires_at > now()
         for update`,
        [this.tokens.hash(token)],
      );
      // One message for unknown, used and expired links: nothing to learn by probing.
      if (!row) throw new BadRequestException('This reset link is invalid or has expired. Request a new one.');
      await tx.query('update password_reset_tokens set used_at = now() where id = $1', [row.id]);
      await tx.query('update users set password_hash = $2 where id = $1', [row.user_id, hash]);
      await tx.query('update refresh_tokens set revoked_at = coalesce(revoked_at, now()) where user_id = $1', [row.user_id]);
    });
    authEvents.inc({ event: 'password_reset' });
  }
}
