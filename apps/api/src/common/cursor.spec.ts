import { BadRequestException } from '@nestjs/common';
import { decodeCursor, encodeCursor } from './cursor';
import { slugify } from './slug';

describe('cursor', () => {
  it('round-trips', () => {
    const c = { createdAt: '2026-01-02T03:04:05.000Z', id: '0b7e3d7a-4b8e-4a39-9c43-5b2f2b8f1b11' };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
  });

  it('rejects garbage with a 400', () => {
    expect(() => decodeCursor('not-a-cursor')).toThrow(BadRequestException);
    expect(() => decodeCursor(Buffer.from('["nope","x"]').toString('base64url'))).toThrow(BadRequestException);
  });
});

describe('slugify', () => {
  it('makes URL-safe slugs with a random suffix', () => {
    expect(slugify('Acme Refinery, Jubail')).toMatch(/^acme-refinery-jubail-[0-9a-f]{6}$/);
    expect(slugify('***')).toMatch(/^org-[0-9a-f]{6}$/);
  });
});
