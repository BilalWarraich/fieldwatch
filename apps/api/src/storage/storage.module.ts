import { Global, Logger, Module } from '@nestjs/common';
import { config } from '../config';
import { MemoryStorage, OBJECT_STORAGE, S3Storage, type ObjectStorage } from './storage';

async function createStorage(): Promise<ObjectStorage> {
  const cfg = config();
  if (cfg.STORAGE_DRIVER === 's3') {
    if (!cfg.S3_ENDPOINT || !cfg.S3_BUCKET || !cfg.S3_ACCESS_KEY || !cfg.S3_SECRET_KEY) {
      throw new Error('STORAGE_DRIVER=s3 needs S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY');
    }
    const storage = new S3Storage({
      endpoint: cfg.S3_ENDPOINT,
      publicEndpoint: cfg.S3_PUBLIC_ENDPOINT ?? cfg.S3_ENDPOINT,
      region: cfg.S3_REGION,
      bucket: cfg.S3_BUCKET,
      accessKeyId: cfg.S3_ACCESS_KEY,
      secretAccessKey: cfg.S3_SECRET_KEY,
    });
    await storage.ensureBucket();
    return storage;
  }
  new Logger('Storage').warn('Using in-memory attachment storage; browser uploads need STORAGE_DRIVER=s3');
  return new MemoryStorage();
}

@Global()
@Module({ providers: [{ provide: OBJECT_STORAGE, useFactory: createStorage }], exports: [OBJECT_STORAGE] })
export class StorageModule {}
