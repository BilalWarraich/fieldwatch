import { ClipboardList, Gauge, History, KanbanSquare, LogOut, MapPin, ShieldCheck, Users } from 'lucide-react';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth, useSession } from '../lib/auth';
import { NotificationBell } from './NotificationBell';
import { useLive } from '../lib/realtime';
import { Avatar, cx } from './ui';

export function Layout() {
  const session = useSession();
  const { signOut, switchOrg, can } = useAuth();
  const { connected, online } = useLive();

  const nav = [
    { to: '/', label: 'Dashboard', icon: Gauge, show: true },
    { to: '/board', label: 'Board', icon: KanbanSquare, show: true },
    { to: '/observations', label: 'All observations', icon: ClipboardList, show: true },
    { to: '/sites', label: 'Sites', icon: MapPin, show: true },
    { to: '/team', label: 'Team', icon: Users, show: can('member:read') },
    { to: '/audit', label: 'Audit log', icon: History, show: can('audit:read') },
  ];

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="flex items-center gap-2 px-5 py-5">
          <span className="flex size-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <ShieldCheck className="size-5" />
          </span>
          <span className="flex-1 text-base font-semibold tracking-tight">Fieldwatch</span>
          <NotificationBell />
        </div>

        <div className="px-3">
          <label className="sr-only" htmlFor="org-switcher">
            Organisation
          </label>
          <select
            id="org-switcher"
            value={session.org.id}
            onChange={(e) => void switchOrg(e.target.value)}
            className="w-full truncate rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-sm font-medium text-slate-800 focus:ring-1 focus:ring-indigo-500 focus:outline-none"
          >
            {session.orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <p className="mt-1 px-1 text-xs text-slate-500">
            Your role: <span className="capitalize">{session.org.role}</span>
          </p>
        </div>

        <nav className="mt-4 flex-1 space-y-0.5 px-3" aria-label="Main">
          {nav
            .filter((n) => n.show)
            .map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                className={({ isActive }) =>
                  cx(
                    'flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium',
                    isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                  )
                }
              >
                <Icon className="size-4" />
                {label}
              </NavLink>
            ))}
        </nav>

        <div className="border-t border-slate-200 px-4 py-3">
          <div className="mb-3 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs text-slate-500" data-testid="live-status">
              <span className={cx('size-2 rounded-full', connected ? 'bg-emerald-500' : 'bg-slate-300')} />
              {connected ? `Live · ${online.length} online` : 'Connecting'}
            </span>
            <div className="flex -space-x-1.5">
              {online.slice(0, 5).map((p) => (
                <Avatar key={p.id} name={p.name} size="sm" />
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Avatar name={session.user.name} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{session.user.name}</p>
              <p className="truncate text-xs text-slate-500">{session.user.email}</p>
            </div>
            <button onClick={() => void signOut()} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Sign out">
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 md:hidden">
          <span className="font-semibold">Fieldwatch</span>
          <span className="text-sm text-slate-500">{session.org.name}</span>
        </header>
        <main className="mx-auto max-w-[1400px] px-4 py-6 md:px-8 md:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
