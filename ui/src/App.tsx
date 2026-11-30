import { Suspense, lazy, useEffect, useState, type ReactNode } from "react";
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useSearchParams,
} from "react-router-dom";
import { fetchAuthSnapshot } from "@/lib/api-client";
import { DashboardShell } from "@/pages/dashboard/dashboard-shell";
import { IosSpinner } from "./components/ui/ios-spinner";

const LoginPage = lazy(() => import("@/pages/auth/login"));
const SignupPage = lazy(() => import("@/pages/auth/signup"));
const ForgotPasswordPage = lazy(() => import("@/pages/auth/forgot-password"));
const ResetPasswordPage = lazy(() => import("@/pages/auth/reset-password"));
const AuthCallbackPage = lazy(() => import("@/pages/auth/callback"));
const JoinPage = lazy(() => import("@/pages/join"));

const DashboardPage = lazy(() => import("@/pages/dashboard/dashboard"));
const InboxPage = lazy(() => import("@/pages/dashboard/inbox"));
const ContactsPage = lazy(() => import("@/pages/dashboard/contacts"));
const PipelinesPage = lazy(() => import("@/pages/dashboard/pipelines"));
const BroadcastsPage = lazy(() => import("@/pages/dashboard/broadcasts/index"));
const NewBroadcastPage = lazy(() => import("@/pages/dashboard/broadcasts/new"));
const BroadcastDetailPage = lazy(() => import("@/pages/dashboard/broadcasts/detail"));
const AutomationsPage = lazy(() => import("@/pages/dashboard/automations/index"));
const NewAutomationPage = lazy(() => import("@/pages/dashboard/automations/new"));
const EditAutomationPage = lazy(() => import("@/pages/dashboard/automations/edit"));
const AutomationLogsPage = lazy(() => import("@/pages/dashboard/automations/logs"));
const FlowsPage = lazy(() => import("@/pages/dashboard/flows/index"));
const FlowEditorPage = lazy(() => import("@/pages/dashboard/flows/edit"));
const FlowRunsPage = lazy(() => import("@/pages/dashboard/flows/runs"));
const AgentsPage = lazy(() => import("@/pages/dashboard/agents"));
const NotificationsPage = lazy(() => import("@/pages/dashboard/notifications"));
const SettingsPage = lazy(() => import("@/pages/dashboard/settings"));

/** Full-screen centered spinner — used while auth state is being resolved. */
function AuthLoader() {
  return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <IosSpinner size="lg" className="text-primary" />
        </div>
      </div>
  );
}

function PageLoader() {
  return (
    <div className="flex h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <IosSpinner size="lg" className="text-primary" />
        </div>
      </div>
  );
}

/**
 * Mirrors guest-only redirects for /login, /signup, and /forgot-password:
 * signed-in users are forwarded to /join/:token when `?invite=` is present,
 * or /dashboard otherwise.
 */
function GuestOnlyRoute({
  children,
  forwardInvite = false,
}: {
  children: ReactNode;
  forwardInvite?: boolean;
}) {
  const [searchParams] = useSearchParams();
  const [checked, setChecked] = useState(false);
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let active = true;
    fetchAuthSnapshot().then(({ user }) => {
      if (!active) return;
      setSignedIn(Boolean(user));
      setChecked(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Show a full-screen spinner instead of blank white during the auth check
  if (!checked) return <AuthLoader />;

  if (signedIn) {
    const inviteToken = forwardInvite ? searchParams.get("invite") : null;
    if (inviteToken) {
      return <Navigate to={`/join/${encodeURIComponent(inviteToken)}`} replace />;
    }
    return <Navigate to="/dashboard" replace />;
  }

  return <>{children}</>;
}

function JoinLayout() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Suspense fallback={<PageLoader />}>
        <Outlet />
      </Suspense>
    </div>
  );
}

/**
 * Auth-gated layout for all dashboard routes.
 * Checks the JWT cookie via fetchAuthSnapshot before rendering — shows a
 * spinner while checking and redirects to /login if not authenticated.
 */
function DashboardLayout() {
  const [checked, setChecked] = useState(false);
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let active = true;
    fetchAuthSnapshot().then(({ user }) => {
      if (!active) return;
      setSignedIn(Boolean(user));
      setChecked(true);
    });
    return () => {
      active = false;
    };
  }, []);

  if (!checked) return <AuthLoader />;
  if (!signedIn) return <Navigate to="/login" replace />;

  return (
    <DashboardShell>
      <Suspense fallback={<PageLoader />}>
        <Outlet />
      </Suspense>
    </DashboardShell>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/auth/callback" element={<AuthCallbackPage />} />

          {/* Auth routes */}
          <Route
            path="/login"
            element={
              <GuestOnlyRoute forwardInvite>
                <LoginPage />
              </GuestOnlyRoute>
            }
          />
          <Route
            path="/signup"
            element={
              <GuestOnlyRoute forwardInvite>
                <SignupPage />
              </GuestOnlyRoute>
            }
          />
          <Route
            path="/forgot-password"
            element={
              <GuestOnlyRoute>
                <ForgotPasswordPage />
              </GuestOnlyRoute>
            }
          />
          <Route path="/reset-password" element={<ResetPasswordPage />} />

          {/* Hybrid invitation landing page */}
          <Route element={<JoinLayout />}>
            <Route path="/join/:token" element={<JoinPage />} />
          </Route>

          {/* Auth-gated dashboard routes */}
          <Route element={<DashboardLayout />}>
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/inbox" element={<InboxPage />} />
            <Route path="/contacts" element={<ContactsPage />} />
            <Route path="/pipelines" element={<PipelinesPage />} />

            <Route path="/broadcasts" element={<BroadcastsPage />} />
            <Route path="/broadcasts/new" element={<NewBroadcastPage />} />
            <Route path="/broadcasts/:id" element={<BroadcastDetailPage />} />

            <Route path="/automations" element={<AutomationsPage />} />
            <Route path="/automations/new" element={<NewAutomationPage />} />
            <Route path="/automations/:id/edit" element={<EditAutomationPage />} />
            <Route path="/automations/:id/logs" element={<AutomationLogsPage />} />

            <Route path="/flows" element={<FlowsPage />} />
            <Route path="/flows/:id" element={<FlowEditorPage />} />
            <Route path="/flows/:id/runs" element={<FlowRunsPage />} />

            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/notifications" element={<NotificationsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>

          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
