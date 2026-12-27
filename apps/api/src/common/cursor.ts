import { BadRequestException } from '@nestjs/common';

/** Keyset pagination cursor over (created_at, id). Stable under concurrent inserts, unlike OFFSET. */
export interface Cursor {
  createdAt: string;
  id: string;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify([c.createdAt, c.id])).toString('base64url');
}

export function decodeCursor(raw: string): Cursor {
  try {
    const [createdAt, id] = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as [string, string];
    if (typeof createdAt !== 'string' || typeof id !== 'string' || Number.isNaN(Date.parse(createdAt))) {
      throw new Error('bad cursor');
    }
    return { createdAt, id };
  } catch {
    throw new BadRequestException('Invalid cursor');
  }
}
