import type { Notification } from '@fieldwatch/shared';
import { AtSign, Bell, UserCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMarkRead, useNotifications } from '../lib/queries';
import { cx, timeAgo } from './ui';

export function NotificationList({
  items,
  onOpen,
  onMarkAll,
}: {
  items: Notification[];
  onOpen: (n: Notification) => void;
  onMarkAll: () => void;
}) {
  const unread = items.filter((n) => !n.readAt).length;
  return (
    <div className="w-80">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
        <p className="text-sm font-semibold">Notifications</p>
        {unread > 0 && (
          <button className="text-xs font-medium text-indigo-600 hover:text-indigo-500" onClick={onMarkAll}>
            Mark all read
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-slate-500">You're all caught up.</p>
      ) : (
        <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
          {items.map((n) => {
            const Icon = n.kind === 'mentioned' ? AtSign : UserCheck;
            return (
              <li key={n.id}>
                <button
                  onClick={() => onOpen(n)}
                  className={cx('flex w-full gap-3 px-4 py-3 text-left hover:bg-slate-50', !n.readAt && 'bg-indigo-50/50')}
                  data-testid="notification"
                >
                  <Icon className={cx('mt-0.5 size-4 shrink-0', n.readAt ? 'text-slate-400' : 'text-indigo-600')} />
                  <span className="min-w-0 flex-1">
                    <span className={cx('block text-sm', n.readAt ? 'text-slate-600' : 'font-medium text-slate-900')}>{n.body}</span>
                    <span className="text-xs text-slate-400">{timeAgo(n.createdAt)}</span>
                  </span>
                  {!n.readAt && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-indigo-600" aria-label="Unread" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function NotificationBell() {
  const { data } = useNotifications();
  const markRead = useMarkRead();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const unread = data?.unread ?? 0;

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="relative rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
      >
        <Bell className="size-5" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold text-white" data-testid="unread-count">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute top-full left-0 z-30 mt-2 rounded-xl border border-slate-200 bg-white shadow-xl">
          <NotificationList
            items={data?.items ?? []}
            onMarkAll={() => markRead.mutate(undefined)}
            onOpen={(n) => {
              if (!n.readAt) markRead.mutate([n.id]);
              setOpen(false);
              navigate(`/observations/${n.observationId}`);
            }}
          />
        </div>
      )}
    </div>
  );
}
