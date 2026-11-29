import { createHash, randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { getPool } from "@/db/pool";
import { hashPassword, verifyPassword } from "@/auth/password";
import { AUTH_COOKIE_NAME, signAuthToken } from "@/auth/jwt";
import { authenticateToken, extractRequestToken } from "@/auth/request-auth";

function parseJsonBody(req: Request): Record<string, unknown> {
  if (Buffer.isBuffer(req.body)) {
    const raw = req.body.toString("utf8").trim();
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, unknown>;
  }
  if (req.body && typeof req.body === "object") {
    return req.body as Record<string, unknown>;
  }
  return {};
}

function setAuthCookie(res: Response, token: string, expiresAt: Date): void {
  const isProd = process.env.NODE_ENV === "production";
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    expires: expiresAt,
    path: "/",
  });
}

function clearAuthCookie(res: Response): void {
  res.clearCookie(AUTH_COOKIE_NAME, { path: "/" });
}

async function createSessionForUser(
  req: Request,
  user: { id: string; email: string }
): Promise<{ token: string; expiresAt: Date; sessionId: string }> {
  const ttlSeconds = 60 * 60 * 24 * 7;
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const userAgent =
    typeof req.headers["user-agent"] === "string"
      ? req.headers["user-agent"].slice(0, 500)
      : null;
  const ip = req.ip ?? null;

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

export function createAuthRouter(): Router {
  const router = Router();

  router.post("/signup", async (req: Request, res: Response) => {
    try {
      const body = parseJsonBody(req);
      const email =
        typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const fullName =
        typeof body.full_name === "string" ? body.full_name.trim() : "";

      if (!email || !email.includes("@")) {
        res.status(400).json({ error: "Valid email is required" });
        return;
      }
      if (password.length < 6) {
        res
          .status(400)
          .json({ error: "Password must be at least 6 characters" });
        return;
      }

      const pool = getPool();
      const existing = await pool.query<{ id: string }>(
        `SELECT id FROM auth.users WHERE lower(email) = $1 LIMIT 1`,
        [email]
      );
      if (existing.rows.length > 0) {
        res.status(409).json({ error: "User already registered" });
        return;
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
      const session = await createSessionForUser(req, userRow);
      setAuthCookie(res, session.token, session.expiresAt);

      res.status(201).json({
        user: {
          id: userRow.id,
          email: userRow.email,
          user_metadata: userRow.raw_user_meta_data,
        },
        access_token: session.token,
        expires_at: session.expiresAt.toISOString(),
      });
    } catch (err) {
      console.error("[auth/signup] error:", err);
      res.status(500).json({ error: "Signup failed" });
    }
  });

  router.post("/login", async (req: Request, res: Response) => {
    try {
      const body = parseJsonBody(req);
      const email =
        typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";

      if (!email || !password) {
        res.status(400).json({ error: "Email and password are required" });
        return;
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
        res.status(401).json({ error: "Invalid login credentials" });
        return;
      }

      const session = await createSessionForUser(req, userRow);
      setAuthCookie(res, session.token, session.expiresAt);

      res.json({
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
      res.status(500).json({ error: "Login failed" });
    }
  });

  router.post("/logout", async (req: Request, res: Response) => {
    try {
      let scope = "local";
      try {
        const body = parseJsonBody(req);
        if (typeof body.scope === "string") scope = body.scope;
      } catch {
        // empty body is valid
      }

      const token = extractRequestToken(
        req.headers.authorization,
        req.headers.cookie
      );
      const auth = await authenticateToken(token);

      if (auth) {
        const pool = getPool();
        if (scope === "global") {
          await pool.query(
            `UPDATE auth.sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
            [auth.user.id]
          );
          clearAuthCookie(res);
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
          clearAuthCookie(res);
        }
      } else {
        clearAuthCookie(res);
      }

      res.json({ ok: true });
    } catch (err) {
      console.error("[auth/logout] error:", err);
      res.status(500).json({ error: "Logout failed" });
    }
  });

  router.get("/me", async (req: Request, res: Response) => {
    try {
      const token = extractRequestToken(
        req.headers.authorization,
        req.headers.cookie
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        res.status(401).json({ error: "Unauthorized" });
        return;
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

      res.json({
        user: auth.user,
        profile,
        account,
      });
    } catch (err) {
      console.error("[auth/me] error:", err);
      res.status(500).json({ error: "Failed to load session" });
    }
  });

  router.patch("/password", async (req: Request, res: Response) => {
    try {
      const token = extractRequestToken(
        req.headers.authorization,
        req.headers.cookie
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const body = parseJsonBody(req);
      const password = typeof body.password === "string" ? body.password : "";
      if (password.length < 6) {
        res
          .status(400)
          .json({ error: "Password must be at least 6 characters" });
        return;
      }

      const nextHash = hashPassword(password);
      await getPool().query(
        `UPDATE auth.users SET encrypted_password = $1, updated_at = NOW() WHERE id = $2`,
        [nextHash, auth.user.id]
      );

      res.json({ ok: true });
    } catch (err) {
      console.error("[auth/password] error:", err);
      res.status(500).json({ error: "Failed to update password" });
    }
  });

  router.patch("/email", async (req: Request, res: Response) => {
    try {
      const token = extractRequestToken(
        req.headers.authorization,
        req.headers.cookie
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const body = parseJsonBody(req);
      const email =
        typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!email || !email.includes("@")) {
        res.status(400).json({ error: "Valid email is required" });
        return;
      }

      const pool = getPool();
      const conflict = await pool.query<{ id: string }>(
        `SELECT id FROM auth.users WHERE lower(email) = $1 AND id <> $2 LIMIT 1`,
        [email, auth.user.id]
      );
      if (conflict.rows.length > 0) {
        res.status(409).json({ error: "Email is already in use" });
        return;
      }

      await pool.query(
        `UPDATE auth.users SET email = $1, updated_at = NOW() WHERE id = $2`,
        [email, auth.user.id]
      );
      await pool.query(
        `UPDATE public.profiles SET email = $1 WHERE user_id = $2`,
        [email, auth.user.id]
      );

      res.json({ ok: true, email });
    } catch (err) {
      console.error("[auth/email] error:", err);
      res.status(500).json({ error: "Failed to update email" });
    }
  });

  router.post("/forgot-password", async (req: Request, res: Response) => {
    try {
      const body = parseJsonBody(req);
      const email =
        typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!email) {
        res.status(400).json({ error: "Email is required" });
        return;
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

      res.json({ ok: true });
    } catch (err) {
      console.error("[auth/forgot-password] error:", err);
      res.status(500).json({ error: "Failed to process password reset" });
    }
  });

  router.post("/reset-password", async (req: Request, res: Response) => {
    try {
      const body = parseJsonBody(req);
      const rawToken = typeof body.token === "string" ? body.token.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";

      if (!rawToken || password.length < 6) {
        res.status(400).json({ error: "Valid reset token and password are required" });
        return;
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
        res.status(400).json({ error: "Invalid or expired reset token" });
        return;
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

      const session = await createSessionForUser(req, {
        id: row.user_id,
        email: row.email,
      });
      setAuthCookie(res, session.token, session.expiresAt);

      res.json({ ok: true, access_token: session.token });
    } catch (err) {
      console.error("[auth/reset-password] error:", err);
      res.status(500).json({ error: "Failed to reset password" });
    }
  });

  router.get("/sessions", async (req: Request, res: Response) => {
    try {
      const token = extractRequestToken(
        req.headers.authorization,
        req.headers.cookie
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const { rows } = await getPool().query(
        `SELECT id, user_agent, ip_address, expires_at, created_at
         FROM auth.sessions
         WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
         ORDER BY created_at DESC`,
        [auth.user.id]
      );

      res.json({
        currentSessionId: auth.payload.sid,
        sessions: rows,
      });
    } catch (err) {
      console.error("[auth/sessions] error:", err);
      res.status(500).json({ error: "Failed to fetch sessions" });
    }
  });

  return router;
}
