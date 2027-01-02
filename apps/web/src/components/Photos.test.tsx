import type { Attachment } from '@fieldwatch/shared';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '../lib/api';
import { uploadPhoto } from '../lib/queries';
import { PhotoGrid, photoProblem } from './Photos';

const photo = (o: Partial<Attachment> = {}): Attachment => ({
  id: 'a1',
  fileName: 'rail.jpg',
  contentType: 'image/jpeg',
  size: 2048,
  uploadedBy: { id: 'lina', name: 'Lina Qureshi' },
  createdAt: new Date().toISOString(),
  url: 'http://localhost:9000/attachments/o/x/a1.jpg?X-Amz-Signature=abc',
  ...o,
});

afterEach(() => vi.restoreAllMocks());

describe('photoProblem', () => {
  it('checks type and size before uploading', () => {
    expect(photoProblem({ type: 'image/png', size: 1000 })).toBeNull();
    expect(photoProblem({ type: 'application/pdf', size: 1000 })).toMatch(/JPEG, PNG or WebP/);
    expect(photoProblem({ type: 'image/jpeg', size: 11 * 1024 * 1024 })).toMatch(/10 MB/);
    expect(photoProblem({ type: 'image/jpeg', size: 0 })).toMatch(/empty/);
  });
});

describe('PhotoGrid', () => {
  it('shows photos and removal only where allowed', async () => {
    const onRemove = vi.fn();
    render(<PhotoGrid photos={[photo(), photo({ id: 'a2', fileName: 'spill.png', uploadedBy: { id: 'omar', name: 'Omar' } })]} canRemove={(p) => p.uploadedBy.id === 'lina'} onRemove={onRemove} />);
    expect(screen.getByAltText('rail.jpg')).toHaveAttribute('src', expect.stringContaining('X-Amz-Signature'));
    expect(screen.queryByRole('button', { name: 'Remove spill.png' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove rail.jpg' }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1' }));
  });
});

describe('uploadPhoto', () => {
  it('asks for a signed upload, posts the file to storage, then completes it', async () => {
    setSession({ accessToken: 't', expiresIn: 900, user: { id: 'u', email: 'e', name: 'n' }, org: { id: 'o', name: 'O', slug: 'o', role: 'inspector' }, orgs: [] });
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === '/api/observations/obs1/attachments') {
        return new Response(JSON.stringify({ attachment: photo({ url: undefined }), upload: { url: 'http://localhost:9000/attachments', fields: { key: 'o/obs1/a1.jpg', Policy: 'p' } } }), { status: 201 });
      }
      if (url === 'http://localhost:9000/attachments') return new Response(null, { status: 204 });
      return new Response(JSON.stringify(photo()), { status: 200 });
    });

    const file = new File([new Uint8Array(2048)], 'rail.jpg', { type: 'image/jpeg' });
    const done = await uploadPhoto('obs1', file);

    expect(calls.map((c) => c.url)).toEqual(['/api/observations/obs1/attachments', 'http://localhost:9000/attachments', '/api/attachments/a1/complete']);
    const form = calls[1]!.init!.body as FormData;
    expect(form.get('key')).toBe('o/obs1/a1.jpg');
    expect((form.get('file') as File).name).toBe('rail.jpg');
    // The bearer token is for our API only, never sent to storage.
    expect(calls[1]!.init!.headers).toBeUndefined();
    expect(done.url).toContain('X-Amz-Signature');
    setSession(null);
  });
});
