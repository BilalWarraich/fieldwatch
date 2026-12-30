/**
 * Development helper: print the newest emails from the outbox, so you can follow a
 * password-reset link without an email provider. Reads with the owner connection.
 *
 *   npm run outbox -w @fieldwatch/api
 */
import { Client } from 'pg';

async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL is required');
  if (process.env.NODE_ENV === 'production') throw new Error('The outbox viewer is for development only');
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const { rows } = await db.query<{ to_email: string; subject: string; body: string; created_at: Date }>(
      'select to_email, subject, body, created_at from outbox_emails order by created_at desc limit 5',
    );
    if (!rows.length) console.log('The outbox is empty.');
    for (const r of rows) console.log(`--- ${r.created_at.toISOString()}  to ${r.to_email}\n${r.subject}\n\n${r.body}\n`);
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
