import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { fetchAuthSnapshot } from "@/lib/api-client";
import { safeNextPath } from "@/lib/auth/callback";

/**
 * /auth/callback landing page.
 *
 * In the Express-JWT architecture there is no OAuth code exchange — the
 * backend issues an HttpOnly JWT cookie directly on sign-in and email
 * confirmation links simply redirect here with an optional `?next=` path.
 *
 * We only need to verify the cookie is present (the user is signed in)
 * and redirect accordingly. The heavy Supabase `code`/`token_hash`
 * exchange that used to live here is gone with Supabase.
 */
export default function AuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    const next = safeNextPath(searchParams.get("next"));

    // Check for an error forwarded by the backend (e.g. expired reset link)
    const error = searchParams.get("error");
    if (error) {
      navigate(`/login?error=${encodeURIComponent(error)}`, { replace: true });
      return;
    }

    fetchAuthSnapshot().then(({ user }) => {
      if (cancelled) return;
      navigate(user ? next : "/login", { replace: true });
    });

    return () => {
      cancelled = true;
    };
  }, [navigate, searchParams]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
    </div>
  );
}
