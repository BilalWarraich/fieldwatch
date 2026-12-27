import { CATEGORIES, CATEGORY_LABEL, SEVERITIES, SEVERITY_LABEL, type Category, type Observation, type Severity } from '@fieldwatch/shared';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useCreateObservation, useMembers, useSites, useUpdateObservation } from '../lib/queries';
import { useToast } from '../lib/toast';
import { Button, ErrorNote, Field, Input, Modal, Select, Textarea } from './ui';

interface Draft {
  title: string;
  description: string;
  category: Category;
  severity: Severity;
  siteId: string;
  assigneeId: string;
  dueAt: string;
}

const toLocalDate = (iso: string | null) => (iso ? iso.slice(0, 10) : '');
const fromLocalDate = (d: string) => (d ? new Date(`${d}T17:00:00`).toISOString() : null);

export function NewObservationModal({ onClose, onCreated }: { onClose: () => void; onCreated?: (o: Observation) => void }) {
  const { can } = useAuth();
  const sites = useSites();
  const members = useMembers();
  const create = useCreateObservation();
  const [draft, setDraft] = useState<Draft>({
    title: '',
    description: '',
    category: 'unsafe_condition',
    severity: 'medium',
    siteId: '',
    assigneeId: '',
    dueAt: '',
  });
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const siteId = draft.siteId || sites.data?.[0]?.id || '';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const o = await create.mutateAsync({
      title: draft.title,
      description: draft.description,
      category: draft.category,
      severity: draft.severity,
      siteId,
      assigneeId: draft.assigneeId || null,
      dueAt: fromLocalDate(draft.dueAt),
    });
    onCreated?.(o);
    onClose();
  };

  return (
    <Modal title="Report an observation" onClose={onClose} wide>
      {sites.data && sites.data.length === 0 ? (
        <p className="text-sm text-slate-600">Add a site first. Observations are always filed against a site.</p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field label="What did you see?">
            <Input autoFocus required minLength={3} value={draft.title} onChange={(e) => set('title', e.target.value)} placeholder="Missing guard rail on level 6" />
          </Field>
          <Field label="Details">
            <Textarea rows={3} value={draft.description} onChange={(e) => set('description', e.target.value)} placeholder="Where exactly, who was involved, what you did straight away" />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Site">
              <Select value={siteId} onChange={(e) => set('siteId', e.target.value)}>
                {sites.data?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Category">
              <Select value={draft.category} onChange={(e) => set('category', e.target.value as Category)}>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABEL[c]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Severity">
              <Select value={draft.severity} onChange={(e) => set('severity', e.target.value as Severity)}>
                {SEVERITIES.map((s) => (
                  <option key={s} value={s}>
                    {SEVERITY_LABEL[s]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {can('observation:assign') && (
              <Field label="Assign to">
                <Select value={draft.assigneeId} onChange={(e) => set('assigneeId', e.target.value)}>
                  <option value="">Unassigned</option>
                  {members.data
                    ?.filter((m) => m.role !== 'viewer')
                    .map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.name}
                      </option>
                    ))}
                </Select>
              </Field>
            )}
            <Field label="Due" hint="Leave empty to use the default for the severity">
              <Input type="date" value={draft.dueAt} onChange={(e) => set('dueAt', e.target.value)} />
            </Field>
          </div>
          <ErrorNote error={create.error} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={create.isPending || !siteId}>
              {create.isPending ? 'Saving…' : 'Report observation'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/**
 * Edit form with optimistic-concurrency handling: if someone saved first, the API
 * answers 409 with their version, and we show it instead of overwriting their work.
 */
export function EditObservationModal({ observation, onClose }: { observation: Observation; onClose: () => void }) {
  const sites = useSites();
  const update = useUpdateObservation(observation.id);
  const toast = useToast();
  const [base, setBase] = useState(observation);
  const [conflict, setConflict] = useState<Observation | null>(null);
  const [draft, setDraft] = useState({
    title: observation.title,
    description: observation.description,
    category: observation.category,
    severity: observation.severity,
    siteId: observation.site.id,
    dueAt: toLocalDate(observation.dueAt),
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await update.mutateAsync({ ...draft, dueAt: fromLocalDate(draft.dueAt), version: base.version });
      toast({ title: `${observation.ref} saved`, tone: 'success' });
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.body?.current) setConflict(err.body.current as Observation);
    }
  };

  return (
    <Modal title={`Edit ${observation.ref}`} onClose={onClose} wide>
      {conflict && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
          <p className="font-medium">Someone else saved changes while you were editing.</p>
          <p className="mt-1">
            Their title: <span className="font-medium">“{conflict.title}”</span>. Your edits are still in the form.
          </p>
          <Button
            size="sm"
            className="mt-2"
            onClick={() => {
              setBase(conflict);
              setConflict(null);
              update.reset();
            }}
          >
            Keep my edits and save over theirs
          </Button>
        </div>
      )}
      <form onSubmit={submit} className="space-y-4">
        <Field label="Title">
          <Input required value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        </Field>
        <Field label="Details">
          <Textarea rows={4} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label="Site">
            <Select value={draft.siteId} onChange={(e) => setDraft({ ...draft, siteId: e.target.value })}>
              {sites.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Category">
            <Select value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as Category })}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABEL[c]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Severity">
            <Select value={draft.severity} onChange={(e) => setDraft({ ...draft, severity: e.target.value as Severity })}>
              {SEVERITIES.map((s) => (
                <option key={s} value={s}>
                  {SEVERITY_LABEL[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Due">
            <Input type="date" value={draft.dueAt} onChange={(e) => setDraft({ ...draft, dueAt: e.target.value })} />
          </Field>
        </div>
        {!conflict && <ErrorNote error={update.error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={update.isPending || Boolean(conflict)}>
            Save changes
          </Button>
        </div>
      </form>
    </Modal>
  );
}
