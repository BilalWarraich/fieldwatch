import { Global, Injectable, Logger, Module } from '@nestjs/common';
import type { Tx } from '../db/db.service';

export interface Email {
  to: string;
  subject: string;
  body: string;
}

/**
 * Transactional outbox. Writing the email in the same transaction as the change that
 * caused it means we never send a reset link for a token that was rolled back, and
 * never lose one because the provider was briefly down. Delivery (SES, Postmark, ...)
 * would be a worker that reads pending rows and stamps sent_at.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger(MailService.name);

  async enqueue(tx: Tx, email: Email): Promise<void> {
    await tx.query('insert into outbox_emails (to_email, subject, body) values ($1, $2, $3)', [email.to, email.subject, email.body]);
    // Log who and what, never the body: it can contain a sign-in or reset link.
    this.log.log(`queued "${email.subject}" for ${email.to.replace(/^(.).*(@.*)$/, '$1***$2')}`);
  }
}

@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
