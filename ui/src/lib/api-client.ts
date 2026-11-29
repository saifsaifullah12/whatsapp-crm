import {
  getStoredAuthToken,
  resolveApiUrl,
  setStoredAuthToken,
} from "@/lib/api-fetch";
import {
  createRealtimeChannel,
  onRealtimeTableChange,
  removeRealtimeChannel,
  resetRealtimeConnection,
  type RealtimeChannelHandle,
} from "@/lib/realtime-client";

export type EmailOtpType =
  | "signup"
  | "invite"
  | "magiclink"
  | "recovery"
  | "email_change"
  | "email";

export type AuthUser = {
  id: string;
  email: string;
  created_at?: string;
  user_metadata?: Record<string, unknown>;
};

export type AuthProfile = {
  id: string;
  user_id?: string;
  full_name: string | null;
  email: string;
  avatar_url: string | null;
  role: string | null;
  beta_features: string[] | null;
  account_id: string | null;
  account_role: string | null;
};

export type AuthAccount = {
  id: string;
  name: string;
  default_currency?: string | null;
};

export type AuthSnapshot = {
  user: AuthUser | null;
  profile: AuthProfile | null;
  account: AuthAccount | null;
};

export type AuthSession = {
  access_token: string;
  user: AuthUser;
};

export type ApiError = {
  message: string;
  code?: string;
  details?: string | null;
  hint?: string | null;
};

export type QueryResponse<T = any> = {
  data: T;
  error: ApiError | null;
  count?: number | null;
};

export type RealtimeChannel = RealtimeChannelHandle;

type AuthListener = (event: string, session: AuthSession | null) => void;
const authListeners = new Set<AuthListener>();

// ------------------------------------------------------------
// Auth snapshot single-flight + short TTL cache
// ------------------------------------------------------------
const AUTH_CACHE_TTL_MS = 5_000;
let cachedSnapshot: { data: AuthSnapshot; expiresAt: number } | null = null;
let meInFlight: Promise<AuthSnapshot> | null = null;

export function invalidateAuthCache(): void {
  cachedSnapshot = null;
}

export async function fetchAuthSnapshot(
  forceRefresh = false
): Promise<AuthSnapshot> {
  if (
    !forceRefresh &&
    cachedSnapshot &&
    cachedSnapshot.expiresAt > Date.now()
  ) {
    return cachedSnapshot.data;
  }

  if (meInFlight && !forceRefresh) {
    return meInFlight;
  }

  const run = (async (): Promise<AuthSnapshot> => {
    try {
      const res = await fetch("/api/auth/me");
      if (!res.ok) {
        if (res.status === 401) {
          setStoredAuthToken(null);
        }
        const empty: AuthSnapshot = { user: null, profile: null, account: null };
        cachedSnapshot = { data: empty, expiresAt: Date.now() + 2_000 };
        return empty;
      }
      const json = (await res.json()) as {
        user?: AuthUser | null;
        profile?: AuthProfile | null;
        account?: AuthAccount | null;
      };
      const snapshot: AuthSnapshot = {
        user: json.user ?? null,
        profile: json.profile ?? null,
        account: json.account ?? null,
      };
      cachedSnapshot = {
        data: snapshot,
        expiresAt: Date.now() + AUTH_CACHE_TTL_MS,
      };
      return snapshot;
    } catch {
      return { user: null, profile: null, account: null };
    }
  })().finally(() => {
    meInFlight = null;
  });

  meInFlight = run;
  return run;
}

function emitAuthStateChange(event: string, session: AuthSession | null): void {
  invalidateAuthCache();
  resetRealtimeConnection();
  for (const listener of authListeners) {
    listener(event, session);
  }
}

// ------------------------------------------------------------
// Query / RPC deduplication + short read cache
// ------------------------------------------------------------
const SELECT_CACHE_TTL_MS = 1_500;
const inFlightQueries = new Map<string, Promise<QueryResponse<any>>>();
const recentSelectCache = new Map<
  string,
  { table: string; response: QueryResponse<any>; expiresAt: number }
>();
const inFlightRpcs = new Map<string, Promise<QueryResponse<any>>>();
let lastTouchPresenceAt = 0;
let lastTouchPresenceRes: QueryResponse<any> | null = null;

function invalidateTableCache(table: string): void {
  for (const [k, v] of recentSelectCache.entries()) {
    if (v.table === table || table === "*") {
      recentSelectCache.delete(k);
    }
  }
}

if (typeof window !== "undefined") {
  onRealtimeTableChange((table) => {
    invalidateTableCache(table);
  });
}

