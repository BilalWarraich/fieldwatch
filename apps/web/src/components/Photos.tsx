import { ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, type Attachment } from '@fieldwatch/shared';
import { ImagePlus, Trash2 } from 'lucide-react';
import { useRef } from 'react';
import { useAuth, useSession } from '../lib/auth';
import { useAttachments, useRemoveAttachment, useUploadPhoto } from '../lib/queries';
import { useToast } from '../lib/toast';
import { Button, Card, Spinner } from './ui';

/** Client-side check with the same limits the API and the storage policy enforce. */
export function photoProblem(file: { type: string; size: number }): string | null {
  if (!(ATTACHMENT_TYPES as readonly string[]).includes(file.type)) return 'Photos must be JPEG, PNG or WebP';
  if (file.size > MAX_ATTACHMENT_BYTES) return 'Photos can be up to 10 MB';
  if (file.size === 0) return 'That file is empty';
  return null;
}

export function PhotoGrid({
  photos,
  canRemove,
  onRemove,
}: {
  photos: Attachment[];
  canRemove: (p: Attachment) => boolean;
  onRemove: (p: Attachment) => void;
}) {
  if (!photos.length) return <p className="text-sm text-slate-500">No photos yet.</p>;
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="photos">
      {photos.map((p) => (
        <li key={p.id} className="group relative overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
          <a href={p.url} target="_blank" rel="noreferrer" title={`${p.fileName} · ${p.uploadedBy.name}`}>
            <img src={p.url} alt={p.fileName} loading="lazy" className="aspect-square w-full object-cover" />
          </a>
          <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs text-slate-500">
            <span className="truncate">{p.uploadedBy.name}</span>
            {canRemove(p) && (
              <button onClick={() => onRemove(p)} className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label={`Remove ${p.fileName}`}>
                <Trash2 className="size-3.5" />
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function PhotosCard({ observationId }: { observationId: string }) {
  const session = useSession();
  const { can } = useAuth();
  const photos = useAttachments(observationId);
  const upload = useUploadPhoto(observationId);
  const remove = useRemoveAttachment(observationId);
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);

  const onFiles = async (files: FileList | null) => {
    for (const file of Array.from(files ?? [])) {
      const problem = photoProblem(file);
      if (problem) {
        toast({ title: `${file.name} wasn't added`, body: problem, tone: 'error' });
        continue;
      }
      try {
        await upload.mutateAsync(file);
      } catch (err) {
        toast({ title: `Couldn't upload ${file.name}`, body: (err as Error).message, tone: 'error' });
      }
    }
    if (input.current) input.current.value = '';
  };

  return (
    <Card className="p-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">Photos</h2>
        {can('comment:create') && (
          <>
            <input
              ref={input}
              type="file"
              accept={ATTACHMENT_TYPES.join(',')}
              multiple
              className="hidden"
              aria-label="Add photos"
              onChange={(e) => void onFiles(e.target.files)}
            />
            <Button size="sm" onClick={() => input.current?.click()} disabled={upload.isPending}>
              <ImagePlus className="size-3.5" /> {upload.isPending ? 'Uploading…' : 'Add photos'}
            </Button>
          </>
        )}
      </div>
      {photos.isLoading ? (
        <Spinner />
      ) : (
        <PhotoGrid
          photos={photos.data ?? []}
          canRemove={(p) => p.uploadedBy.id === session.user.id || can('observation:assign')}
          onRemove={(p) => {
            if (confirm(`Remove ${p.fileName}?`)) remove.mutate(p.id);
          }}
        />
      )}
    </Card>
  );
}
