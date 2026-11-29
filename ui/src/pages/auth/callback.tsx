import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { createClient } from "@/lib/api-client";
import { safeNextPath } from "@/lib/auth/callback";

export default function AuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    const next = safeNextPath(searchParams.get("next"));
    createClient()
      .auth.getUser()
      .then(({ data }) => {
        if (cancelled) return;
        navigate(data.user ? next : "/login", { replace: true });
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