class ApiQueryBuilder<Result = any[] | null>
  implements PromiseLike<QueryResponse<Result>>
{
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private selectCols?: string;
  private selectOptions?: {
    count?: "exact" | "planned" | "estimated";
    head?: boolean;
  };
  private payload?: unknown;
  private upsertOpts?: { onConflict?: string; ignoreDuplicates?: boolean };
  private deleteOpts?: { count?: "exact" | "planned" | "estimated" };
  private filters: Array<{ method: string; args: unknown[] }> = [];
  private orders: Array<{
    col: string;
    ascending?: boolean;
    nullsFirst?: boolean;
  }> = [];
  private limitVal?: number;
  private rangeVal?: [number, number];
  private singleMode?: "single" | "maybeSingle";

  constructor(private readonly table: string) {}

  select<T = any[]>(
    columns = "*",
    options?: { count?: "exact" | "planned" | "estimated"; head?: boolean }
  ): ApiQueryBuilder<(T extends any[] ? T : T[]) | null> {
    this.selectCols = columns;
    this.selectOptions = options;
    return this as unknown as ApiQueryBuilder<(T extends any[] ? T : T[]) | null>;
  }

  insert(values: object | object[]): this {
    this.op = "insert";
    this.payload = values;
    return this;
  }

  update(values: object): this {
    this.op = "update";
    this.payload = values;
    return this;
  }

  upsert(
    values: object | object[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean }
  ): this {
    this.op = "upsert";
    this.payload = values;
    this.upsertOpts = options;
    return this;
  }

  delete(options?: {
    count?: "exact" | "planned" | "estimated";
  }): this {
    this.op = "delete";
    this.deleteOpts = options;
    return this;
  }

  eq(col: string, val: unknown): this {
    this.filters.push({ method: "eq", args: [col, val] });
    return this;
  }
  neq(col: string, val: unknown): this {
    this.filters.push({ method: "neq", args: [col, val] });
    return this;
  }
  gt(col: string, val: unknown): this {
    this.filters.push({ method: "gt", args: [col, val] });
    return this;
  }
  gte(col: string, val: unknown): this {
    this.filters.push({ method: "gte", args: [col, val] });
    return this;
  }
  lt(col: string, val: unknown): this {
    this.filters.push({ method: "lt", args: [col, val] });
    return this;
  }
  lte(col: string, val: unknown): this {
    this.filters.push({ method: "lte", args: [col, val] });
    return this;
  }
  like(col: string, val: string): this {
    this.filters.push({ method: "like", args: [col, val] });
    return this;
  }
  ilike(col: string, val: string): this {
    this.filters.push({ method: "ilike", args: [col, val] });
    return this;
  }
  is(col: string, val: null | boolean): this {
    this.filters.push({ method: "is", args: [col, val] });
    return this;
  }
  in(col: string, vals: unknown[]): this {
    this.filters.push({ method: "in", args: [col, vals] });
    return this;
  }
  ilikeAnyOf(col: string, patterns: string[]): this {
    this.filters.push({ method: "ilikeAnyOf", args: [col, patterns] });
    return this;
  }
  contains(col: string, val: unknown): this {
    this.filters.push({ method: "contains", args: [col, val] });
    return this;
  }
  overlaps(col: string, vals: unknown[]): this {
    this.filters.push({ method: "overlaps", args: [col, vals] });
    return this;
  }
  not(col: string, op: string, val: unknown): this {
    this.filters.push({ method: "not", args: [col, op, val] });
    return this;
  }
  filter(col: string, op: string, val: unknown): this {
    this.filters.push({ method: "filter", args: [col, op, val] });
    return this;
  }
  match(obj: Record<string, unknown>): this {
    this.filters.push({ method: "match", args: [obj] });
    return this;
  }
  or(expr: string): this {
    this.filters.push({ method: "or", args: [expr] });
    return this;
  }

  order(
    col: string,
    opts?: { ascending?: boolean; nullsFirst?: boolean }
  ): this {
    this.orders.push({ col, ...opts });
    return this;
  }

  limit(n: number): this {
    this.limitVal = n;
    return this;
  }

  range(from: number, to: number): this {
    this.rangeVal = [from, to];
    return this;
  }

  single<T = any>(): ApiQueryBuilder<T> {
    this.singleMode = "single";
    return this as unknown as ApiQueryBuilder<T>;
  }

  maybeSingle<T = any>(): ApiQueryBuilder<T | null> {
    this.singleMode = "maybeSingle";
    return this as unknown as ApiQueryBuilder<T | null>;
  }

  then<TResult1 = QueryResponse<Result>, TResult2 = never>(
    onfulfilled?:
      | ((value: QueryResponse<Result>) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?:
      | ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
      | null
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }

  private async execute(): Promise<QueryResponse<Result>> {
    const bodyObj = {
      table: this.table,
      op: this.op,
      select: this.selectCols,
      selectOptions: this.selectOptions,
      payload: this.payload,
      upsertOpts: this.upsertOpts,
      deleteOpts: this.deleteOpts,
      filters: this.filters,
      orders: this.orders,
      limit: this.limitVal,
      range: this.rangeVal,
      single: this.singleMode,
    };
    const serialized = JSON.stringify(bodyObj);

    if (this.op !== "select") {
      invalidateTableCache(this.table);
      if (this.table === "profiles" || this.table === "accounts") {
        invalidateAuthCache();
      }
    } else {
      const cached = recentSelectCache.get(serialized);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.response as QueryResponse<Result>;
      }
      const inFlight = inFlightQueries.get(serialized);
      if (inFlight) {
        return (await inFlight) as QueryResponse<Result>;
      }
    }

    const reqPromise = (async (): Promise<QueryResponse<Result>> => {
      try {
        const res = await fetch("/api/data/query", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: serialized,
        });
        const json = (await res.json()) as QueryResponse<Result>;
        if (this.op === "select" && !json.error) {
          recentSelectCache.set(serialized, {
            table: this.table,
            response: json,
            expiresAt: Date.now() + SELECT_CACHE_TTL_MS,
          });
        }
        return json;
      } catch (err) {
        return {
          data: null as unknown as Result,
          error: {
            message: err instanceof Error ? err.message : "Network error",
          },
        };
      } finally {
        if (this.op === "select") {
          inFlightQueries.delete(serialized);
        }
      }
    })();

    if (this.op === "select") {
      inFlightQueries.set(serialized, reqPromise);
    }

    return reqPromise;
  }
}

