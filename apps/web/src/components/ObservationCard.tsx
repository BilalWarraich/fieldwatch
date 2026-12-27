import { allowedTargets, STATUS_LABEL, type Actor, type Observation, type Status } from '@fieldwatch/shared';
import { MessageSquare } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Avatar, Button, cx, DueLabel, SeverityBadge } from './ui';

export function ObservationCard({
  observation: o,
  draggable,
  onDragStart,
  onDragEnd,
}: {
  observation: Observation;
  draggable?: boolean;
  onDragStart?: () => void;
  onDragEnd?: () => void;
}) {
  return (
    <article
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', o.id);
        e.dataTransfer.effectAllowed = 'move';
        onDragStart?.();
      }}
      onDragEnd={onDragEnd}
      data-testid="observation-card"
      className={cx(
        'group rounded-lg border border-slate-200 bg-white p-3 shadow-sm transition hover:border-slate-300 hover:shadow',
        draggable && 'cursor-grab active:cursor-grabbing',
      )}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="font-mono text-xs text-slate-400">
          {o.ref} · {o.site.code}
        </span>
        <SeverityBadge severity={o.severity} />
      </div>
      <Link to={`/observations/${o.id}`} className="block text-sm leading-snug font-medium text-slate-900 hover:text-indigo-700" draggable={false}>
        {o.title}
      </Link>
      <div className="mt-3 flex items-center justify-between">
        <DueLabel status={o.status} dueAt={o.dueAt} />
        <div className="ml-auto flex items-center gap-2">
          {o.commentCount > 0 && (
            <span className="flex items-center gap-0.5 text-xs text-slate-400">
              <MessageSquare className="size-3.5" />
              {o.commentCount}
            </span>
          )}
          {o.assignee ? <Avatar name={o.assignee.name} size="sm" /> : <span className="text-xs text-slate-400">Unassigned</span>}
        </div>
      </div>
    </article>
  );
}

const ACTION_LABEL: Partial<Record<`${Status}>${Status}`, string>> = {
  'open>in_progress': 'Start work',
  'in_progress>open': 'Move back to open',
  'in_progress>resolved': 'Mark resolved',
  'resolved>closed': 'Verify and close',
  'resolved>in_progress': 'Send back for rework',
  'closed>open': 'Reopen',
};

/** Only the moves this person may make right now, computed with the same rules the API enforces. */
export function TransitionButtons({
  actor,
  observation,
  onMove,
  busy,
}: {
  actor: Actor;
  observation: Observation;
  onMove: (to: Status) => void;
  busy?: boolean;
}) {
  const targets = allowedTargets(actor, {
    status: observation.status,
    reportedBy: observation.reportedBy.id,
    assigneeId: observation.assignee?.id ?? null,
  });
  if (!targets.length) return <p className="text-sm text-slate-500">No workflow actions available to you.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {targets.map((to, i) => (
        <Button key={to} variant={i === 0 ? 'primary' : 'secondary'} disabled={busy} onClick={() => onMove(to)}>
          {ACTION_LABEL[`${observation.status}>${to}`] ?? STATUS_LABEL[to]}
        </Button>
      ))}
    </div>
  );
}
