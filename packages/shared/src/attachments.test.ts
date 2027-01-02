import { describe, expect, it } from 'vitest';
import { createAttachmentSchema, MAX_ATTACHMENT_BYTES } from './index';

describe('createAttachmentSchema', () => {
  it('accepts photos and tidies the file name', () => {
    const r = createAttachmentSchema.parse({ fileName: ' scaffold <east>/"1".jpg ', contentType: 'image/jpeg', size: 2048 });
    expect(r.fileName).toBe('scaffold _east___1_.jpg');
  });

  it('rejects other file types and oversized files', () => {
    expect(createAttachmentSchema.safeParse({ fileName: 'a.pdf', contentType: 'application/pdf', size: 10 }).success).toBe(false);
    expect(createAttachmentSchema.safeParse({ fileName: 'a.jpg', contentType: 'image/jpeg', size: MAX_ATTACHMENT_BYTES + 1 }).success).toBe(false);
    expect(createAttachmentSchema.safeParse({ fileName: 'a.jpg', contentType: 'image/jpeg', size: 0 }).success).toBe(false);
  });
});