export interface ApiClient {
  from(table: string): ApiQueryBuilder;
  rpc<T = any>(
    fn: string,
    args?: Record<string, unknown>
  ): Promise<QueryResponse<T>>;
  auth: {
    getSession: () => Promise<{
      data: { session: AuthSession | null };
      error: ApiError | null;
    }>;
    getUser: () => Promise<{
      data: { user: AuthUser | null };
      error: ApiError | null;
    }>;
    signInWithPassword: (creds: {
      email: string;
      password: string;
    }) => Promise<{ data: { user: AuthUser | null }; error: ApiError | null }>;
    signUp: (creds: {
      email: string;
      password: string;
      options?: { data?: Record<string, unknown>; emailRedirectTo?: string };
    }) => Promise<{ data: { user: AuthUser | null }; error: ApiError | null }>;
    signOut: (opts?: {
      scope?: "local" | "global" | "others";
    }) => Promise<{ error: ApiError | null }>;
    resetPasswordForEmail: (
      email: string,
      opts?: { redirectTo?: string }
    ) => Promise<{ error: ApiError | null }>;
    updateUser: (patch: {
      password?: string;
      email?: string;
    }) => Promise<{ error: ApiError | null }>;
    onAuthStateChange: (cb: AuthListener) => {
      data: { subscription: { unsubscribe: () => void } };
    };
  };
  storage: {
    from: (bucket: string) => {
      upload: (
        path: string,
        file: File | Blob,
        opts?: unknown
      ) => Promise<{
        data: { path: string; publicUrl: string } | null;
        error: ApiError | null;
      }>;
      getPublicUrl: (path: string) => { data: { publicUrl: string } };
      remove: (paths: string[]) => Promise<{ error: ApiError | null }>;
    };
  };
  channel: (name: string) => RealtimeChannelHandle;
  removeChannel: (channel: RealtimeChannelHandle) => void;
}

export type SupabaseClient = ApiClient;

let singletonClient: ApiClient | undefined;

