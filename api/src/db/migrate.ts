import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

for (const envFile of [".env.local", ".env"]) {
  const full = path.resolve(process.cwd(), envFile);
  if (fs.existsSync(full)) {
    dotenv.config({ path: full });
  }
}

import { getPool } from "./pool";

const BOOTSTRAP_SQL = `
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";
CREATE EXTENSION IF NOT EXISTS "vector";

CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE IF NOT EXISTS auth.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  encrypted_password TEXT NOT NULL DEFAULT '',
  raw_user_meta_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  email_confirmed_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auth.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  user_agent TEXT,
  ip_address TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id ON auth.sessions(user_id);

CREATE TABLE IF NOT EXISTS auth.password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS UUID
LANGUAGE SQL
STABLE
AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION auth.role()
RETURNS TEXT
LANGUAGE SQL
STABLE
AS $$
  SELECT COALESCE(NULLIF(current_setting('app.current_role', true), ''), 'authenticated')
$$;

CREATE TABLE IF NOT EXISTS public._neon_migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let i = 0;
  let inSingleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag: string | null = null;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      current += ch;
      if (ch === "\n") inLineComment = false;
      i++;
      continue;
    }

    if (inBlockComment) {
      current += ch;
      if (ch === "*" && next === "/") {
        current += next;
        inBlockComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      current += ch;
      i++;
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i += 2;
        continue;
      }
      if (ch === "'") inSingleQuote = false;
      i++;
      continue;
    }

    if (ch === "-" && next === "-") {
      inLineComment = true;
      current += "--";
      i += 2;
      continue;
    }

    if (ch === "/" && next === "*") {
      inBlockComment = true;
      current += "/*";
      i += 2;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      i++;
      continue;
    }

    if (ch === "$") {
      const m = sql.slice(i).match(/^\$[A-Za-z0-9_]*\$/);
      if (m) {
        dollarTag = m[0];
        current += dollarTag;
        i += dollarTag.length;
        continue;
      }
    }

    if (ch === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
      i++;
      continue;
    }

    current += ch;
    i++;
  }

  if (current.trim()) statements.push(current.trim());
  return statements;
}

/**
 * Strip Supabase-specific Storage/Realtime/Role statements so all 60
 * Postgres tables, constraints, indexes, triggers, and RPCs run cleanly
 * on standard Neon Postgres.
 */
function adaptSqlForNeon(sql: string): string {
  const stmts = splitSqlStatements(sql);
  const kept: string[] = [];

  for (let stmt of stmts) {
    // Strip leading comments to inspect the actual SQL verb
    const withoutLeadingComments = stmt
      .replace(/^(?:\s*--[^\r\n]*\r?\n|\s*\/\*[\s\S]*?\*\/\s*)*/g, "")
      .trim();
    if (!withoutLeadingComments) continue;

    if (/^DO\s+\$\$[\s\S]*?supabase_realtime/i.test(withoutLeadingComments)) {
      continue;
    }
    if (/^ALTER\s+PUBLICATION\s+supabase_realtime/i.test(withoutLeadingComments)) {
      continue;
    }
    if (/^INSERT\s+INTO\s+storage\.buckets/i.test(withoutLeadingComments)) {
      continue;
    }
    if (/^(?:DROP|CREATE)\s+POLICY\b[\s\S]*?\bON\s+storage\.objects\b/i.test(withoutLeadingComments)) {
      continue;
    }
    if (/^(?:GRANT|REVOKE)\b[\s\S]*?\b(?:authenticated|anon|service_role)\b/i.test(withoutLeadingComments)) {
      continue;
    }

    stmt = stmt.replace(/\bOWNER\s+TO\s+postgres\b/gi, "OWNER TO CURRENT_USER");
    stmt = stmt.replace(
      /\bTO\s+(?:authenticated|service_role|anon)(?:\s*,\s*(?:authenticated|service_role|anon))*\b/gi,
      ""
    );

    kept.push(stmt + ";");
  }

  return kept.join("\n\n");
}

const DB_DIR = path.dirname(fileURLToPath(import.meta.url));

function resolveDbSubdir(subdir: "migrations" | "ci"): string {
  const localDir = path.resolve(DB_DIR, subdir);
  if (fs.existsSync(localDir)) {
    return localDir;
  }
  return path.resolve(process.cwd(), "src", "db", subdir);
}

/**
 * Strip Supabase-specific Storage/Realtime/Role checks from ci/verify-schema.sql
 * when running against standard Neon Postgres (where storage.buckets and
 * anon/authenticated/service_role roles do not exist).
 */
function adaptVerifySqlForNeon(sql: string): string {
  return sql
    .replace(
      /IF to_regclass\('storage\.buckets'\)[\s\S]*?RAISE EXCEPTION 'the flow-media bucket row was not created \(migration 016\)';\s*END IF;/,
      ""
    )
    .replace(
      /IF EXISTS \(\s*SELECT 1 FROM pg_policies[\s\S]*?RAISE EXCEPTION\s*'the scoped storage SELECT policies are missing — migration 043 did not apply';\s*END IF;/,
      ""
    )
    .replace(
      /IF EXISTS \(\s*SELECT 1\s*FROM unnest\(ARRAY\[[\s\S]*?migration 044 did not apply';\s*END IF;/,
      ""
    )
    .replace(
      /IF has_function_privilege\('anon', 'public\.dashboard_overview\(integer,text\)', 'EXECUTE'\) THEN[\s\S]*?END IF;/,
      ""
    );
}

export async function verifySchema() {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const ciDir = resolveDbSubdir("ci");
    const verifyPath = path.join(ciDir, "verify-schema.sql");
    if (!fs.existsSync(verifyPath)) {
      console.warn(`[migrate] verify-schema.sql not found at ${verifyPath}, skipping.`);
      return;
    }

    const rawSql = fs.readFileSync(verifyPath, "utf8");
    const hasStorage = await client.query<{ exists: boolean }>(
      "SELECT to_regclass('storage.buckets') IS NOT NULL AS exists"
    );
    const sql = hasStorage.rows[0]?.exists ? rawSql : adaptVerifySqlForNeon(rawSql);
    await client.query(sql);
    console.log("[migrate] schema verification passed.");
  } finally {
    client.release();
  }
}

export async function runMigrations() {
  const pool = getPool();
  const client = await pool.connect();

  try {
    await client.query(BOOTSTRAP_SQL);

    const migrationsDir = resolveDbSubdir("migrations");
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    const appliedRes = await client.query<{ name: string }>(
      "SELECT name FROM public._neon_migrations"
    );
    const applied = new Set(appliedRes.rows.map((r) => r.name));

    for (const file of files) {
      if (applied.has(file)) continue;
      const rawSql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      const sql = adaptSqlForNeon(rawSql);
      console.log(`[migrate] applying ${file}...`);
      await client.query("BEGIN");
      try {
        if (sql.trim()) {
          await client.query(sql);
        }
        await client.query(
          "INSERT INTO public._neon_migrations (name) VALUES ($1)",
          [file]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        console.error(`[migrate] failed on ${file}:`, err);
        throw err;
      }
    }

    console.log(`[migrate] all ${files.length} migrations up to date.`);
  } finally {
    client.release();
  }

  await verifySchema();
}

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` ||
  process.argv[1]?.endsWith("migrate.ts") ||
  process.argv[1]?.endsWith("migrate.js")
) {
  runMigrations()
    .then(() => getPool().end())
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
