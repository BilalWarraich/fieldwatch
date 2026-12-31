import { REALTIME_CHANNEL, type Observation, type PersonRef, type RealtimeEvent } from '@fieldwatch/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { io } from 'socket.io-client';
import { getAccessToken, refreshSession } from './api';
import { useSession } from './auth';
import { keys } from './queries';
import { useToast } from './toast';

interface Live {
  connected: boolean;
  online: PersonRef[];
}

const LiveContext = createContext<Live>({ connected: false, online: [] });

/**
 * One socket per signed-in tab, joined to the organisation's room by the server.
 * Events patch the React Query cache directly where they carry the full record, and
 * invalidate aggregate views (dashboard counts) so they refetch.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [live, setLive] = useState<Live>({ connected: false, online: [] });

  useEffect(() => {
    const socket = io({
      // A function, so reconnects pick up the latest (refreshed) access token.
      auth: (cb) => cb({ token: getAccessToken() }),
      transports: ['websocket'],
    });

    const upsert = (o: Observation) => {
      qc.setQueryData<Observation>(keys.observation(o.id), o);
      qc.setQueriesData<{ items: Observation[] }>({ queryKey: keys.observations() }, (page) =>
        page?.items ? { ...page, items: page.items.map((x) => (x.id === o.id ? o : x)) } : page,
      );
    };

    socket.on('connect', () => setLive((l) => ({ ...l, connected: true })));
    socket.on('disconnect', (reason) => {
      setLive((l) => ({ ...l, connected: false }));
      // The server closes the socket when its access token expires (or the member was
      // removed). Refresh the session, then reconnect with the new token; if the refresh
      // or the membership check fails, we simply stay disconnected.
      if (reason === 'io server disconnect') {
        void refreshSession()
          .then((s) => {
            if (s) socket.connect();
          })
          .catch(() => undefined);
      }
    });
    socket.on(REALTIME_CHANNEL, (e: RealtimeEvent) => {
      const mine = 'actor' in e && e.actor.id === session.user.id;
      switch (e.type) {
        case 'session.expired':
          return;
        case 'presence':
          setLive((l) => ({ ...l, online: e.online }));
          return;
        case 'observation.created':
          void qc.invalidateQueries({ queryKey: keys.observations() });
          if (!mine) toast({ title: `${e.actor.name} reported ${e.observation.ref}`, body: e.observation.title });
          break;
        case 'observation.updated':
          upsert(e.observation);
          void qc.invalidateQueries({ queryKey: keys.comments(e.observation.id) });
          if (!mine) toast({ title: `${e.actor.name} ${e.change}`, body: `${e.observation.ref} · ${e.observation.title}` });
          break;
        case 'comment.created':
          void qc.invalidateQueries({ queryKey: keys.comments(e.observationId) });
          void qc.invalidateQueries({ queryKey: keys.observation(e.observationId) });
          if (!mine) toast({ title: `${e.actor.name} commented on ${e.ref}`, body: e.comment.body });
          break;
        case 'notification.created':
          // Only the recipient gets this event; the bell's count updates from the refetch.
          void qc.invalidateQueries({ queryKey: keys.notifications() });
          return;
      }
      void qc.invalidateQueries({ queryKey: keys.dashboard() });
      void qc.invalidateQueries({ queryKey: keys.sites() });
    });

    return () => {
      socket.disconnect();
    };
    // Reconnect when the organisation changes: the server puts the socket in that org's room.
  }, [session.org.id, session.user.id, qc, toast]);

  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}

export const useLive = () => useContext(LiveContext);
