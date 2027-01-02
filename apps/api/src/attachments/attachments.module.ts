import {
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  can,
  createAttachmentSchema,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_OBSERVATION,
  observationRef,
  type Attachment,
  type AttachmentUpload,
  type CreateAttachmentInput,
} from '@fieldwatch/shared';
import { randomUUID } from 'node:crypto';
import { Auth, RequirePermission, type AuthContext } from '../auth/decorators';
import { audit } from '../common/audit';
import { ZodPipe } from '../common/zod.pipe';
import { DbService, type Tx } from '../db/db.service';
import { OBJECT_STORAGE, type ObjectStorage } from '../storage/storage';

interface AttachmentRow {
  id: string;
  observation_id: string;
  file_name: string;
  content_type: string;
  size_bytes: number;
  storage_key: string;
  status: 'pending' | 'ready';
  uploaded_by: string;
  uploader_name: string;
  created_at: Date;
}

const EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const SELECT = `
  select a.id, a.observation_id, a.file_name, a.content_type, a.size_bytes, a.storage_key, a.status,
         a.uploaded_by, u.name as uploader_name, a.created_at
  from attachments a join users u on u.id = a.uploaded_by`;

const toAttachment = (r: AttachmentRow, url?: string): Attachment => ({
  id: r.id,
  fileName: r.file_name,
  contentType: r.content_type,
  size: r.size_bytes,
  uploadedBy: { id: r.uploaded_by, name: r.uploader_name },
  createdAt: r.created_at.toISOString(),
  ...(url ? { url } : {}),
});

/**
 * Two-step upload: the API records a pending attachment and signs an upload straight to
 * object storage; the browser uploads; then the API checks what actually landed before
 * marking it ready. File bytes never pass through the API.
 */
@Injectable()
export class AttachmentsService {
  constructor(
    private readonly db: DbService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  start(ctx: AuthContext, observationId: string, input: CreateAttachmentInput): Promise<AttachmentUpload> {
    return this.db.tenant(ctx, async (tx) => {
      const obs = await tx.one<{ number: number }>('select number from observations where id = $1 for update', [observationId]);
      if (!obs) throw new NotFoundException('Observation not found');
      const count = await tx.one<{ n: number }>('select count(*)::int as n from attachments where observation_id = $1', [observationId]);
      if ((count?.n ?? 0) >= MAX_ATTACHMENTS_PER_OBSERVATION) {
        throw new ConflictException(`An observation can have up to ${MAX_ATTACHMENTS_PER_OBSERVATION} photos`);
      }
      const id = randomUUID();
      // Keys are namespaced by organisation, and never derived from the user's file name.
      const key = `${ctx.orgId}/${observationId}/${id}.${EXTENSION[input.contentType]}`;
      await tx.query(
        `insert into attachments (id, org_id, observation_id, uploaded_by, file_name, content_type, size_bytes, storage_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, ctx.orgId, observationId, ctx.userId, input.fileName, input.contentType, input.size, key],
      );
      const row = await this.load(tx, id);
      // The signed policy caps the size at what was declared, so the upload can't be larger.
      const upload = await this.storage.presignUpload(key, input.contentType, Math.min(input.size, MAX_ATTACHMENT_BYTES));
      await audit(tx, ctx, 'attachment.started', 'observation', observationId, { ref: observationRef(obs.number), fileName: input.fileName });
      return { attachment: toAttachment(row), upload };
    });
  }

  async complete(ctx: AuthContext, id: string): Promise<Attachment> {
    const result = await this.db.tenant(ctx, async (tx) => {
      const row = await this.load(tx, id, true);
      if (row.uploaded_by !== ctx.userId) throw new ForbiddenException('Only the uploader can finish this upload');
      if (row.status === 'ready') return toAttachment(row, await this.storage.presignDownload(row.storage_key, row.file_name));

      const stored = await this.storage.stat(row.storage_key);
      if (!stored) throw new ConflictException('The file has not been uploaded yet');
      if (stored.size !== row.size_bytes || stored.contentType !== row.content_type) {
        // Don't keep something other than what was declared. Return instead of throwing,
        // so this delete commits rather than rolling back with the error.
        await tx.query('delete from attachments where id = $1', [id]);
        tx.afterCommit(() => this.storage.delete(row.storage_key));
        return 'mismatch' as const;
      }
      await tx.query(`update attachments set status = 'ready' where id = $1`, [id]);
      await audit(tx, ctx, 'attachment.added', 'observation', row.observation_id, { fileName: row.file_name, size: row.size_bytes });
      return toAttachment({ ...row, status: 'ready' }, await this.storage.presignDownload(row.storage_key, row.file_name));
    });
    if (result === 'mismatch') throw new UnprocessableEntityException('The uploaded file does not match what was declared');
    return result;
  }

  list(ctx: AuthContext, observationId: string): Promise<Attachment[]> {
    return this.db.tenant(ctx, async (tx) => {
      const obs = await tx.one('select 1 from observations where id = $1', [observationId]);
      if (!obs) throw new NotFoundException('Observation not found');
      const rows = await tx.query<AttachmentRow>(`${SELECT} where a.observation_id = $1 and a.status = 'ready' order by a.created_at`, [observationId]);
      return Promise.all(rows.map(async (r) => toAttachment(r, await this.storage.presignDownload(r.storage_key, r.file_name))));
    });
  }

  remove(ctx: AuthContext, id: string): Promise<void> {
    return this.db.tenant(ctx, async (tx) => {
      const row = await this.load(tx, id, true);
      if (row.uploaded_by !== ctx.userId && !can(ctx.role, 'observation:assign')) {
        throw new ForbiddenException('Only the uploader or an admin can remove this photo');
      }
      await tx.query('delete from attachments where id = $1', [id]);
      await audit(tx, ctx, 'attachment.removed', 'observation', row.observation_id, { fileName: row.file_name });
      // Delete the bytes only once the row is gone for good.
      tx.afterCommit(() => this.storage.delete(row.storage_key));
    });
  }

  private async load(tx: Tx, id: string, lock = false): Promise<AttachmentRow> {
    const row = await tx.one<AttachmentRow>(`${SELECT} where a.id = $1 ${lock ? 'for update of a' : ''}`, [id]);
    if (!row) throw new NotFoundException('Attachment not found');
    return row;
  }
}

@Controller()
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get('observations/:id/attachments')
  @RequirePermission('observation:read')
  list(@Auth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.attachments.list(auth, id);
  }

  @Post('observations/:id/attachments')
  @RequirePermission('comment:create')
  start(@Auth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(createAttachmentSchema)) body: CreateAttachmentInput) {
    return this.attachments.start(auth, id, body);
  }

  @Post('attachments/:id/complete')
  @HttpCode(200)
  @RequirePermission('comment:create')
  complete(@Auth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.attachments.complete(auth, id);
  }

  @Delete('attachments/:id')
  @HttpCode(204)
  @RequirePermission('comment:create')
  remove(@Auth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.attachments.remove(auth, id);
  }
}

@Module({ controllers: [AttachmentsController], providers: [AttachmentsService] })
export class AttachmentsModule {}
