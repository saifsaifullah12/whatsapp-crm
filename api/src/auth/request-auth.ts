import { requestContextStorage } from "@/lib/request-context";
import { AUTH_COOKIE_NAME, verifyAuthToken, type AuthTokenPayload } from "@/auth/jwt";
import { getPool } from "@/db/pool";

function parseCookieValue(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const k = part.slice(0, eqIdx).trim();
    if (k !== name) continue;
    const raw = part.slice(eqIdx + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export function extractRequestToken(
  authorization: string | null | undefined,
  cookieHeader: string | null | undefined
): string | null {
  if (authorization && /^Bearer\s+.+/i.test(authorization)) {
    return authorization.replace(/^Bearer\s+/i, "").trim();
  }
  return parseCookieValue(cookieHeader, AUTH_COOKIE_NAME);
}

export async function authenticateToken(
  token: string | null
): Promise<{ payload: AuthTokenPayload; user: { id: string; email: string; created_at?: string; user_metadata?: Record<string, unknown> } } | null> {
  if (!token) return null;
  const payload = verifyAuthToken(token);
  if (!payload) return null;

  const { rows } = await getPool().query<{
    id: string;
    email: string;
    created_at: Date;
    raw_user_meta_data: Record<string, unknown>;
    revoked_at: Date | null;
    expires_at: Date;
  }>(
    `SELECT u.id, u.email, u.created_at, u.raw_user_meta_data, s.revoked_at, s.expires_at
     FROM auth.sessions s
     JOIN auth.users u ON u.id = s.user_id
     WHERE s.id = $1 AND s.user_id = $2
     LIMIT 1`,
    [payload.sid, payload.sub]
  );

  const row = rows[0];
  if (!row || row.revoked_at !== null || new Date(row.expires_at) <= new Date()) {
    return null;
  }

  return {
    payload,
    user: {
      id: row.id,
      email: row.email,
      created_at: row.created_at?.toISOString?.() ?? String(row.created_at),
      user_metadata: row.raw_user_meta_data ?? {},
    },
  };
}

export async function getAuthenticatedContext() {
  const store = requestContextStorage.getStore();
  const token = extractRequestToken(store?.authorization, store?.cookieHeader);
  return authenticateToken(token);
}
