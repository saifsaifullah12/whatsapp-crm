import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { hasMinRole, type AccountRole } from "@/lib/auth/roles";
import { requestContextStorage } from "@/lib/request-context";
import { getPool } from "@/db/pool";
import { createPgClient } from "@/db/pg-client";

const ALLOWED_TABLES = new Set([
  "accounts",
  "profiles",
  "whatsapp_config",
  "contacts",
  "tags",
  "contact_tags",
  "custom_fields",
  "contact_custom_values",
  "contact_notes",
  "conversations",
  "messages",
  "message_reactions",
  "pipelines",
  "pipeline_stages",
  "deals",
  "broadcasts",
  "broadcast_recipients",
  "message_templates",
  "automations",
  "automation_logs",
  "notifications",
  "member_presence",
]);

const DIRECT_ACCOUNT_TABLES = new Set([
  "profiles",
  "whatsapp_config",
  "contacts",
  "tags",
  "custom_fields",
  "contact_notes",
  "conversations",
  "pipelines",
  "deals",
  "broadcasts",
  "automations",
  "automation_logs",
  "message_templates",
  "notifications",
  "member_presence",
]);

const CHILD_PARENT_SCOPE: Record<
  string,
  { fkCol: string; parentTable: string }
> = {
  messages: { fkCol: "conversation_id", parentTable: "conversations" },
  message_reactions: { fkCol: "conversation_id", parentTable: "conversations" },
  contact_tags: { fkCol: "contact_id", parentTable: "contacts" },
  contact_custom_values: { fkCol: "contact_id", parentTable: "contacts" },
  pipeline_stages: { fkCol: "pipeline_id", parentTable: "pipelines" },
  broadcast_recipients: { fkCol: "broadcast_id", parentTable: "broadcasts" },
};

const USER_ID_OWNED_TABLES = new Set([
  "contacts",
  "tags",
  "custom_fields",
  "contact_notes",
  "conversations",
  "pipelines",
  "deals",
  "broadcasts",
  "automations",
]);

const ADMIN_WRITE_TABLES = new Set([
  "accounts",
  "whatsapp_config",
  "pipelines",
  "pipeline_stages",
  "custom_fields",
]);

const ALLOWED_RPCS = new Set([
  "touch_presence",
  "dashboard_overview",
  "broadcast_delivery_in_flight",
  "filter_contacts_by_tags",
]);

interface SerializedFilter {
  method:
    | "eq"
    | "neq"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "like"
    | "ilike"
    | "is"
    | "in"
    | "ilikeAnyOf"
    | "contains"
    | "overlaps"
    | "not"
    | "filter"
    | "match"
    | "or";
  args: unknown[];
}

interface SerializedQuery {
  table: string;
  op: "select" | "insert" | "update" | "upsert" | "delete";
  select?: string;
  selectOptions?: { count?: "exact" | "planned" | "estimated"; head?: boolean };
  payload?: unknown;
  upsertOpts?: { onConflict?: string; ignoreDuplicates?: boolean };
  deleteOpts?: { count?: "exact" | "planned" | "estimated" };
  filters?: SerializedFilter[];
  orders?: Array<{ col: string; ascending?: boolean; nullsFirst?: boolean }>;
  limit?: number;
  range?: [number, number];
  single?: "single" | "maybeSingle";
}

async function parseBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const raw = await c.req.text();
    if (!raw.trim()) return {};
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function minWriteRoleFor(table: string): AccountRole {
  if (table === "profiles" || table === "member_presence" || table === "notifications") {
    return "viewer";
  }
  if (ADMIN_WRITE_TABLES.has(table)) return "admin";
  return "agent";
}

async function verifyParentIdsOwned(
  parentTable: string,
  ids: string[],
  accountId: string
): Promise<boolean> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return false;
  const { rows } = await getPool().query<{ id: string }>(
    `SELECT id FROM public.${parentTable} WHERE id = ANY($1) AND account_id = $2`,
    [unique, accountId]
  );
  return rows.length === unique.length;
}

async function fetchOwnedParentIds(
  parentTable: string,
  accountId: string
): Promise<string[]> {
  const { rows } = await getPool().query<{ id: string }>(
    `SELECT id FROM public.${parentTable} WHERE account_id = $1`,
    [accountId]
  );
  return rows.map((r) => r.id);
}

function runWithRequestContext<T>(c: Context, fn: () => Promise<T>): Promise<T> {
  return requestContextStorage.run(
    {
      authorization: c.req.header("authorization") ?? null,
      cookieHeader: c.req.header("cookie") ?? null,
      setCookies: [],
    },
    fn
  );
}

