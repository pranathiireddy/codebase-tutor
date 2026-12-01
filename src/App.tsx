import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { AppProvider } from './context/AppContext';
import { useApp } from './context/AppContext';
import { LandingPage } from './pages/LandingPage';
import { LoginPage, SignupPage } from './pages/AuthPages';
import { setUnauthorizedHandler } from './utils/api';

const WorkspacePage = lazy(() => import('./pages/WorkspacePage').then((m) => ({ default: m.WorkspacePage })));
const DocsPage = lazy(() => import('./pages/DocsPage').then((m) => ({ default: m.DocsPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

const FEATURED_DEMO_ID = 'dietrichgebert__ponytail';

function AuthLoading() {
  return <div className="min-h-screen bg-[#0B0D10]" aria-label="Checking sign-in status" />;
}

function ProtectedRoute({ children, allowGuest = false }: { children: ReactNode; allowGuest?: boolean }) {
  const { user, authLoading } = useApp();
  const location = useLocation();
  if (authLoading) return <AuthLoading />;
  if (!user && !allowGuest) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return children;
}

function AuthRedirectHandler() {
  const { setSession } = useApp();
  const navigate = useNavigate();

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setSession(null);
      navigate('/login', { replace: true });
    });
    const preventPageZoom = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
      }
    };
    window.addEventListener('wheel', preventPageZoom, { passive: false });
    return () => {
      setUnauthorizedHandler(undefined);
      window.removeEventListener('wheel', preventPageZoom);
    };
  }, [navigate, setSession]);

  return null;
}

function WorkspaceRoute() {
  const { user, authLoading } = useApp();
  const { repositoryId } = useParams<{ repositoryId?: string }>();
  if (authLoading) return <AuthLoading />;
  const isGuestDemo = !user && repositoryId === FEATURED_DEMO_ID;
  return (
    <ProtectedRoute allowGuest={isGuestDemo}>
      <WorkspacePage readOnly={!user} />
    </ProtectedRoute>
  );
}

export default function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <AuthRedirectHandler />
        <Suspense fallback={<AuthLoading />}>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/signup" element={<SignupPage />} />
            <Route path="/workspace" element={<WorkspaceRoute />} />
            <Route path="/workspace/:repositoryId" element={<WorkspaceRoute />} />
            <Route path="/settings" element={<ProtectedRoute><SettingsPage /></ProtectedRoute>} />
            <Route path="/docs" element={<DocsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </AppProvider>
  );
}
