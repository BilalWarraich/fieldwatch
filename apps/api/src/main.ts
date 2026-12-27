import { Logger } from '@nestjs/common';
import { createApp } from './app';
import { config } from './config';

async function main(): Promise<void> {
  const app = await createApp();
  await app.listen(config().PORT, '0.0.0.0');
  new Logger('Bootstrap').log(`Fieldwatch API listening on :${config().PORT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
