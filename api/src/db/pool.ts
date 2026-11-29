import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

let _pool: Pool | null = null;

function sanitizeConnectionString(raw: string): string {
  // Keep sslmode compatible with pg v8 without spurious warnings
  return raw;
}

export function getPool(): Pool {
  if (!_pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("Missing DATABASE_URL environment variable");
    }
    _pool = new Pool({
      connectionString: sanitizeConnectionString(connectionString),
      ssl: connectionString.includes("localhost")
        ? undefined
        : { rejectUnauthorized: false },
      max: 20,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }
  return _pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  return getPool().query<T>(text, params);
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  userId?: string | null
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    if (userId) {
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [
        userId,
      ]);
      await client.query("SELECT set_config('app.current_role', 'authenticated', true)");
    } else {
      await client.query("SELECT set_config('app.current_user_id', '', true)");
      await client.query("SELECT set_config('app.current_role', 'service_role', true)");
    }
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  if (_pool) {
    await _pool.end();
    _pool = null;
  }
}
