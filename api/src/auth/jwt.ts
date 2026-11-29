import { createHmac, timingSafeEqual } from "node:crypto";

export interface AuthTokenPayload {
  sub: string;
  sid: string;
  email: string;
  iat: number;
  exp: number;
}

const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

function getAuthSecret(): string {
  const secret =
    process.env.AUTH_SECRET?.trim() ||
    process.env.ENCRYPTION_KEY?.trim() ||
    "wacrm-dev-fallback-secret-change-in-prod";
  return secret;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(input: string): string {
  const padLen = (4 - (input.length % 4)) % 4;
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  return Buffer.from(padded, "base64").toString("utf8");
}

export function signAuthToken(args: {
  userId: string;
  sessionId: string;
  email: string;
  ttlSeconds?: number;
}): { token: string; expiresAt: Date } {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + (args.ttlSeconds ?? TOKEN_TTL_SECONDS);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: args.userId,
      sid: args.sessionId,
      email: args.email,
      iat: now,
      exp,
    } satisfies AuthTokenPayload)
  );
  const signingInput = `${header}.${payload}`;
  const sig = base64UrlEncode(
    createHmac("sha256", getAuthSecret()).update(signingInput).digest()
  );
  return {
    token: `${signingInput}.${sig}`,
    expiresAt: new Date(exp * 1000),
  };
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, payload, sig] = parts;
    const signingInput = `${header}.${payload}`;
    const expectedSig = base64UrlEncode(
      createHmac("sha256", getAuthSecret()).update(signingInput).digest()
    );
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

    const decoded = JSON.parse(base64UrlDecode(payload)) as AuthTokenPayload;
    if (!decoded.sub || !decoded.sid || typeof decoded.exp !== "number") {
      return null;
    }
    if (decoded.exp <= Math.floor(Date.now() / 1000)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export const AUTH_COOKIE_NAME = "wacrm_token";