export function createClient(): ApiClient {
  if (singletonClient) return singletonClient;

  singletonClient = {
    from(table: string) {
      return new ApiQueryBuilder(table);
    },

    async rpc<T = any>(
      fn: string,
      args: Record<string, unknown> = {}
    ): Promise<QueryResponse<T>> {
      if (
        fn === "touch_presence" &&
        lastTouchPresenceRes &&
        Date.now() - lastTouchPresenceAt < 1_500
      ) {
        return lastTouchPresenceRes as QueryResponse<T>;
      }

      const key = JSON.stringify({ fn, args });
      const existing = inFlightRpcs.get(key);
      if (existing) {
        return (await existing) as QueryResponse<T>;
      }

      const p = (async (): Promise<QueryResponse<T>> => {
        try {
          const res = await fetch("/api/data/rpc", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: key,
          });
          const json = (await res.json()) as QueryResponse<T>;
          if (fn === "touch_presence" && !json.error) {
            lastTouchPresenceAt = Date.now();
            lastTouchPresenceRes = json;
          }
          return json;
        } catch (err) {
          return {
            data: null as T,
            error: {
              message: err instanceof Error ? err.message : "Network error",
            },
          };
        } finally {
          inFlightRpcs.delete(key);
        }
      })();

      inFlightRpcs.set(key, p);
      return p;
    },

    auth: {
      async getSession() {
        const token = getStoredAuthToken();
        const { user } = await fetchAuthSnapshot();
        if (!user) {
          return { data: { session: null }, error: null };
        }
        return {
          data: {
            session: {
              access_token: token ?? "",
              user,
            },
          },
          error: null,
        };
      },

      async getUser() {
        const { user } = await fetchAuthSnapshot();
        return { data: { user }, error: null };
      },

      async signInWithPassword({ email, password }) {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const json = (await res.json()) as {
          user?: AuthUser;
          access_token?: string;
          error?: string;
        };
        if (!res.ok || !json.user) {
          return {
            data: { user: null },
            error: { message: json.error || "Login failed" },
          };
        }
        if (json.access_token) setStoredAuthToken(json.access_token);
        emitAuthStateChange("SIGNED_IN", {
          access_token: json.access_token ?? "",
          user: json.user,
        });
        return { data: { user: json.user }, error: null };
      },

      async signUp({ email, password, options }) {
        const res = await fetch("/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email,
            password,
            full_name: options?.data?.full_name ?? "",
          }),
        });
        const json = (await res.json()) as {
          user?: AuthUser;
          access_token?: string;
          error?: string;
        };
        if (!res.ok || !json.user) {
          return {
            data: { user: null },
            error: { message: json.error || "Signup failed" },
          };
        }
        if (json.access_token) setStoredAuthToken(json.access_token);
        emitAuthStateChange("SIGNED_IN", {
          access_token: json.access_token ?? "",
          user: json.user,
        });
        return { data: { user: json.user }, error: null };
      },

      async signOut(opts) {
        await fetch("/api/auth/logout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scope: opts?.scope ?? "local" }),
        }).catch(() => {});
        if (!opts?.scope || opts.scope === "local" || opts.scope === "global") {
          setStoredAuthToken(null);
          invalidateTableCache("*");
          emitAuthStateChange("SIGNED_OUT", null);
        }
        return { error: null };
      },

      async resetPasswordForEmail(email) {
        const res = await fetch("/api/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        });
        if (!res.ok) {
          const json = (await res.json().catch(() => ({}))) as { error?: string };
          return { error: { message: json.error || "Reset request failed" } };
        }
        return { error: null };
      },

      async updateUser(patch) {
        if (patch.password) {
          const res = await fetch("/api/auth/password", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: patch.password }),
          });
          if (!res.ok) {
            const json = (await res.json().catch(() => ({}))) as { error?: string };
            return { error: { message: json.error || "Password update failed" } };
          }
        }
        if (patch.email) {
          const res = await fetch("/api/auth/email", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: patch.email }),
          });
          if (!res.ok) {
            const json = (await res.json().catch(() => ({}))) as { error?: string };
            return { error: { message: json.error || "Email update failed" } };
          }
        }
        invalidateAuthCache();
        return { error: null };
      },

      onAuthStateChange(cb) {
        authListeners.add(cb);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                authListeners.delete(cb);
              },
            },
          },
        };
      },
    },

    storage: {
      from(bucket: string) {
        return {
          async upload(_path, file) {
            const fd = new FormData();
            fd.append("file", file);
            const res = await fetch(
              `/api/storage/upload?bucket=${encodeURIComponent(bucket)}`,
              {
                method: "POST",
                body: fd,
              }
            );
            const json = (await res.json()) as {
              path?: string;
              publicUrl?: string;
              error?: string;
            };
            if (!res.ok || !json.path) {
              return {
                data: null,
                error: { message: json.error || "Upload failed" },
              };
            }
            return {
              data: { path: json.path, publicUrl: json.publicUrl ?? "" },
              error: null,
            };
          },
          getPublicUrl(path) {
            const normalized = path.replace(/^\/+/, "");
            return {
              data: {
                publicUrl: resolveApiUrl(`/api/storage/files/${bucket}/${normalized}`),
              },
            };
          },
          async remove(paths) {
            for (const p of paths) {
              const res = await fetch("/api/storage/object", {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ bucket, path: p }),
              });
              if (!res.ok) {
                const json = (await res.json().catch(() => ({}))) as { error?: string };
                return { error: { message: json.error || "Delete failed" } };
              }
            }
            return { error: null };
          },
        };
      },
    },

    channel(name: string) {
      return createRealtimeChannel(name);
    },

    removeChannel(channel: RealtimeChannelHandle) {
      removeRealtimeChannel(channel);
    },
  };

  return singletonClient;
}
