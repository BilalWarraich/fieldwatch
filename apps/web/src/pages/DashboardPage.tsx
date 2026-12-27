import { SEVERITIES, SEVERITY_LABEL, STATUS_LABEL, STATUSES, type DashboardSummary } from '@fieldwatch/shared';
import { AlertTriangle, CheckCircle2, Clock, Flame } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Card, cx, ErrorNote, PageHeader, SEVERITY_DOT, Spinner } from '../components/ui';
import { useSession } from '../lib/auth';
import { useDashboard, useObservations } from '../lib/queries';
import { ObservationCard } from '../components/ObservationCard';

function Stat({ label, value, icon: Icon, tone }: { label: string; value: string | number; icon: typeof Flame; tone: string }) {
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-slate-500">{label}</p>
        <Icon className={cx('size-5', tone)} />
      </div>
      <p className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{value}</p>
    </Card>
  );
}

/** A small hand-rolled SVG chart: two series, no chart library needed. */
function TrendChart({ trend }: { trend: DashboardSummary['trend'] }) {
  const max = Math.max(1, ...trend.flatMap((d) => [d.reported, d.resolved]));
  const w = 640;
  const h = 160;
  const slot = w / trend.length;
  const bar = Math.max(4, slot / 3 - 2);
  return (
    <svg viewBox={`0 0 ${w} ${h + 24}`} className="w-full" role="img" aria-label="Observations reported and resolved per day">
      {[0.25, 0.5, 0.75, 1].map((t) => (
        <line key={t} x1={0} x2={w} y1={h - h * t} y2={h - h * t} className="stroke-slate-100" />
      ))}
      {trend.map((d, i) => {
        const x = i * slot + slot / 2;
        const rh = (d.reported / max) * h;
        const sh = (d.resolved / max) * h;
        return (
          <g key={d.day}>
            <title>{`${d.day}: ${d.reported} reported, ${d.resolved} resolved`}</title>
            <rect x={x - bar - 1} y={h - rh} width={bar} height={rh} rx={2} className="fill-indigo-500" />
            <rect x={x + 1} y={h - sh} width={bar} height={sh} rx={2} className="fill-emerald-400" />
            {i % 2 === 0 && (
              <text x={x} y={h + 16} textAnchor="middle" className="fill-slate-400 text-[10px]">
                {new Date(`${d.day}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function DashboardPage() {
  const session = useSession();
  const { data, isLoading, error } = useDashboard();
  const critical = useObservations({ severity: 'critical' });
  const criticalOpen = critical.data?.items.filter((o) => o.status === 'open' || o.status === 'in_progress') ?? [];

  if (isLoading) return <Spinner />;
  if (error || !data) return <ErrorNote error={error} />;

  const open = data.byStatus.open + data.byStatus.in_progress;
  const totalOpenBySeverity = Math.max(1, SEVERITIES.reduce((n, s) => n + data.bySeverity[s], 0));

  return (
    <>
      <PageHeader title={`Good to see you, ${session.user.name.split(' ')[0]}`} subtitle={`${session.org.name} · last 14 days`} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Open actions" value={open} icon={AlertTriangle} tone="text-amber-500" />
        <Stat label="Overdue" value={data.overdue} icon={Clock} tone="text-red-500" />
        <Stat label="Open critical" value={data.openCritical} icon={Flame} tone="text-red-600" />
        <Stat label="Mean time to resolve" value={data.meanHoursToResolve == null ? '—' : `${Math.round(data.meanHoursToResolve)}h`} icon={CheckCircle2} tone="text-emerald-500" />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Reported vs resolved</h2>
            <div className="flex items-center gap-4 text-xs text-slate-500">
              <span className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-indigo-500" /> Reported
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-emerald-400" /> Resolved
              </span>
            </div>
          </div>
          <TrendChart trend={data.trend} />
        </Card>

        <Card className="p-5">
          <h2 className="mb-4 text-sm font-semibold">Open work by severity</h2>
          <div className="mb-4 flex h-3 overflow-hidden rounded-full bg-slate-100">
            {SEVERITIES.map((s) => (
              <div key={s} className={SEVERITY_DOT[s]} style={{ width: `${(data.bySeverity[s] / totalOpenBySeverity) * 100}%` }} />
            ))}
          </div>
          <ul className="space-y-2 text-sm">
            {[...SEVERITIES].reverse().map((s) => (
              <li key={s} className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-slate-600">
                  <span className={cx('size-2 rounded-full', SEVERITY_DOT[s])} />
                  {SEVERITY_LABEL[s]}
                </span>
                <span className="font-medium tabular-nums">{data.bySeverity[s]}</span>
              </li>
            ))}
          </ul>
          <h2 className="mt-6 mb-3 text-sm font-semibold">Pipeline</h2>
          <ul className="space-y-2 text-sm">
            {STATUSES.map((s) => (
              <li key={s} className="flex items-center justify-between text-slate-600">
                {STATUS_LABEL[s]} <span className="font-medium text-slate-900 tabular-nums">{data.byStatus[s]}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="p-5">
          <h2 className="mb-4 text-sm font-semibold">Open work by site</h2>
          <ul className="space-y-3">
            {data.bySite.map((s) => {
              const pct = open ? (s.open / open) * 100 : 0;
              return (
                <li key={s.siteId}>
                  <div className="mb-1 flex justify-between text-sm">
                    <span className="text-slate-700">{s.name}</span>
                    <span className="font-medium tabular-nums">{s.open}</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-100">
                    <div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${pct}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
        <div className="lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Open critical items</h2>
            <Link to="/board" className="text-sm font-medium text-indigo-600 hover:text-indigo-500">
              Go to board
            </Link>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {criticalOpen.slice(0, 6).map((o) => <ObservationCard key={o.id} observation={o} />)}
            {critical.data && criticalOpen.length === 0 && <p className="text-sm text-slate-500">Nothing critical is open. Nice.</p>}
          </div>
        </div>
      </div>
    </>
  );
}
