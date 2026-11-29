const DEV_DEFAULT_CORS_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
] as const;

const DEFAULT_ALLOWED_HEADERS =
  "Content-Type, Authorization, X-Requested-With";
const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const EXPOSED_HEADERS =
  "Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset";

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "").toLowerCase();
}

/**
 * Returns the set of allowed CORS origins from `CORS_ALLOWED_ORIGINS`
 * (comma-separated), plus local Vite defaults (`http://localhost:5173`,
 * `http://127.0.0.1:5173`) outside production.
 */
export function getAllowedCorsOrigins(): Set<string> {
  const allowed = new Set<string>();

  if (process.env.NODE_ENV !== "production") {
    for (const origin of DEV_DEFAULT_CORS_ORIGINS) {
      allowed.add(origin);
    }
  }

  const raw = process.env.CORS_ALLOWED_ORIGINS?.trim();
  if (raw) {
    for (const entry of raw.split(",")) {
      const normalized = normalizeOrigin(entry);
      if (normalized) allowed.add(normalized);
    }
  }

  return allowed;
}

/**
 * Validates the incoming `Origin` header against the allow-list and returns
 * the trimmed origin string when allowed, or `null` when disallowed/missing.
 */
export function resolveCorsOrigin(originHeader: string | null): string | null {
  if (!originHeader) return null;
  const trimmed = originHeader.trim();
  if (!trimmed) return null;

  const allowed = getAllowedCorsOrigins();
  return allowed.has(normalizeOrigin(trimmed)) ? trimmed : null;
}

/**
 * Attaches CORS response headers for an already-validated origin.
 * No-ops when `origin` is `null`.
 */
export function applyCorsHeaders<T extends Response>(
  response: T,
  origin: string | null,
  requestedHeaders?: string | null,
): T {
  if (!origin) return response;

  response.headers.set("Access-Control-Allow-Origin", origin);
  response.headers.set("Access-Control-Allow-Credentials", "true");
  response.headers.set("Access-Control-Allow-Methods", ALLOWED_METHODS);
  response.headers.set(
    "Access-Control-Allow-Headers",
    requestedHeaders?.trim() || DEFAULT_ALLOWED_HEADERS,
  );
  response.headers.set("Access-Control-Expose-Headers", EXPOSED_HEADERS);
  response.headers.set("Access-Control-Max-Age", "86400");

  const existingVary = response.headers.get("Vary");
  if (!existingVary) {
    response.headers.set("Vary", "Origin");
  } else if (
    !existingVary
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .includes("origin")
  ) {
    response.headers.set("Vary", `${existingVary}, Origin`);
  }

  return response;
}
