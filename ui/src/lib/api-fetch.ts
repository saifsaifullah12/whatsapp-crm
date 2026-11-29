const AUTH_TOKEN_KEY = "wacrm.auth.token";

function getApiBaseUrl(): string {
  const raw = import.meta.env.VITE_API_URL?.trim();
  return raw ? raw.replace(/\/+$/, "") : "";
}

export function resolveApiUrl(path: string): string {
  const base = getApiBaseUrl();
  if (!base) return path;
  return path.startsWith("/") ? `${base}${path}` : `${base}/${path}`;
}

export function getStoredAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredAuthToken(token: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
    else localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

let installed = false;
const inFlightGets = new Map<string, Promise<Response>>();

/**
 * Wraps `window.fetch` once at startup so any `/api/...` call automatically:
 * 1. Targets `VITE_API_URL` (Express on port 3000).
 * 2. Attaches `Authorization: Bearer <token>` from local session storage.
 * 3. Sends credentials (`include`) so HTTP-only cookies also work.
 * 4. Coalesces identical concurrent `GET` requests (e.g. StrictMode double-mounts).
 */
export function installApiFetchInterceptor(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  const nativeFetch = window.fetch.bind(window);

  window.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const isRelativeApi = rawUrl.startsWith("/api/") || rawUrl === "/api";
    const apiBase = getApiBaseUrl();
    const isConfiguredApi = Boolean(apiBase && rawUrl.startsWith(`${apiBase}/api`));

    if (!isRelativeApi && !isConfiguredApi) {
      return nativeFetch(input, init);
    }

    const targetUrl = isRelativeApi ? resolveApiUrl(rawUrl) : rawUrl;
    const method = (
      init?.method ??
      (input instanceof Request ? input.method : "GET")
    ).toUpperCase();

    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined)
    );

    if (!headers.has("Authorization")) {
      const token = getStoredAuthToken();
      if (token) {
        headers.set("Authorization", `Bearer ${token}`);
      }
    }

    const nextInit: RequestInit = {
      ...init,
      headers,
      credentials: init?.credentials ?? "include",
    };

    const canDedupeGet = method === "GET" && !init?.signal;
    if (canDedupeGet) {
      const existing = inFlightGets.get(targetUrl);
      if (existing) {
        const res = await existing;
        return res.clone();
      }
      const reqPromise = (
        input instanceof Request
          ? nativeFetch(new Request(targetUrl, input), nextInit)
          : nativeFetch(targetUrl, nextInit)
      ).finally(() => {
        inFlightGets.delete(targetUrl);
      });
      inFlightGets.set(targetUrl, reqPromise);
      const res = await reqPromise;
      return res.clone();
    }

    if (input instanceof Request) {
      return nativeFetch(new Request(targetUrl, input), nextInit);
    }
    return nativeFetch(targetUrl, nextInit);
  };
}
