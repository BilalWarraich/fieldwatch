import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';
import { useAuth } from './lib/auth';
import { RealtimeProvider } from './lib/realtime';
import { AuditPage, SitesPage, TeamPage } from './pages/AdminPages';
import { ForgotPasswordPage, InvitePage, LoginPage, ResetPasswordPage, SignupPage } from './pages/AuthPages';
import { BoardPage } from './pages/BoardPage';
import { DashboardPage } from './pages/DashboardPage';
import { ObservationDetailPage, ObservationsListPage } from './pages/ObservationPages';

function RequireAuth({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Spinner label="Restoring your session" />;
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  // Keyed by org so switching organisation remounts everything with fresh state.
  return (
    <RealtimeProvider key={session.org.id}>
      {children}
    </RealtimeProvider>
  );
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth();
  if (loading) return <Spinner />;
  return session ? <Navigate to="/" replace /> : <>{children}</>;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<PublicOnly><LoginPage /></PublicOnly>} />
      <Route path="/signup" element={<PublicOnly><SignupPage /></PublicOnly>} />
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/forgot-password" element={<PublicOnly><ForgotPasswordPage /></PublicOnly>} />
      <Route path="/reset-password/:token" element={<ResetPasswordPage />} />
      <Route element={<RequireAuth><Layout /></RequireAuth>}>
        <Route index element={<DashboardPage />} />
        <Route path="board" element={<BoardPage />} />
        <Route path="observations" element={<ObservationsListPage />} />
        <Route path="observations/:id" element={<ObservationDetailPage />} />
        <Route path="sites" element={<SitesPage />} />
        <Route path="team" element={<TeamPage />} />
        <Route path="audit" element={<AuditPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
