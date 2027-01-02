import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface UploadTarget {
  /** The browser POSTs a multipart form to url: every field, then the file as "file". */
  url: string;
  fields: Record<string, string>;
}

export interface StoredObject {
  size: number;
  contentType: string | undefined;
}

/**
 * Where attachment bytes live. The API never proxies file contents: browsers upload and
 * download directly with short-lived signed URLs, and the API only signs and checks.
 */
export interface ObjectStorage {
  presignUpload(key: string, contentType: string, maxBytes: number): Promise<UploadTarget>;
  stat(key: string): Promise<StoredObject | null>;
  presignDownload(key: string, fileName: string): Promise<string>;
  delete(key: string): Promise<void>;
}

export const OBJECT_STORAGE = Symbol('OBJECT_STORAGE');
const UPLOAD_TTL_SECONDS = 300;
const DOWNLOAD_TTL_SECONDS = 300;

export interface S3Options {
  endpoint: string;
  /** What browsers use to reach the bucket. Signatures cover the host, so this matters. */
  publicEndpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** S3 or anything that speaks it (SeaweedFS in Docker Compose, MinIO, R2, ...). */
export class S3Storage implements ObjectStorage {
  private readonly internal: S3Client;
  private readonly signer: S3Client;

  constructor(private readonly opts: S3Options) {
    const base = {
      region: opts.region,
      forcePathStyle: true,
      credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
    };
    this.internal = new S3Client({ ...base, endpoint: opts.endpoint });
    this.signer = new S3Client({ ...base, endpoint: opts.publicEndpoint });
  }

  /**
   * A presigned POST rather than PUT, because a POST policy can enforce the size range
   * and exact content type at the storage layer, not just in our API.
   */
  async presignUpload(key: string, contentType: string, maxBytes: number): Promise<UploadTarget> {
    return createPresignedPost(this.signer, {
      Bucket: this.opts.bucket,
      Key: key,
      Conditions: [
        ['content-length-range', 1, maxBytes],
        ['eq', '$Content-Type', contentType],
      ],
      Fields: { 'Content-Type': contentType },
      Expires: UPLOAD_TTL_SECONDS,
    });
  }

  async stat(key: string): Promise<StoredObject | null> {
    try {
      const head = await this.internal.send(new HeadObjectCommand({ Bucket: this.opts.bucket, Key: key }));
      return { size: head.ContentLength ?? 0, contentType: head.ContentType };
    } catch (err) {
      if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
  }

  presignDownload(key: string, fileName: string): Promise<string> {
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({
        Bucket: this.opts.bucket,
        Key: key,
        ResponseContentDisposition: `inline; filename="${fileName.replace(/["\\]/g, '')}"`,
      }),
      { expiresIn: DOWNLOAD_TTL_SECONDS },
    );
  }

  async delete(key: string): Promise<void> {
    await this.internal.send(new DeleteObjectCommand({ Bucket: this.opts.bucket, Key: key }));
  }

  /** Creates the bucket on first start so a fresh `docker compose up` works with no manual step. */
  async ensureBucket(): Promise<void> {
    try {
      await this.internal.send(new HeadBucketCommand({ Bucket: this.opts.bucket }));
      return;
    } catch (err) {
      if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw err;
    }
    try {
      await this.internal.send(new CreateBucketCommand({ Bucket: this.opts.bucket }));
    } catch (err) {
      // Another replica may have created it between our HEAD and CREATE.
      const name = (err as { name?: string }).name;
      if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw err;
    }
  }
}

/**
 * In-process storage for tests and for running the API without an S3 service. Browsers
 * can't upload to it; tests call put() to stand in for the browser's upload.
 */
export class MemoryStorage implements ObjectStorage {
  readonly objects = new Map<string, StoredObject>();
  readonly uploads = new Map<string, { contentType: string; maxBytes: number }>();

  async presignUpload(key: string, contentType: string, maxBytes: number): Promise<UploadTarget> {
    this.uploads.set(key, { contentType, maxBytes });
    return { url: 'memory://uploads', fields: { key, 'Content-Type': contentType } };
  }

  /** Simulates the browser's upload, applying the same limits the POST policy would. */
  put(key: string, size: number, contentType: string): void {
    const policy = this.uploads.get(key);
    if (!policy) throw new Error('no upload was signed for this key');
    if (size < 1 || size > policy.maxBytes || contentType !== policy.contentType) throw new Error('rejected by upload policy');
    this.objects.set(key, { size, contentType });
  }

  async stat(key: string): Promise<StoredObject | null> {
    return this.objects.get(key) ?? null;
  }

  async presignDownload(key: string): Promise<string> {
    return `memory://objects/${encodeURIComponent(key)}`;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}