export function createDataRouter(): Hono {
  const router = new Hono();

  router.post("/query", async (c) => {
    try {
      return await runWithRequestContext(c, async () => {
        const ctx = await getCurrentAccount();
        const body = (await parseBody(c)) as unknown as SerializedQuery;

        if (!body || !ALLOWED_TABLES.has(body.table)) {
          return c.json({ data: null, error: { message: "Table not allowed" } }, 400);
        }

        const isWrite = body.op !== "select";
        if (isWrite) {
          const neededRole = minWriteRoleFor(body.table);
          if (!hasMinRole(ctx.role, neededRole)) {
            return c.json(
              {
                data: null,
                error: { message: `Insufficient role (requires ${neededRole})` },
              },
              403
            );
          }
        }

        const db = createPgClient({
          user: { id: ctx.userId, email: "" },
        });
        let q = db.from(body.table);

        // Apply operation
        if (body.op === "select") {
          q = q.select(body.select ?? "*", body.selectOptions);
        } else if (body.op === "insert" || body.op === "upsert") {
          const rows = Array.isArray(body.payload)
            ? (body.payload as Array<Record<string, unknown>>)
            : [body.payload as Record<string, unknown>];

          if (body.table === "profiles" || body.table === "accounts") {
            return c.json(
              {
                data: null,
                error: { message: "Direct insert into this table is forbidden" },
              },
              403
            );
          }

          if (DIRECT_ACCOUNT_TABLES.has(body.table)) {
            for (const row of rows) {
              row.account_id = ctx.accountId;
              if (body.table === "member_presence") {
                row.user_id = ctx.userId;
              } else if (USER_ID_OWNED_TABLES.has(body.table)) {
                row.user_id = ctx.userId;
              }
            }
          } else if (CHILD_PARENT_SCOPE[body.table]) {
            const { fkCol, parentTable } = CHILD_PARENT_SCOPE[body.table];
            const fkIds = rows.map((r) => String(r[fkCol] ?? ""));
            const ok = await verifyParentIdsOwned(
              parentTable,
              fkIds,
              ctx.accountId
            );
            if (!ok) {
              return c.json(
                {
                  data: null,
                  error: { message: "Parent record not found in account" },
                },
                403
              );
            }
          }

          const payloadToWrite = Array.isArray(body.payload) ? rows : rows[0];
          q =
            body.op === "insert"
              ? q.insert(payloadToWrite)
              : q.upsert(payloadToWrite, body.upsertOpts);
          if (body.select) {
            q = q.select(body.select, body.selectOptions);
          }
        } else if (body.op === "update") {
          const patch = { ...(body.payload as Record<string, unknown>) };
          delete patch.account_id;
          if (body.table === "profiles") {
            delete patch.account_role;
            delete patch.user_id;
          }
          q = q.update(patch);
          if (body.select) {
            q = q.select(body.select, body.selectOptions);
          }
        } else if (body.op === "delete") {
          if (body.table === "profiles" || body.table === "accounts") {
            return c.json(
              {
                data: null,
                error: { message: "Direct delete from this table is forbidden" },
              },
              403
            );
          }
          q = q.delete(body.deleteOpts);
          if (body.select) {
            q = q.select(body.select, body.selectOptions);
          }
        }

        // Enforce tenant isolation on every read/update/delete
        if (body.table === "accounts") {
          q = q.eq("id", ctx.accountId);
        } else if (body.table === "profiles" && isWrite) {
          q = q.eq("account_id", ctx.accountId).eq("user_id", ctx.userId);
        } else if (body.table === "member_presence" && isWrite) {
          q = q.eq("account_id", ctx.accountId).eq("user_id", ctx.userId);
        } else if (body.table === "notifications") {
          // Notifications are account-owned for storage, but visible only
          // to their recipient (matching the realtime hub's filtering).
          q = q.eq("account_id", ctx.accountId).eq("user_id", ctx.userId);
        } else if (DIRECT_ACCOUNT_TABLES.has(body.table)) {
          q = q.eq("account_id", ctx.accountId);
        } else if (CHILD_PARENT_SCOPE[body.table] && body.op !== "insert" && body.op !== "upsert") {
          const { fkCol, parentTable } = CHILD_PARENT_SCOPE[body.table];
          const allowedParentIds = await fetchOwnedParentIds(
            parentTable,
            ctx.accountId
          );
          q = q.in(fkCol, allowedParentIds);
        }

        // Apply client filters
        for (const f of body.filters ?? []) {
          const method = q[f.method] as ((...a: unknown[]) => typeof q) | undefined;
          if (typeof method === "function") {
            q = method.apply(q, f.args);
          }
        }

        for (const o of body.orders ?? []) {
          q = q.order(o.col, {
            ascending: o.ascending,
            nullsFirst: o.nullsFirst,
          });
        }

        if (typeof body.limit === "number") {
          q = q.limit(body.limit);
        }

        if (Array.isArray(body.range) && body.range.length === 2) {
          q = q.range(body.range[0], body.range[1]);
        }

        if (body.single === "single") q = q.single();
        else if (body.single === "maybeSingle") q = q.maybeSingle();

        const result = await q;

        // Strip encrypted secrets from whatsapp_config responses
        if (body.table === "whatsapp_config" && result.data) {
          const maskRow = (r: Record<string, unknown>) => ({
            ...r,
            access_token: r.access_token ? "••••••••" : null,
            verify_token: r.verify_token ? "••••••••" : null,
          });
          if (Array.isArray(result.data)) {
            result.data = result.data.map(maskRow);
          } else if (typeof result.data === "object") {
            result.data = maskRow(
              result.data as Record<string, unknown>
            ) as unknown as typeof result.data;
          }
        }

        return c.json(result);
      });
    } catch (err) {
      const resp = toErrorResponse(err);
      const body = (await resp.json()) as { error?: string };
      return c.json(
        { data: null, error: { message: body.error } },
        resp.status as ContentfulStatusCode
      );
    }
  });

  router.post("/rpc", async (c) => {
    try {
      return await runWithRequestContext(c, async () => {
        const ctx = await getCurrentAccount();
        const body = await parseBody(c);
        const fn = typeof body.fn === "string" ? body.fn : "";
        const args =
          body.args && typeof body.args === "object"
            ? (body.args as Record<string, unknown>)
            : {};

        if (!ALLOWED_RPCS.has(fn)) {
          return c.json({ data: null, error: { message: "RPC not allowed" } }, 400);
        }

        const db = createPgClient({
          user: { id: ctx.userId, email: "" },
        });
        const result = await db.rpc(fn, args);
        return c.json(result);
      });
    } catch (err) {
      const resp = toErrorResponse(err);
      const body = (await resp.json()) as { error?: string };
      return c.json(
        { data: null, error: { message: body.error } },
        resp.status as ContentfulStatusCode
      );
    }
  });

  return router;
}
