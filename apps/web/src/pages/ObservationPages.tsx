import { canEditObservation, CATEGORY_LABEL, type Status } from '@fieldwatch/shared';
import { ArrowLeft, Download, Pencil, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { TransitionButtons } from '../components/ObservationCard';
import { EditObservationModal, NewObservationModal } from '../components/ObservationForm';
import { PhotosCard } from '../components/Photos';
import { Avatar, Button, Card, DueLabel, Empty, ErrorNote, PageHeader, Select, SeverityBadge, Spinner, StatusBadge, Textarea, timeAgo } from '../components/ui';
import { download } from '../lib/api';
import { Can, useAuth, useSession } from '../lib/auth';
import { exportPath, useAddComment, useAssign, useComments, useMembers, useObservation, useObservationPages, useTransition } from '../lib/queries';
import { useToast } from '../lib/toast';
import { FilterBar, useFilters } from './BoardPage';

export function ObservationsListPage() {
  const f = useFilters();
  const q = useObservationPages(f.filters);
  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const toast = useToast();
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  const exportCsv = async () => {
    setExporting(true);
    try {
      await download(exportPath(f.filters));
    } catch (err) {
      toast({ title: 'Export failed', body: (err as Error).message, tone: 'error' });
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <PageHeader
        title="All observations"
        subtitle="Every report in your organisation, newest first."
        actions={
          <>
            <Button onClick={() => void exportCsv()} disabled={exporting} title="Download the filtered list as CSV">
              <Download className="size-4" /> {exporting ? 'Exporting…' : 'Export CSV'}
            </Button>
            <Can permission="observation:create">
              <Button variant="primary" onClick={() => setCreating(true)}>
                <Plus className="size-4" /> New observation
              </Button>
            </Can>
          </>
        }
      />
      <FilterBar f={f} showStatus />
      {q.isLoading ? (
        <Spinner />
      ) : items.length === 0 ? (
        <Empty title="No observations match" body="Try clearing a filter." />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium tracking-wide text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3">Ref</th>
                  <th className="px-4 py-3">Observation</th>
                  <th className="px-4 py-3">Severity</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Assignee</th>
                  <th className="px-4 py-3">Due</th>
                  <th className="px-4 py-3">Reported</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((o) => (
                  <tr key={o.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-xs text-slate-500">{o.ref}</td>
                    <td className="max-w-md px-4 py-3">
                      <Link to={`/observations/${o.id}`} className="font-medium text-slate-900 hover:text-indigo-700">
                        {o.title}
                      </Link>
                      <p className="text-xs text-slate-500">
                        {o.site.name} · {CATEGORY_LABEL[o.category]}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <SeverityBadge severity={o.severity} />
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={o.status} />
                    </td>
                    <td className="px-4 py-3 text-slate-600">{o.assignee?.name ?? '—'}</td>
                    <td className="px-4 py-3">
                      <DueLabel status={o.status} dueAt={o.dueAt} />
                    </td>
                    <td className="px-4 py-3 text-slate-500">{timeAgo(o.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {q.hasNextPage && (
            <div className="border-t border-slate-200 p-3 text-center">
              <Button onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                {q.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            </div>
          )}
        </Card>
      )}
      {creating && <NewObservationModal onClose={() => setCreating(false)} />}
    </>
  );
}

export function ObservationDetailPage() {
  const { id = '' } = useParams();
  const session = useSession();
  const { can } = useAuth();
  const actor = { userId: session.user.id, role: session.org.role };
  const { data: o, isLoading, error } = useObservation(id);
  const comments = useComments(id);
  const members = useMembers();
  const transition = useTransition();
  const assign = useAssign(id);
  const addComment = useAddComment(id);
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [comment, setComment] = useState('');

  if (isLoading) return <Spinner />;
  if (error || !o) return <ErrorNote error={error ?? new Error('Not found')} />;

  const editable = canEditObservation(actor, { status: o.status, reportedBy: o.reportedBy.id, assigneeId: o.assignee?.id ?? null });

  const move = (to: Status) =>
    transition.mutate({ id: o.id, to }, { onError: (err) => toast({ title: `Couldn't move ${o.ref}`, body: (err as Error).message, tone: 'error' }) });

  const submitComment = async (e: FormEvent) => {
    e.preventDefault();
    if (!comment.trim()) return;
    await addComment.mutateAsync(comment);
    setComment('');
  };

  return (
    <>
      <Link to="/board" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" /> Board
      </Link>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card className="p-6">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm text-slate-400">{o.ref}</span>
              <StatusBadge status={o.status} />
              <SeverityBadge severity={o.severity} />
              {editable && (
                <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setEditing(true)}>
                  <Pencil className="size-3.5" /> Edit
                </Button>
              )}
            </div>
            <h1 className="text-xl font-semibold tracking-tight">{o.title}</h1>
            <p className="mt-1 text-sm text-slate-500">
              {CATEGORY_LABEL[o.category]} at {o.site.name} · reported by {o.reportedBy.name} {timeAgo(o.createdAt)}
            </p>
            {o.description && <p className="mt-4 text-sm leading-relaxed whitespace-pre-wrap text-slate-700">{o.description}</p>}
            <div className="mt-6 border-t border-slate-100 pt-4">
              <TransitionButtons actor={actor} observation={o} onMove={move} busy={transition.isPending} />
            </div>
          </Card>

          <PhotosCard observationId={o.id} />

          <Card className="p-6">
            <h2 className="mb-4 text-sm font-semibold text-slate-900">Activity</h2>
            {comments.isLoading ? (
              <Spinner />
            ) : (
              <ol className="space-y-4" data-testid="activity">
                {comments.data?.map((c) => (
                  <li key={c.id} className="flex gap-3">
                    <Avatar name={c.author.name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs text-slate-500">
                        <span className="font-medium text-slate-800">{c.author.name}</span> · {timeAgo(c.createdAt)}
                      </p>
                      {c.kind === 'status_change' ? (
                        <p className="mt-0.5 text-sm text-slate-600 italic">moved this: {c.body}</p>
                      ) : (
                        <p className="mt-0.5 text-sm whitespace-pre-wrap text-slate-800">{c.body}</p>
                      )}
                    </div>
                  </li>
                ))}
                {comments.data?.length === 0 && <p className="text-sm text-slate-500">No activity yet.</p>}
              </ol>
            )}
            <Can permission="comment:create">
              <form onSubmit={submitComment} className="mt-6 space-y-2">
                <Textarea rows={2} placeholder="Add an update for the team" value={comment} onChange={(e) => setComment(e.target.value)} aria-label="Comment" />
                <div className="flex justify-end">
                  <Button type="submit" variant="primary" size="sm" disabled={addComment.isPending || !comment.trim()}>
                    Post update
                  </Button>
                </div>
              </form>
            </Can>
          </Card>
        </div>

        <Card className="h-fit p-6">
          <dl className="space-y-4 text-sm">
            <div>
              <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">Assignee</dt>
              <dd className="mt-1">
                {can('observation:assign') && o.status !== 'closed' ? (
                  <Select value={o.assignee?.id ?? ''} onChange={(e) => assign.mutate(e.target.value || null)} aria-label="Assignee" disabled={assign.isPending}>
                    <option value="">Unassigned</option>
                    {members.data
                      ?.filter((m) => m.role !== 'viewer')
                      .map((m) => (
                        <option key={m.userId} value={m.userId}>
                          {m.name}
                        </option>
                      ))}
                  </Select>
                ) : (
                  <span className="text-slate-800">{o.assignee?.name ?? 'Unassigned'}</span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">Due</dt>
              <dd className="mt-1 text-slate-800">
                {o.dueAt ? new Date(o.dueAt).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—'} <DueLabel status={o.status} dueAt={o.dueAt} />
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">Site</dt>
              <dd className="mt-1 text-slate-800">
                {o.site.name} ({o.site.code})
              </dd>
            </div>
            {o.resolvedAt && (
              <div>
                <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">Resolved</dt>
                <dd className="mt-1 text-slate-800">{new Date(o.resolvedAt).toLocaleString()}</dd>
              </div>
            )}
            <div>
              <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">Version</dt>
              <dd className="mt-1 text-slate-500">v{o.version} · updated {timeAgo(o.updatedAt)}</dd>
            </div>
          </dl>
          <ErrorNote error={assign.error} />
        </Card>
      </div>
      {editing && <EditObservationModal observation={o} onClose={() => setEditing(false)} />}
    </>
  );
}
