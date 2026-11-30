import { createHash, randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { getPool } from "@/db/pool";
import { hashPassword, verifyPassword } from "@/auth/password";
import { AUTH_COOKIE_NAME, signAuthToken } from "@/auth/jwt";
import { authenticateToken, extractRequestToken } from "@/auth/request-auth";

async function parseJsonBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const raw = await c.req.text();
    if (!raw.trim()) return {};
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function setAuthCookie(c: Context, token: string, expiresAt: Date): void {
  const isProd = process.env.NODE_ENV === "production";
  setCookie(c, AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isProd,
    expires: expiresAt,
    path: "/",
  });
}

function clearAuthCookie(c: Context): void {
  deleteCookie(c, AUTH_COOKIE_NAME, { path: "/" });
}

async function createSessionForUser(
  c: Context,
  user: { id: string; email: string }
): Promise<{ token: string; expiresAt: Date; sessionId: string }> {
  const ttlSeconds = 60 * 60 * 24 * 7;
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const ua = c.req.header("user-agent");
  const userAgent = ua ? ua.slice(0, 500) : null;
  const ip =
    c.req.header("cf-connecting-ip") ||
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    null;

  const { rows } = await getPool().query<{ id: string }>(
    `INSERT INTO auth.sessions (user_id, user_agent, ip_address, expires_at)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [user.id, userAgent, ip, expiresAt]
  );

  const sessionId = rows[0].id;
  const { token } = signAuthToken({
    userId: user.id,
    sessionId,
    email: user.email,
    ttlSeconds,
  });
  return { token, expiresAt, sessionId };
}

export function createAuthRouter(): Hono {
  const router = new Hono();

  router.post("/signup", async (c) => {
    try {
      const body = await parseJsonBody(c);
      const email =
        typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const fullName =
        typeof body.full_name === "string" ? body.full_name.trim() : "";

      if (!email || !email.includes("@")) {
        return c.json({ error: "Valid email is required" }, 400);
      }
      if (password.length < 6) {
        return c.json({ error: "Password must be at least 6 characters" }, 400);
      }

      const pool = getPool();
      const existing = await pool.query<{ id: string }>(
        `SELECT id FROM auth.users WHERE lower(email) = $1 LIMIT 1`,
        [email]
      );
      if (existing.rows.length > 0) {
        return c.json({ error: "User already registered" }, 409);
      }

      const passwordHash = hashPassword(password);
      const metadata = JSON.stringify({ full_name: fullName });

      const inserted = await pool.query<{
        id: string;
        email: string;
        raw_user_meta_data: Record<string, unknown>;
      }>(
        `INSERT INTO auth.users (email, encrypted_password, raw_user_meta_data)
         VALUES ($1, $2, $3::jsonb)
         RETURNING id, email, raw_user_meta_data`,
        [email, passwordHash, metadata]
      );

      const userRow = inserted.rows[0];
      const session = await createSessionForUser(c, userRow);
      setAuthCookie(c, session.token, session.expiresAt);

      return c.json(
        {
          user: {
            id: userRow.id,
            email: userRow.email,
            user_metadata: userRow.raw_user_meta_data,
          },
          access_token: session.token,
          expires_at: session.expiresAt.toISOString(),
        },
        201
      );
    } catch (err) {
      console.error("[auth/signup] error:", err);
      return c.json({ error: "Signup failed" }, 500);
    }
  });

  router.post("/login", async (c) => {
    try {
      const body = await parseJsonBody(c);
      const email =
        typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";

      if (!email || !password) {
        return c.json({ error: "Email and password are required" }, 400);
      }

      const { rows } = await getPool().query<{
        id: string;
        email: string;
        encrypted_password: string;
        raw_user_meta_data: Record<string, unknown>;
      }>(
        `SELECT id, email, encrypted_password, raw_user_meta_data
         FROM auth.users
         WHERE lower(email) = $1
         LIMIT 1`,
        [email]
      );

      const userRow = rows[0];
      if (!userRow || !verifyPassword(password, userRow.encrypted_password)) {
        return c.json({ error: "Invalid login credentials" }, 401);
      }

      const session = await createSessionForUser(c, userRow);
      setAuthCookie(c, session.token, session.expiresAt);

      return c.json({
        user: {
          id: userRow.id,
          email: userRow.email,
          user_metadata: userRow.raw_user_meta_data ?? {},
        },
        access_token: session.token,
        expires_at: session.expiresAt.toISOString(),
      });
    } catch (err) {
      console.error("[auth/login] error:", err);
      return c.json({ error: "Login failed" }, 500);
    }
  });

  router.post("/logout", async (c) => {
    try {
      let scope = "local";
      const body = await parseJsonBody(c);
      if (typeof body.scope === "string") scope = body.scope;

      const token = extractRequestToken(
        c.req.header("authorization"),
        c.req.header("cookie")
      );
      const auth = await authenticateToken(token);

      if (auth) {
        const pool = getPool();
        if (scope === "global") {
          await pool.query(
            `UPDATE auth.sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
            [auth.user.id]
          );
          clearAuthCookie(c);
        } else if (scope === "others") {
          await pool.query(
            `UPDATE auth.sessions SET revoked_at = NOW() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
            [auth.user.id, auth.payload.sid]
          );
        } else {
          await pool.query(
            `UPDATE auth.sessions SET revoked_at = NOW() WHERE id = $1 AND user_id = $2`,
            [auth.payload.sid, auth.user.id]
          );
          clearAuthCookie(c);
        }
      } else {
        clearAuthCookie(c);
      }

      return c.json({ ok: true });
    } catch (err) {
      console.error("[auth/logout] error:", err);
      return c.json({ error: "Logout failed" }, 500);
    }
  });

  router.get("/me", async (c) => {
    try {
      const token = extractRequestToken(
        c.req.header("authorization"),
        c.req.header("cookie")
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        return c.json({ error: "Unauthorized" }, 401);
      }

      const pool = getPool();
      const profRes = await pool.query(
        `SELECT id, user_id, full_name, email, avatar_url, role, beta_features, account_id, account_role
         FROM public.profiles
         WHERE user_id = $1
         LIMIT 1`,
        [auth.user.id]
      );
      const profile = profRes.rows[0] ?? null;

      let account = null;
      if (profile?.account_id) {
        const acctRes = await pool.query(
          `SELECT id, name, default_currency FROM public.accounts WHERE id = $1 LIMIT 1`,
          [profile.account_id]
        );
        account = acctRes.rows[0] ?? null;
      }

      return c.json({
        user: auth.user,
        profile,
        account,
      });
    } catch (err) {
      console.error("[auth/me] error:", err);
      return c.json({ error: "Failed to load session" }, 500);
    }
  });

  router.patch("/password", async (c) => {
    try {
      const token = extractRequestToken(
        c.req.header("authorization"),
        c.req.header("cookie")
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        return c.json({ error: "Unauthorized" }, 401);
      }

      const body = await parseJsonBody(c);
      const password = typeof body.password === "string" ? body.password : "";
      if (password.length < 6) {
        return c.json({ error: "Password must be at least 6 characters" }, 400);
      }

      const nextHash = hashPassword(password);
      await getPool().query(
        `UPDATE auth.users SET encrypted_password = $1, updated_at = NOW() WHERE id = $2`,
        [nextHash, auth.user.id]
      );

      return c.json({ ok: true });
    } catch (err) {
      console.error("[auth/password] error:", err);
      return c.json({ error: "Failed to update password" }, 500);
    }
  });

  router.patch("/email", async (c) => {
    try {
      const token = extractRequestToken(
        c.req.header("authorization"),
        c.req.header("cookie")
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        return c.json({ error: "Unauthorized" }, 401);
      }

      const body = await parseJsonBody(c);
      const email =
        typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!email || !email.includes("@")) {
        return c.json({ error: "Valid email is required" }, 400);
      }

      const pool = getPool();
      const conflict = await pool.query<{ id: string }>(
        `SELECT id FROM auth.users WHERE lower(email) = $1 AND id <> $2 LIMIT 1`,
        [email, auth.user.id]
      );
      if (conflict.rows.length > 0) {
        return c.json({ error: "Email is already in use" }, 409);
      }

      await pool.query(
        `UPDATE auth.users SET email = $1, updated_at = NOW() WHERE id = $2`,
        [email, auth.user.id]
      );
      await pool.query(
        `UPDATE public.profiles SET email = $1 WHERE user_id = $2`,
        [email, auth.user.id]
      );

      return c.json({ ok: true, email });
    } catch (err) {
      console.error("[auth/email] error:", err);
      return c.json({ error: "Failed to update email" }, 500);
    }
  });

  router.post("/forgot-password", async (c) => {
    try {
      const body = await parseJsonBody(c);
      const email =
        typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!email) {
        return c.json({ error: "Email is required" }, 400);
      }

      const pool = getPool();
      const { rows } = await pool.query<{ id: string }>(
        `SELECT id FROM auth.users WHERE lower(email) = $1 LIMIT 1`,
        [email]
      );

      if (rows[0]) {
        const rawToken = randomBytes(32).toString("hex");
        const tokenHash = createHash("sha256").update(rawToken).digest("hex");
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
        await pool.query(
          `INSERT INTO auth.password_reset_tokens (user_id, token_hash, expires_at)
           VALUES ($1, $2, $3)`,
          [rows[0].id, tokenHash, expiresAt]
        );
        const siteUrl = (process.env.SITE_URL || "http://localhost:5173").replace(
          /\/+$/,
          ""
        );
        console.info(
          `[auth/forgot-password] Reset link for ${email}: ${siteUrl}/reset-password?token=${rawToken}`
        );
      }

      return c.json({ ok: true });
    } catch (err) {
      console.error("[auth/forgot-password] error:", err);
      return c.json({ error: "Failed to process password reset" }, 500);
    }
  });

  router.post("/reset-password", async (c) => {
    try {
      const body = await parseJsonBody(c);
      const rawToken = typeof body.token === "string" ? body.token.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";

      if (!rawToken || password.length < 6) {
        return c.json(
          { error: "Valid reset token and password are required" },
          400
        );
      }

      const tokenHash = createHash("sha256").update(rawToken).digest("hex");
      const pool = getPool();
      const { rows } = await pool.query<{
        id: string;
        user_id: string;
        email: string;
      }>(
        `SELECT t.id, t.user_id, u.email
         FROM auth.password_reset_tokens t
         JOIN auth.users u ON u.id = t.user_id
         WHERE t.token_hash = $1
           AND t.used_at IS NULL
           AND t.expires_at > NOW()
         LIMIT 1`,
        [tokenHash]
      );

      const row = rows[0];
      if (!row) {
        return c.json({ error: "Invalid or expired reset token" }, 400);
      }

      const nextHash = hashPassword(password);
      await pool.query(
        `UPDATE auth.users SET encrypted_password = $1, updated_at = NOW() WHERE id = $2`,
        [nextHash, row.user_id]
      );
      await pool.query(
        `UPDATE auth.password_reset_tokens SET used_at = NOW() WHERE id = $1`,
        [row.id]
      );

      const session = await createSessionForUser(c, {
        id: row.user_id,
        email: row.email,
      });
      setAuthCookie(c, session.token, session.expiresAt);

      return c.json({ ok: true, access_token: session.token });
    } catch (err) {
      console.error("[auth/reset-password] error:", err);
      return c.json({ error: "Failed to reset password" }, 500);
    }
  });

  router.get("/sessions", async (c) => {
    try {
      const token = extractRequestToken(
        c.req.header("authorization"),
        c.req.header("cookie")
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        return c.json({ error: "Unauthorized" }, 401);
      }

      const { rows } = await getPool().query(
        `SELECT id, user_agent, ip_address, expires_at, created_at
         FROM auth.sessions
         WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
         ORDER BY created_at DESC`,
        [auth.user.id]
      );

      return c.json({
        currentSessionId: auth.payload.sid,
        sessions: rows,
      });
    } catch (err) {
      console.error("[auth/sessions] error:", err);
      return c.json({ error: "Failed to fetch sessions" }, 500);
    }
  });

  return router;
}
