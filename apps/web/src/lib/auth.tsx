import { can, type Permission, type Session } from '@fieldwatch/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { authApi, onSessionChange, refreshSession, setSession } from './api';

interface AuthState {
  session: Session | null;
  loading: boolean;
  signIn: (s: Session) => void;
  signOut: () => Promise<void>;
  switchOrg: (orgId: string) => Promise<void>;
  can: (p: Permission) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setState] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();

  useEffect(() => onSessionChange(setState), []);

  // On load, the httpOnly refresh cookie (if any) restores the session.
  useEffect(() => {
    refreshSession()
      .catch(() => null)
      .finally(() => setLoading(false));
  }, []);

  const signIn = useCallback((s: Session) => setSession(s), []);

  const signOut = useCallback(async () => {
    await authApi.logout().catch(() => undefined);
    setSession(null);
    qc.clear();
  }, [qc]);

  const switchOrg = useCallback(
    async (orgId: string) => {
      await refreshSession(orgId);
      // Everything cached belongs to the previous tenant.
      qc.clear();
    },
    [qc],
  );

  const value = useMemo<AuthState>(
    () => ({ session, loading, signIn, signOut, switchOrg, can: (p) => can(session?.org.role, p) }),
    [session, loading, signIn, signOut, switchOrg],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}

/** The signed-in session. Only use under a route that requires auth. */
export function useSession(): Session {
  const { session } = useAuth();
  if (!session) throw new Error('useSession without a session');
  return session;
}

/** Render children only if the current role holds the permission. Cosmetic: the API enforces it. */
export function Can({ permission, children }: { permission: Permission; children: ReactNode }) {
  return useAuth().can(permission) ? <>{children}</> : null;
}
