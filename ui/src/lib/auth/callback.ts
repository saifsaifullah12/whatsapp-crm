// ============================================================
// Helpers for /auth/callback — the landing route for email
// confirmation and password-reset links in the Express-JWT flow.
//
// Pure functions, kept out of the route file so they can be
// unit-tested without React plumbing.
// ============================================================

/** Where a callback with no usable `next` param lands. */
export const DEFAULT_NEXT_PATH = '/dashboard';

/** Where an unauthenticated callback redirect lands. */
export const LOGIN_PATH = '/login';

const MAX_NEXT_LENGTH = 2048;

/**
 * Coerce the `next` query parameter into a safe same-origin path.
 *
 * Rules:
 *  - Must start with a single `/`
 *  - Second character must not be `/` or `\` (open-redirect guard)
 *  - No control characters (would split an HTTP Location header)
 *  - Longer than MAX_NEXT_LENGTH falls back to default
 */
export function safeNextPath(
  raw: string | null | undefined,
  fallback: string = DEFAULT_NEXT_PATH,
): string {
  if (typeof raw !== 'string') return fallback;
  const value = raw.trim();
  if (value.length === 0 || value.length > MAX_NEXT_LENGTH) return fallback;
  if (!value.startsWith('/')) return fallback;
  if (value.length > 1 && (value[1] === '/' || value[1] === '\\')) {
    return fallback;
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return fallback;
  }
  return value;
}

/**
 * Error codes the backend forwards as `?error=` query params.
 * LoginPage knows how to explain these.
 */
export type CallbackFailure = 'link_expired' | 'link_invalid';

export function loginFailurePath(reason: CallbackFailure): string {
  return `${LOGIN_PATH}?error=${reason}`;
}
