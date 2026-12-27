import { allowedTargets, SEVERITIES, SEVERITY_LABEL, STATUS_LABEL, STATUSES, type Observation, type Status } from '@fieldwatch/shared';
import { Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ObservationCard } from '../components/ObservationCard';
import { NewObservationModal } from '../components/ObservationForm';
import { Button, cx, Input, PageHeader, Select, Spinner } from '../components/ui';
import { Can, useSession } from '../lib/auth';
import { useObservations, useSites, useTransition, type ObservationFilters } from '../lib/queries';
import { useToast } from '../lib/toast';

export function useFilters() {
  const [filters, setFilters] = useState<ObservationFilters>({});
  const [search, setSearch] = useState('');
  return { filters: { ...filters, q: search.trim() || undefined }, setFilters, search, setSearch };
}

export function FilterBar({ f, showStatus }: { f: ReturnType<typeof useFilters>; showStatus?: boolean }) {
  const sites = useSites();
  const { filters, setFilters, search, setSearch } = f;
  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      <div className="relative w-full sm:w-72">
        <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-slate-400" />
        <Input className="pl-8" placeholder="Search or jump to OBS-12" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search observations" />
      </div>
      <Select className="w-auto" value={filters.siteId ?? ''} onChange={(e) => setFilters({ ...filters, siteId: e.target.value || undefined })} aria-label="Site">
        <option value="">All sites</option>
        {sites.data?.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
      <Select className="w-auto" value={filters.severity ?? ''} onChange={(e) => setFilters({ ...filters, severity: e.target.value || undefined })} aria-label="Severity">
        <option value="">Any severity</option>
        {SEVERITIES.map((s) => (
          <option key={s} value={s}>
            {SEVERITY_LABEL[s]}
          </option>
        ))}
      </Select>
      {showStatus && (
        <Select className="w-auto" value={filters.status ?? ''} onChange={(e) => setFilters({ ...filters, status: (e.target.value || undefined) as Status | undefined })} aria-label="Status">
          <option value="">Any status</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </Select>
      )}
      <Select className="w-auto" value={filters.assigneeId ?? ''} onChange={(e) => setFilters({ ...filters, assigneeId: e.target.value || undefined })} aria-label="Assignee">
        <option value="">Anyone</option>
        <option value="me">Assigned to me</option>
        <option value="none">Unassigned</option>
      </Select>
      <label className="flex items-center gap-1.5 px-2 text-sm text-slate-600">
        <input type="checkbox" className="rounded border-slate-300" checked={Boolean(filters.overdue)} onChange={(e) => setFilters({ ...filters, overdue: e.target.checked || undefined })} />
        Overdue only
      </label>
    </div>
  );
}

const COLUMN_TINT: Record<Status, string> = {
  open: 'bg-sky-500',
  in_progress: 'bg-violet-500',
  resolved: 'bg-emerald-500',
  closed: 'bg-slate-400',
};

export function BoardPage() {
  const session = useSession();
  const actor = { userId: session.user.id, role: session.org.role };
  const f = useFilters();
  const { data, isLoading } = useObservations(f.filters);
  const transition = useTransition();
  const toast = useToast();
  const navigate = useNavigate();
  const [dragging, setDragging] = useState<Observation | null>(null);
  const [creating, setCreating] = useState(false);
  const [over, setOver] = useState<Status | null>(null);

  const columns = useMemo(() => {
    const by: Record<Status, Observation[]> = { open: [], in_progress: [], resolved: [], closed: [] };
    for (const o of data?.items ?? []) by[o.status].push(o);
    return by;
  }, [data]);

  // While dragging, light up only the columns this person may drop into.
  const allowed = dragging
    ? new Set(allowedTargets(actor, { status: dragging.status, reportedBy: dragging.reportedBy.id, assigneeId: dragging.assignee?.id ?? null }))
    : new Set<Status>();

  const drop = (to: Status) => {
    setOver(null);
    const o = dragging;
    setDragging(null);
    if (!o || o.status === to) return;
    if (!allowed.has(to)) {
      toast({ title: `You can't move ${o.ref} to ${STATUS_LABEL[to]}`, tone: 'error' });
      return;
    }
    transition.mutate(
      { id: o.id, to },
      { onError: (err) => toast({ title: `Couldn't move ${o.ref}`, body: (err as Error).message, tone: 'error' }) },
    );
  };

  return (
    <>
      <PageHeader
        title="Corrective-action board"
        subtitle="Drag a card to move it through the workflow. Everyone in your organisation sees changes live."
        actions={
          <Can permission="observation:create">
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus className="size-4" /> New observation
            </Button>
          </Can>
        }
      />
      <FilterBar f={f} />
      {isLoading ? (
        <Spinner />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          {STATUSES.map((status) => (
            <section
              key={status}
              aria-label={STATUS_LABEL[status]}
              data-testid={`column-${status}`}
              onDragOver={(e) => {
                if (dragging && allowed.has(status)) {
                  e.preventDefault();
                  setOver(status);
                }
              }}
              onDragLeave={() => setOver((s) => (s === status ? null : s))}
              onDrop={(e) => {
                e.preventDefault();
                drop(status);
              }}
              className={cx(
                'flex min-h-64 flex-col rounded-xl bg-slate-100/70 p-2 transition',
                dragging && !allowed.has(status) && dragging.status !== status && 'opacity-50',
                over === status && 'drop-ok bg-indigo-50',
              )}
            >
              <header className="flex items-center justify-between px-2 py-1.5">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                  <span className={cx('size-2 rounded-full', COLUMN_TINT[status])} />
                  {STATUS_LABEL[status]}
                </h2>
                <span className="rounded-full bg-white px-2 text-xs font-medium text-slate-500">{columns[status].length}</span>
              </header>
              <div className="mt-1 flex flex-1 flex-col gap-2">
                {columns[status].slice(0, status === 'closed' ? 15 : undefined).map((o) => (
                  <ObservationCard
                    key={o.id}
                    observation={o}
                    draggable={allowedTargets(actor, { status: o.status, reportedBy: o.reportedBy.id, assigneeId: o.assignee?.id ?? null }).length > 0}
                    onDragStart={() => setDragging(o)}
                    onDragEnd={() => setDragging(null)}
                  />
                ))}
                {status === 'closed' && columns.closed.length > 15 && (
                  <button className="py-2 text-xs font-medium text-indigo-600" onClick={() => navigate('/observations')}>
                    {columns.closed.length - 15} more in All observations
                  </button>
                )}
              </div>
            </section>
          ))}
        </div>
      )}
      {creating && <NewObservationModal onClose={() => setCreating(false)} />}
    </>
  );
}
