import { neon, Pool as NeonPool } from "@neondatabase/serverless";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

let _pool: Pool | null = null;

function isWorkersRuntime(): boolean {
  return typeof (globalThis as { WebSocketPair?: unknown }).WebSocketPair !== "undefined";
}

function getConnectionString(): string {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Missing DATABASE_URL environment variable");
  }
  return connectionString;
}

function createWorkersPoolProxy(): Pool {
  const connectionString = getConnectionString();
  const sql = neon(connectionString, { fullResults: true });

  const proxy = {
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      params?: unknown[]
    ): Promise<QueryResult<T>> {
      const res = await sql.query(text, params);
      return res as unknown as QueryResult<T>;
    },
    async connect(): Promise<PoolClient> {
      const tempPool = new NeonPool({ connectionString });
      const client = await tempPool.connect();
      const origRelease = client.release.bind(client);
      client.release = (err?: boolean | Error) => {
        origRelease(err);
        void tempPool.end().catch(() => {});
      };
      return client as unknown as PoolClient;
    },
    async end(): Promise<void> {
      // Stateless per-request in Workers
    },
  };

  return proxy as unknown as Pool;
}

export function getPool(): Pool {
  if (isWorkersRuntime()) {
    return createWorkersPoolProxy();
  }
  if (!_pool) {
    const connectionString = getConnectionString();
    _pool = new Pool({
      connectionString,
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
  if (isWorkersRuntime()) {
    const tempPool = new NeonPool({ connectionString: getConnectionString() });
    const client = await tempPool.connect();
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
      const result = await fn(client as unknown as PoolClient);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
      await tempPool.end().catch(() => {});
    }
  }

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
    await client.query("ROLLBACK").catch(() => { });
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
