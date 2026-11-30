import type { PoolClient } from "pg";
import { getPool, withTransaction } from "./pool";
import { emitAccountEvent } from "@/realtime/hub";
import {
  deleteStorageObjects,
  getPublicStorageUrl,
  saveStorageObject,
} from "@/storage/local-storage";

export interface PostgrestError {
  message: string;
  code?: string;
  details?: string | null;
  hint?: string | null;
}

export interface QueryResponse<T = unknown> {
  data: T;
  error: PostgrestError | null;
  count?: number | null;
}

export interface AuthUser {
  id: string;
  email: string;
  user_metadata?: Record<string, unknown>;
}

/**
 * Known FK relationships for PostgREST-style embedded selects like
 * `contact:contacts(*)` or `assignee:profiles!deals_assigned_to_fkey(*)`.
 */
interface FkDefinition {
  localCol: string;
  remoteCol: string;
  isMany?: boolean;
}

const FK_MAP: Record<string, FkDefinition> = {
  // BaseTable->TargetTable[!hint]
  "conversations->contacts": { localCol: "contact_id", remoteCol: "id" },
  "contacts->conversations": {
    localCol: "id",
    remoteCol: "contact_id",
    isMany: true,
  },
  "messages->conversations": { localCol: "conversation_id", remoteCol: "id" },
  "conversations->messages": {
    localCol: "id",
    remoteCol: "conversation_id",
    isMany: true,
  },
  "deals->pipeline_stages": { localCol: "stage_id", remoteCol: "id" },
  "deals->contacts": { localCol: "contact_id", remoteCol: "id" },
  "deals->profiles!deals_assigned_to_fkey": {
    localCol: "assigned_to",
    remoteCol: "user_id",
  },
  "deals->profiles": { localCol: "assigned_to", remoteCol: "user_id" },
  "broadcast_recipients->broadcasts": {
    localCol: "broadcast_id",
    remoteCol: "id",
  },
  "broadcast_recipients->contacts": {
    localCol: "contact_id",
    remoteCol: "id",
  },
  "broadcasts->broadcast_recipients": {
    localCol: "id",
    remoteCol: "broadcast_id",
    isMany: true,
  },
  "automation_logs->automations": {
    localCol: "automation_id",
    remoteCol: "id",
  },
  "automation_logs->contacts": { localCol: "contact_id", remoteCol: "id" },
  "automations->automation_logs": {
    localCol: "id",
    remoteCol: "automation_id",
    isMany: true,
  },
  "flow_runs->contacts": { localCol: "contact_id", remoteCol: "id" },
  "flow_runs->flows": { localCol: "flow_id", remoteCol: "id" },
  "flows->flow_runs": {
    localCol: "id",
    remoteCol: "flow_id",
    isMany: true,
  },
  "contact_tags->tags": { localCol: "tag_id", remoteCol: "id" },
  "contact_tags->contacts": { localCol: "contact_id", remoteCol: "id" },
  "contacts->contact_tags": {
    localCol: "id",
    remoteCol: "contact_id",
    isMany: true,
  },
  "tags->contact_tags": {
    localCol: "id",
    remoteCol: "tag_id",
    isMany: true,
  },
  "contacts->contact_custom_values": {
    localCol: "id",
    remoteCol: "contact_id",
    isMany: true,
  },
  "contact_custom_values->contacts": {
    localCol: "contact_id",
    remoteCol: "id",
  },
  "contact_custom_values->custom_fields": {
    localCol: "custom_field_id",
    remoteCol: "id",
  },
  "contacts->contact_notes": {
    localCol: "id",
    remoteCol: "contact_id",
    isMany: true,
  },
  "contact_notes->contacts": {
    localCol: "contact_id",
    remoteCol: "id",
  },
  "pipelines->pipeline_stages": {
    localCol: "id",
    remoteCol: "pipeline_id",
    isMany: true,
  },
  "pipeline_stages->pipelines": {
    localCol: "pipeline_id",
    remoteCol: "id",
  },
  "message_reactions->messages": {
    localCol: "message_id",
    remoteCol: "id",
  },
  "messages->message_reactions": {
    localCol: "id",
    remoteCol: "message_id",
    isMany: true,
  },
  "profiles->accounts": { localCol: "account_id", remoteCol: "id" },
  "whatsapp_config->accounts": { localCol: "account_id", remoteCol: "id" },
};

const REALTIME_TABLES = new Set([
  "messages",
  "conversations",
  "notifications",
  "member_presence",
  "broadcasts",
  "broadcast_recipients",
  "message_reactions",
  "deals",
  "flow_runs",
]);

interface ColumnMeta {
  dataType: string;
  udtName: string;
}

const schemaCache = new Map<string, Map<string, ColumnMeta>>();
const procRetSetCache = new Map<string, boolean>();

async function getTableColumns(
  table: string
): Promise<Map<string, ColumnMeta>> {
  const cached = schemaCache.get(table);
  if (cached) return cached;

  const { rows } = await getPool().query<{
    column_name: string;
    data_type: string;
    udt_name: string;
  }>(
    `SELECT column_name, data_type, udt_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1`,
    [table]
  );

  const map = new Map<string, ColumnMeta>();
  for (const r of rows) {
    map.set(r.column_name, { dataType: r.data_type, udtName: r.udt_name });
  }
  if (map.size > 0) schemaCache.set(table, map);
  return map;
}

async function isSetReturningProc(fnName: string): Promise<boolean> {
  const cached = procRetSetCache.get(fnName);
  if (cached !== undefined) return cached;

  const { rows } = await getPool().query<{ proretset: boolean }>(
    `SELECT p.proretset
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = $1
     LIMIT 1`,
    [fnName]
  );
  const retSet = rows[0]?.proretset ?? false;
  procRetSetCache.set(fnName, retSet);
  return retSet;
}

function quoteIdent(ident: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(ident)) {
    throw new Error(`Invalid SQL identifier: ${ident}`);
  }
  return `"${ident}"`;
}

function serializeValue(
  val: unknown,
  colMeta: ColumnMeta | undefined
): unknown {
  if (val === undefined) return null;
  if (val === null) return null;
  if (colMeta && (colMeta.udtName === "jsonb" || colMeta.udtName === "json")) {
    return typeof val === "string" ? val : JSON.stringify(val);
  }
  return val;
}

function splitTopLevel(input: string, delimiter = ","): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === delimiter && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

interface ParsedRelation {
  alias: string;
  table: string;
  hint: string | null;
  inner: boolean;
  columnsSql: string;
  localCol: string;
  remoteCol: string;
  isMany: boolean;
  subRelations: ParsedRelation[];
  plainCols: string[];
}

function parseSelectSpec(
  baseTable: string,
  selectStr: string
): { plainCols: string[]; relations: ParsedRelation[] } {
  const tokens = splitTopLevel(selectStr, ",");
  const plainCols: string[] = [];
  const relations: ParsedRelation[] = [];

  for (const tok of tokens) {
    const relMatch = tok.match(
      /^(?:([a-zA-Z_][a-zA-Z0-9_]*):)?([a-zA-Z_][a-zA-Z0-9_]*)(?:!([a-zA-Z0-9_]+))?\(([\s\S]*)\)$/
    );
    if (relMatch) {
      const [, aliasRaw, targetTable, modifier, innerCols] = relMatch;
      const inner = modifier === "inner";
      const hint = modifier && modifier !== "inner" ? modifier : null;
      const fkKeyHint = hint
        ? `${baseTable}->${targetTable}!${hint}`
        : `${baseTable}->${targetTable}`;
      const fk = FK_MAP[fkKeyHint] ??
        FK_MAP[`${baseTable}->${targetTable}`] ?? {
          localCol: `${targetTable.replace(/s$/, "")}_id`,
          remoteCol: "id",
          isMany: false,
        };
      const parsedSub = parseSelectSpec(targetTable, innerCols);
      relations.push({
        alias: aliasRaw || targetTable,
        table: targetTable,
        hint,
        inner,
        columnsSql: innerCols,
        localCol: fk.localCol,
        remoteCol: fk.remoteCol,
        isMany: Boolean(fk.isMany),
        subRelations: parsedSub.relations,
        plainCols: parsedSub.plainCols,
      });
    } else {
      plainCols.push(tok.trim());
    }
  }

  return { plainCols, relations };
}

type FilterNode =
  | { type: "cmp"; col: string; op: string; val: unknown }
  | { type: "is"; col: string; val: null | boolean }
  | { type: "in"; col: string; vals: unknown[] }
  | { type: "ilikeAnyOf"; col: string; patterns: string[] }
  | { type: "contains"; col: string; val: unknown }
  | { type: "overlaps"; col: string; vals: unknown[] }
  | { type: "not"; col: string; op: string; val: unknown }
  | { type: "or"; expr: string };

function parseOrTerm(
  term: string,
  resolveCol: (col: string) => string,
  params: unknown[]
): string {
  const andMatch = term.match(/^and\(([\s\S]+)\)$/i);
  if (andMatch) {
    const sub = splitTopLevel(andMatch[1], ",").map((t) =>
      parseOrTerm(t, resolveCol, params)
    );
    return `(${sub.join(" AND ")})`;
  }
  const orMatch = term.match(/^or\(([\s\S]+)\)$/i);
  if (orMatch) {
    const sub = splitTopLevel(orMatch[1], ",").map((t) =>
      parseOrTerm(t, resolveCol, params)
    );
    return `(${sub.join(" OR ")})`;
  }

  // Match col.op.val (or col.not.op.val)
  const parts = term.match(/^([a-zA-Z0-9_.]+)\.(not\.)?([a-zA-Z]+)\.(.*)$/);
  if (!parts) {
    throw new Error(`Unsupported .or() filter term: ${term}`);
  }
  const [, rawCol, notPrefix, op, rawVal] = parts;
  const colSql = resolveCol(rawCol);
  const wrapNot = (sql: string) => (notPrefix ? `NOT (${sql})` : sql);

  switch (op.toLowerCase()) {
    case "eq":
      params.push(rawVal);
      return wrapNot(`${colSql} = $${params.length}`);
    case "neq":
      params.push(rawVal);
      return wrapNot(`${colSql} <> $${params.length}`);
    case "gt":
      params.push(rawVal);
      return wrapNot(`${colSql} > $${params.length}`);
    case "gte":
      params.push(rawVal);
      return wrapNot(`${colSql} >= $${params.length}`);
    case "lt":
      params.push(rawVal);
      return wrapNot(`${colSql} < $${params.length}`);
    case "lte":
      params.push(rawVal);
      return wrapNot(`${colSql} <= $${params.length}`);
    case "like":
      params.push(rawVal.replace(/\*/g, "%"));
      return wrapNot(`${colSql} LIKE $${params.length}`);
    case "ilike":
      params.push(rawVal.replace(/\*/g, "%"));
      return wrapNot(`${colSql} ILIKE $${params.length}`);
    case "is":
      if (rawVal === "null") return wrapNot(`${colSql} IS NULL`);
      if (rawVal === "true") return wrapNot(`${colSql} IS TRUE`);
      if (rawVal === "false") return wrapNot(`${colSql} IS FALSE`);
      throw new Error(`Unsupported is value: ${rawVal}`);
    case "in": {
      const inner = rawVal.replace(/^\(|\)$/g, "");
      const vals = inner
        ? inner.split(",").map((s) => s.replace(/^"(.*)"$/, "$1"))
        : [];
      if (vals.length === 0) return wrapNot("FALSE");
      params.push(vals);
      return wrapNot(`${colSql} = ANY($${params.length})`);
    }
    default:
      throw new Error(`Unsupported .or() operator: ${op}`);
  }
}

function buildWhereClause(
  filters: FilterNode[],
  resolveCol: (col: string) => string,
  params: unknown[]
): string {
  if (filters.length === 0) return "";
  const clauses: string[] = [];

  for (const f of filters) {
    if (f.type === "cmp") {
      const colSql = resolveCol(f.col);
      params.push(f.val);
      clauses.push(`${colSql} ${f.op} $${params.length}`);
    } else if (f.type === "is") {
      const colSql = resolveCol(f.col);
      if (f.val === null) clauses.push(`${colSql} IS NULL`);
      else if (f.val === true) clauses.push(`${colSql} IS TRUE`);
      else clauses.push(`${colSql} IS FALSE`);
    } else if (f.type === "in") {
      const colSql = resolveCol(f.col);
      if (f.vals.length === 0) {
        clauses.push("FALSE");
      } else {
        params.push(f.vals);
        clauses.push(`${colSql} = ANY($${params.length})`);
      }
    } else if (f.type === "ilikeAnyOf") {
      const colSql = resolveCol(f.col);
      if (f.patterns.length === 0) {
        clauses.push("FALSE");
      } else {
        params.push(f.patterns);
        clauses.push(`${colSql} ILIKE ANY($${params.length})`);
      }
    } else if (f.type === "contains") {
      const colSql = resolveCol(f.col);
      if (Array.isArray(f.val) && f.val.every((x) => typeof x === "string")) {
        params.push(f.val);
        clauses.push(`${colSql} @> $${params.length}`);
      } else {
        params.push(JSON.stringify(f.val));
        clauses.push(`${colSql} @> $${params.length}::jsonb`);
      }
    } else if (f.type === "overlaps") {
      const colSql = resolveCol(f.col);
      params.push(f.vals);
      clauses.push(`${colSql} && $${params.length}`);
    } else if (f.type === "not") {
      const colSql = resolveCol(f.col);
      if (f.op === "is" && f.val === null) {
        clauses.push(`${colSql} IS NOT NULL`);
      } else if (f.op === "in") {
        const vals = Array.isArray(f.val)
          ? f.val
          : String(f.val)
              .replace(/^\(|\)$/g, "")
              .split(",")
              .map((s) => s.trim().replace(/^"(.*)"$/, "$1"))
              .filter(Boolean);
        if (vals.length === 0) clauses.push("TRUE");
        else {
          params.push(vals);
          clauses.push(`NOT (${colSql} = ANY($${params.length}))`);
        }
      } else {
        const opMap: Record<string, string> = {
          eq: "=",
          neq: "<>",
          gt: ">",
          gte: ">=",
          lt: "<",
          lte: "<=",
          ilike: "ILIKE",
          like: "LIKE",
        };
        const sqlOp = opMap[f.op] ?? "=";
        params.push(f.val);
        clauses.push(`NOT (${colSql} ${sqlOp} $${params.length})`);
      }
    } else if (f.type === "or") {
      const terms = splitTopLevel(f.expr, ",").map((t) =>
        parseOrTerm(t, resolveCol, params)
      );
      if (terms.length > 0) clauses.push(`(${terms.join(" OR ")})`);
    }
  }

  return clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
}

async function resolveAccountIdForRealtime(
  table: string,
  row: Record<string, unknown> | undefined
): Promise<string | null> {
  if (!row) return null;
  if (typeof row.account_id === "string") return row.account_id;

  if (table === "messages" || table === "message_reactions") {
    const convId = row.conversation_id;
    if (typeof convId === "string") {
      const { rows } = await getPool().query<{ account_id: string }>(
        `SELECT account_id FROM public.conversations WHERE id = $1 LIMIT 1`,
        [convId]
      );
      return rows[0]?.account_id ?? null;
    }
  }

  if (table === "broadcast_recipients") {
    const bId = row.broadcast_id;
    if (typeof bId === "string") {
      const { rows } = await getPool().query<{ account_id: string }>(
        `SELECT account_id FROM public.broadcasts WHERE id = $1 LIMIT 1`,
        [bId]
      );
      return rows[0]?.account_id ?? null;
    }
  }

  return null;
}

function mapPgError(err: unknown): PostgrestError {
  const e = err as {
    message?: string;
    code?: string;
    detail?: string;
    hint?: string;
  };
  return {
    message: e?.message ?? String(err),
    code: e?.code,
    details: e?.detail ?? null,
    hint: e?.hint ?? null,
  };
}

class PgQueryBuilder<Result = any[] | null> implements PromiseLike<QueryResponse<Result>> {
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private selectCols = "*";
  private wantReturning = false;
  private countMode: "exact" | null = null;
  private headOnly = false;
  private payload: unknown = null;
  private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
  private filters: FilterNode[] = [];
  private orders: Array<{
    col: string;
    ascending: boolean;
    nullsFirst?: boolean;
  }> = [];
  private limitVal: number | null = null;
  private offsetVal: number | null = null;
  private singleMode: "none" | "single" | "maybeSingle" = "none";

  constructor(
    private readonly table: string,
    private readonly userId: string | null
  ) {}

  select<T = any[]>(
    columns = "*",
    options?: { count?: "exact" | "planned" | "estimated"; head?: boolean }
  ): PgQueryBuilder<(T extends any[] ? T : T[]) | null> {
    this.selectCols = columns || "*";
    if (this.op !== "select") {
      this.wantReturning = true;
    }
    if (options?.count) this.countMode = "exact";
    if (options?.head) this.headOnly = true;
    return this as unknown as PgQueryBuilder<(T extends any[] ? T : T[]) | null>;
  }

  insert(values: object | object[]): PgQueryBuilder<any[] | null> {
    this.op = "insert";
    this.payload = values;
    return this as unknown as PgQueryBuilder<any[] | null>;
  }

  update(values: object): PgQueryBuilder<any[] | null> {
    this.op = "update";
    this.payload = values;
    return this as unknown as PgQueryBuilder<any[] | null>;
  }

  upsert(
    values: object | object[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean }
  ): PgQueryBuilder<any[] | null> {
    this.op = "upsert";
    this.payload = values;
    this.upsertOpts = options ?? {};
    return this as unknown as PgQueryBuilder<any[] | null>;
  }

  delete(options?: {
    count?: "exact" | "planned" | "estimated";
  }): PgQueryBuilder<any[] | null> {
    this.op = "delete";
    if (options?.count) this.countMode = "exact";
    return this as unknown as PgQueryBuilder<any[] | null>;
  }

  eq(col: string, val: unknown): this {
    this.filters.push({ type: "cmp", col, op: "=", val });
    return this;
  }

  neq(col: string, val: unknown): this {
    this.filters.push({ type: "cmp", col, op: "<>", val });
    return this;
  }

  gt(col: string, val: unknown): this {
    this.filters.push({ type: "cmp", col, op: ">", val });
    return this;
  }

  gte(col: string, val: unknown): this {
    this.filters.push({ type: "cmp", col, op: ">=", val });
    return this;
  }

  lt(col: string, val: unknown): this {
    this.filters.push({ type: "cmp", col, op: "<", val });
    return this;
  }

  lte(col: string, val: unknown): this {
    this.filters.push({ type: "cmp", col, op: "<=", val });
    return this;
  }

  like(col: string, val: string): this {
    this.filters.push({ type: "cmp", col, op: "LIKE", val });
    return this;
  }

  ilike(col: string, val: string): this {
    this.filters.push({ type: "cmp", col, op: "ILIKE", val });
    return this;
  }

  is(col: string, val: null | boolean): this {
    this.filters.push({ type: "is", col, val });
    return this;
  }

  in(col: string, vals: unknown[]): this {
    this.filters.push({ type: "in", col, vals });
    return this;
  }

  ilikeAnyOf(col: string, patterns: string[]): this {
    this.filters.push({ type: "ilikeAnyOf", col, patterns });
    return this;
  }

  contains(col: string, val: unknown): this {
    this.filters.push({ type: "contains", col, val });
    return this;
  }

  overlaps(col: string, vals: unknown[]): this {
    this.filters.push({ type: "overlaps", col, vals });
    return this;
  }

  not(col: string, op: string, val: unknown): this {
    this.filters.push({ type: "not", col, op, val });
    return this;
  }

  filter(col: string, op: string, val: unknown): this {
    const cleanOp = op.toLowerCase();
    if (cleanOp === "is") {
      return this.is(col, val as null | boolean);
    }
    if (cleanOp === "in") {
      const arr = Array.isArray(val)
        ? val
        : String(val)
            .replace(/^\(|\)$/g, "")
            .split(",")
            .map((s) => s.trim().replace(/^"(.*)"$/, "$1"))
            .filter(Boolean);
      return this.in(col, arr);
    }
    const opMap: Record<string, string> = {
      eq: "=",
      neq: "<>",
      gt: ">",
      gte: ">=",
      lt: "<",
      lte: "<=",
      ilike: "ILIKE",
      like: "LIKE",
    };
    this.filters.push({ type: "cmp", col, op: opMap[cleanOp] ?? "=", val });
    return this;
  }

  match(obj: Record<string, unknown>): this {
    for (const [k, v] of Object.entries(obj)) {
      if (v === null) this.is(k, null);
      else this.eq(k, v);
    }
    return this;
  }

  or(expr: string): this {
    this.filters.push({ type: "or", expr });
    return this;
  }

  order(
    col: string,
    opts?: { ascending?: boolean; nullsFirst?: boolean }
  ): this {
    this.orders.push({
      col,
      ascending: opts?.ascending ?? true,
      nullsFirst: opts?.nullsFirst,
    });
    return this;
  }

  limit(n: number): this {
    this.limitVal = n;
    return this;
  }

  range(from: number, to: number): this {
    this.offsetVal = from;
    this.limitVal = Math.max(0, to - from + 1);
    return this;
  }

  single<T = any>(): PgQueryBuilder<T> {
    this.singleMode = "single";
    return this as unknown as PgQueryBuilder<T>;
  }

  maybeSingle<T = any>(): PgQueryBuilder<T | null> {
    this.singleMode = "maybeSingle";
    return this as unknown as PgQueryBuilder<T | null>;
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

  private async runSelect(client: PoolClient): Promise<QueryResponse<any>> {
    const parsed = parseSelectSpec(this.table, this.selectCols);
    const aliasMap = new Map<string, string>();
    aliasMap.set(this.table, "t0");

    const joinClauses: string[] = [];
    const jsonSelectFields: string[] = [];

    // Build base columns
    const baseColsSql = parsed.plainCols
      .map((c) => (c === "*" ? "t0.*" : `t0.${quoteIdent(c)}`))
      .join(", ");

    let aliasCounter = 1;
    const attachRelations = (
      parentAlias: string,
      parentTable: string,
      rels: ParsedRelation[]
    ): string[] => {
      const exprs: string[] = [];
      for (const rel of rels) {
        if (rel.isMany) {
          const myAlias = `m${aliasCounter++}`;
          aliasMap.set(rel.table, myAlias);
          aliasMap.set(rel.alias, myAlias);

          const innerJoins: string[] = [];
          const innerNestedExprs: string[] = [];

          const childPlain =
            rel.plainCols.length === 0 || rel.plainCols.includes("*")
              ? `to_jsonb(${myAlias}.*)`
              : `jsonb_build_object(${rel.plainCols
                  .map((c) => `'${c}', ${myAlias}.${quoteIdent(c)}`)
                  .join(", ")})`;

          let rowExpr = childPlain;
          if (rel.subRelations.length > 0) {
            for (const subRel of rel.subRelations) {
              const subAlias = `m${aliasCounter++}`;
              aliasMap.set(subRel.table, subAlias);
              aliasMap.set(subRel.alias, subAlias);

              const subJoinType = subRel.inner ? "INNER JOIN" : "LEFT JOIN";
              innerJoins.push(
                `${subJoinType} public.${quoteIdent(subRel.table)} ${subAlias} ON ${myAlias}.${quoteIdent(subRel.localCol)} = ${subAlias}.${quoteIdent(subRel.remoteCol)}`
              );

              const subChildPlain =
                subRel.plainCols.length === 0 || subRel.plainCols.includes("*")
                  ? `to_jsonb(${subAlias}.*)`
                  : `jsonb_build_object(${subRel.plainCols
                      .map((c) => `'${c}', ${subAlias}.${quoteIdent(c)}`)
                      .join(", ")})`;

              let subObjExpr = subChildPlain;
              if (subRel.subRelations.length > 0) {
                const deepExprs = attachRelations(
                  subAlias,
                  subRel.table,
                  subRel.subRelations
                );
                subObjExpr = `(${subObjExpr} || jsonb_build_object(${deepExprs.join(", ")}))`;
              }

              const subGuarded = `CASE WHEN ${subAlias}.${quoteIdent(subRel.remoteCol)} IS NULL THEN NULL ELSE ${subObjExpr} END`;
              innerNestedExprs.push(`'${subRel.alias}', ${subGuarded}`);
            }
            rowExpr = `(${rowExpr} || jsonb_build_object(${innerNestedExprs.join(", ")}))`;
          }

          const arrayExpr = `(SELECT COALESCE(jsonb_agg(${rowExpr}), '[]'::jsonb) FROM public.${quoteIdent(rel.table)} ${myAlias} ${innerJoins.join(" ")} WHERE ${myAlias}.${quoteIdent(rel.remoteCol)} = ${parentAlias}.${quoteIdent(rel.localCol)})`;

          exprs.push(`'${rel.alias}', ${arrayExpr}`);
          if (parentAlias === "t0") {
            jsonSelectFields.push(`${arrayExpr} AS ${quoteIdent(rel.alias)}`);
          }
        } else {
          const myAlias = `t${aliasCounter++}`;
          aliasMap.set(rel.table, myAlias);
          aliasMap.set(rel.alias, myAlias);

          const joinType = rel.inner ? "INNER JOIN" : "LEFT JOIN";
          joinClauses.push(
            `${joinType} public.${quoteIdent(rel.table)} ${myAlias} ON ${parentAlias}.${quoteIdent(rel.localCol)} = ${myAlias}.${quoteIdent(rel.remoteCol)}`
          );

          const childPlain =
            rel.plainCols.length === 0 || rel.plainCols.includes("*")
              ? `to_jsonb(${myAlias}.*)`
              : `jsonb_build_object(${rel.plainCols
                  .map((c) => `'${c}', ${myAlias}.${quoteIdent(c)}`)
                  .join(", ")})`;

          let objExpr = childPlain;
          if (rel.subRelations.length > 0) {
            const nestedExprs = attachRelations(
              myAlias,
              rel.table,
              rel.subRelations
            );
            objExpr = `(${objExpr} || jsonb_build_object(${nestedExprs.join(", ")}))`;
          }

          const guarded = `CASE WHEN ${myAlias}.${quoteIdent(rel.remoteCol)} IS NULL THEN NULL ELSE ${objExpr} END`;
          exprs.push(`'${rel.alias}', ${guarded}`);
          if (parentAlias === "t0") {
            jsonSelectFields.push(`${guarded} AS ${quoteIdent(rel.alias)}`);
          }
        }
      }
      return exprs;
    };

    attachRelations("t0", this.table, parsed.relations);

    const resolveCol = (raw: string): string => {
      if (raw.includes(".")) {
        const [tbl, col] = raw.split(".", 2);
        const a = aliasMap.get(tbl);
        if (a) return `${a}.${quoteIdent(col)}`;
      }
      return `t0.${quoteIdent(raw)}`;
    };

    const params: unknown[] = [];
    const whereSql = buildWhereClause(this.filters, resolveCol, params);
    const fromAndJoins = `FROM public.${quoteIdent(this.table)} t0 ${joinClauses.join(" ")}`;

    let totalCount: number | null = null;
    if (this.countMode === "exact") {
      const countSql = `SELECT COUNT(*)::int AS cnt ${fromAndJoins} ${whereSql}`;
      const countRes = await client.query<{ cnt: number }>(countSql, params);
      totalCount = countRes.rows[0]?.cnt ?? 0;
      if (this.headOnly) {
        return { data: null, error: null, count: totalCount };
      }
    }

    const selectPieces = [baseColsSql, ...jsonSelectFields].filter(Boolean);
    const orderSql =
      this.orders.length > 0
        ? `ORDER BY ${this.orders
            .map((o) => {
              const dir = o.ascending ? "ASC" : "DESC";
              const nulls =
                o.nullsFirst === undefined
                  ? ""
                  : o.nullsFirst
                    ? " NULLS FIRST"
                    : " NULLS LAST";
              return `${resolveCol(o.col)} ${dir}${nulls}`;
            })
            .join(", ")}`
        : "";

    const limitSql =
      this.limitVal !== null ? `LIMIT ${Math.max(0, this.limitVal)}` : "";
    const offsetSql =
      this.offsetVal !== null ? `OFFSET ${Math.max(0, this.offsetVal)}` : "";

    const sql = `SELECT ${selectPieces.join(", ")} ${fromAndJoins} ${whereSql} ${orderSql} ${limitSql} ${offsetSql}`;
    const res = await client.query(sql, params);
    return this.finalizeRows(res.rows, totalCount);
  }

  private async runInsertOrUpsert(
    client: PoolClient,
    isUpsert: boolean
  ): Promise<QueryResponse<any>> {
    const colMap = await getTableColumns(this.table);
    const rowsInput = Array.isArray(this.payload)
      ? (this.payload as Array<Record<string, unknown>>)
      : [this.payload as Record<string, unknown>];

    if (rowsInput.length === 0) {
      return this.singleMode === "none"
        ? { data: [], error: null }
        : { data: null, error: null };
    }

    const cols = Array.from(
      new Set(rowsInput.flatMap((r) => Object.keys(r)))
    ).filter((k) => rowsInput.some((r) => r[k] !== undefined));

    const params: unknown[] = [];
    const valuesClauses = rowsInput.map((row) => {
      const placeholders = cols.map((c) => {
        const val = row[c] === undefined ? null : serializeValue(row[c], colMap.get(c));
        params.push(val);
        return `$${params.length}`;
      });
      return `(${placeholders.join(", ")})`;
    });

    const colsSql = cols.map(quoteIdent).join(", ");
    let conflictSql = "";

    if (isUpsert) {
      const conflictCols = (this.upsertOpts.onConflict || "id")
        .split(",")
        .map((c) => quoteIdent(c.trim()))
        .join(", ");

      if (this.upsertOpts.ignoreDuplicates) {
        conflictSql = `ON CONFLICT (${conflictCols}) DO NOTHING`;
      } else {
        const conflictSet = new Set(
          (this.upsertOpts.onConflict || "id")
            .split(",")
            .map((c) => c.trim())
        );
        const updateCols = cols.filter((c) => !conflictSet.has(c));
        conflictSql =
          updateCols.length > 0
            ? `ON CONFLICT (${conflictCols}) DO UPDATE SET ${updateCols
                .map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`)
                .join(", ")}`
            : `ON CONFLICT (${conflictCols}) DO NOTHING`;
      }
    }

    const needRowsForRealtime = REALTIME_TABLES.has(this.table);
    // PostgreSQL exposes whether an ON CONFLICT DO UPDATE row was inserted
    // through the system `xmax` column.  We need that distinction for the
    // replacement realtime service: an inbound message is written with an
    // idempotent upsert, and publishing every upsert as UPDATE means the
    // inbox never adds a genuinely new inbound message.
    const realtimeOperationSql =
      isUpsert && needRowsForRealtime
        ? ", (xmax = 0) AS __realtime_inserted"
        : "";
    const returningSql =
      this.wantReturning || needRowsForRealtime
        ? `RETURNING *${realtimeOperationSql}`
        : "";

    const sql = `INSERT INTO public.${quoteIdent(this.table)} (${colsSql}) VALUES ${valuesClauses.join(", ")} ${conflictSql} ${returningSql}`;
    const res = await client.query(sql, params);

    if (needRowsForRealtime) {
      for (const rawRow of res.rows) {
        const { __realtime_inserted, ...row } = rawRow as Record<string, unknown> & {
          __realtime_inserted?: boolean;
        };
        const acctId = await resolveAccountIdForRealtime(this.table, row);
        emitAccountEvent(acctId, {
          table: this.table,
          eventType:
            isUpsert && __realtime_inserted === false ? "UPDATE" : "INSERT",
          new: row,
        });
      }
    }

    if (!this.wantReturning) {
      return { data: null, error: null };
    }

    // `__realtime_inserted` is internal transport metadata, never part of
    // the PostgREST-compatible row returned to callers.
    const returnedRows = res.rows.map((row) => {
      const { __realtime_inserted: _internal, ...result } = row as Record<
        string,
        unknown
      >;
      return result;
    });
    const hydrated = await this.hydrateReturnedRows(client, returnedRows);
    return this.finalizeRows(hydrated, null);
  }

  private async runUpdate(client: PoolClient): Promise<QueryResponse<any>> {
    const colMap = await getTableColumns(this.table);
    const patch = this.payload as Record<string, unknown>;
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);

    if (entries.length === 0) {
      return this.singleMode === "none"
        ? { data: [], error: null }
        : { data: null, error: null };
    }

    const params: unknown[] = [];
    // `notifications` rows are inserted by the database's
    // `on_conversation_assigned` AFTER trigger. Unlike Supabase Realtime,
    // this adapter only sees the conversation UPDATE, so record a DB-side
    // timestamp before the statement and publish the trigger-created rows
    // immediately afterwards.
    const mayCreateAssignmentNotifications =
      this.table === "conversations" &&
      entries.some(([column]) => column === "assigned_agent_id");
    const notificationMarker = mayCreateAssignmentNotifications
      ? (
          await client.query<{ event_created_at: string }>(
            "SELECT clock_timestamp() AS event_created_at"
          )
        ).rows[0]?.event_created_at
      : undefined;
    const setSql = entries
      .map(([k, v]) => {
        params.push(serializeValue(v, colMap.get(k)));
        return `${quoteIdent(k)} = $${params.length}`;
      })
      .join(", ");

    const resolveCol = (raw: string) => quoteIdent(raw);
    const whereSql = buildWhereClause(this.filters, resolveCol, params);
    const needRowsForRealtime = REALTIME_TABLES.has(this.table);
    const returningSql =
      this.wantReturning || needRowsForRealtime ? "RETURNING *" : "";

    const sql = `UPDATE public.${quoteIdent(this.table)} SET ${setSql} ${whereSql} ${returningSql}`;
    const res = await client.query(sql, params);

    if (needRowsForRealtime) {
      for (const r of res.rows) {
        const acctId = await resolveAccountIdForRealtime(this.table, r);
        emitAccountEvent(acctId, {
          table: this.table,
          eventType: "UPDATE",
          new: r,
        });
      }
    }

    if (notificationMarker && res.rows.length > 0) {
      const conversationIds = res.rows
        .map((row) => row.id)
        .filter((id): id is string => typeof id === "string");
      if (conversationIds.length > 0) {
        const { rows: notifications } = await client.query<Record<string, unknown>>(
          `SELECT * FROM public.notifications
           WHERE conversation_id = ANY($1::uuid[]) AND created_at >= $2::timestamptz`,
          [conversationIds, notificationMarker]
        );
        for (const notification of notifications) {
          emitAccountEvent(notification.account_id as string | undefined, {
            table: "notifications",
            eventType: "INSERT",
            new: notification,
          });
        }
      }
    }

    if (!this.wantReturning) {
      return { data: null, error: null };
    }

    const hydrated = await this.hydrateReturnedRows(client, res.rows);
    return this.finalizeRows(hydrated, null);
  }

  private async runDelete(client: PoolClient): Promise<QueryResponse<any>> {
    const params: unknown[] = [];
    const whereSql = buildWhereClause(
      this.filters,
      (raw) => quoteIdent(raw),
      params
    );
    const needRowsForRealtime = REALTIME_TABLES.has(this.table);
    const returningSql =
      this.wantReturning || needRowsForRealtime ? "RETURNING *" : "";

    const sql = `DELETE FROM public.${quoteIdent(this.table)} ${whereSql} ${returningSql}`;
    const res = await client.query(sql, params);

    if (needRowsForRealtime) {
      for (const r of res.rows) {
        const acctId = await resolveAccountIdForRealtime(this.table, r);
        emitAccountEvent(acctId, {
          table: this.table,
          eventType: "DELETE",
          old: r,
        });
      }
    }

    if (!this.wantReturning) {
      return {
        data: null,
        error: null,
        count: this.countMode === "exact" ? (res.rowCount ?? 0) : undefined,
      };
    }

    return this.finalizeRows(
      res.rows,
      this.countMode === "exact" ? (res.rowCount ?? res.rows.length) : null
    );
  }

  private async hydrateReturnedRows(
    client: PoolClient,
    rows: Record<string, unknown>[]
  ): Promise<Record<string, unknown>[]> {
    if (rows.length === 0) return rows;
    if (!this.selectCols.includes("(")) return rows;
    const ids = rows.map((r) => r.id).filter(Boolean);
    if (ids.length === 0) return rows;
    const sub = new PgQueryBuilder(this.table, this.userId);
    sub.select(this.selectCols).in("id", ids);
    const res = await sub.runSelect(client);
    return Array.isArray(res.data) ? res.data : rows;
  }

  private finalizeRows(
    rows: Record<string, unknown>[],
    count: number | null
  ): QueryResponse<any> {
    if (this.singleMode === "single") {
      if (rows.length === 0) {
        return {
          data: null,
          error: {
            message: "JSON object requested, multiple (or no) rows returned",
            code: "PGRST116",
          },
        };
      }
      if (rows.length > 1) {
        return {
          data: null,
          error: {
            message: "JSON object requested, multiple (or no) rows returned",
            code: "PGRST116",
          },
        };
      }
      return { data: rows[0], error: null, count };
    }

    if (this.singleMode === "maybeSingle") {
      if (rows.length > 1) {
        return {
          data: null,
          error: {
            message: "JSON object requested, multiple (or no) rows returned",
            code: "PGRST116",
          },
        };
      }
      return { data: rows[0] ?? null, error: null, count };
    }

    return { data: rows, error: null, count };
  }

  private async execute(): Promise<QueryResponse<any>> {
    try {
      return await withTransaction(async (client) => {
        switch (this.op) {
          case "select":
            return this.runSelect(client);
          case "insert":
            return this.runInsertOrUpsert(client, false);
          case "upsert":
            return this.runInsertOrUpsert(client, true);
          case "update":
            return this.runUpdate(client);
          case "delete":
            return this.runDelete(client);
        }
      }, this.userId);
    } catch (err) {
      return {
        data: null,
        error: mapPgError(err),
      };
    }
  }
}

export interface DbClient {
  from(table: string): PgQueryBuilder;
  rpc<T = any>(
    fnName: string,
    args?: Record<string, unknown>
  ): Promise<QueryResponse<T>>;
  auth: {
    getUser: (jwt?: string) => Promise<{
      data: { user: AuthUser | null };
      error: PostgrestError | null;
    }>;
  };
  storage: {
    from: (bucket: string) => {
      upload: (
        path: string,
        data: Buffer | Uint8Array,
        opts?: { contentType?: string; upsert?: boolean; cacheControl?: string }
      ) => Promise<{ data: { path: string } | null; error: PostgrestError | null }>;
      getPublicUrl: (path: string) => { data: { publicUrl: string } };
      remove: (
        paths: string[]
      ) => Promise<{ data: unknown; error: PostgrestError | null }>;
    };
  };
}

export type SupabaseClient = DbClient;

export function createPgClient(options?: {
  user?: AuthUser | null;
}): DbClient {
  const currentUser = options?.user ?? null;
  const userId = currentUser?.id ?? null;

  return {
    from(table: string) {
      return new PgQueryBuilder(table, userId);
    },

    async rpc<T = any>(
      fnName: string,
      args: Record<string, unknown> = {}
    ): Promise<QueryResponse<T>> {
      try {
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(fnName)) {
          throw new Error(`Invalid RPC name: ${fnName}`);
        }
        const entries = Object.entries(args).filter(([, v]) => v !== undefined);
        const params: unknown[] = [];
        const namedArgs = entries
          .map(([k, v]) => {
            if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)) {
              throw new Error(`Invalid RPC arg: ${k}`);
            }
            const serialized =
              v !== null && typeof v === "object" && !Array.isArray(v)
                ? JSON.stringify(v)
                : Array.isArray(v) &&
                    v.some((item) => item !== null && typeof item === "object")
                  ? JSON.stringify(v)
                  : v;
            params.push(serialized);
            return `${k} => $${params.length}`;
          })
          .join(", ");

        const isSet = await isSetReturningProc(fnName);

        const data = await withTransaction(async (client) => {
          if (isSet) {
            const sql = `SELECT * FROM public.${fnName}(${namedArgs})`;
            const res = await client.query(sql, params);
            return res.rows;
          }
          const sql = `SELECT public.${fnName}(${namedArgs}) AS res`;
          const res = await client.query<{ res: T }>(sql, params);
          return res.rows[0]?.res ?? null;
        }, userId);

        // Emit realtime SSE events after key state-mutating RPCs
        if (
          fnName === "bump_conversation_on_inbound" &&
          typeof args.p_conversation_id === "string"
        ) {
          const { rows } = await getPool().query(
            `SELECT * FROM public.conversations WHERE id = $1 LIMIT 1`,
            [args.p_conversation_id]
          );
          if (rows[0]) {
            emitAccountEvent(rows[0].account_id as string, {
              table: "conversations",
              eventType: "UPDATE",
              new: rows[0],
            });
          }
        } else if (fnName === "touch_presence" && userId) {
          const { rows } = await getPool().query(
            `SELECT * FROM public.member_presence WHERE user_id = $1 LIMIT 1`,
            [userId]
          );
          if (rows[0]) {
            emitAccountEvent(rows[0].account_id as string, {
              table: "member_presence",
              eventType: "UPDATE",
              new: rows[0],
            });
          }
        }

        return { data: data as T, error: null };
      } catch (err) {
        return { data: null as T, error: mapPgError(err) };
      }
    },

    auth: {
      async getUser() {
        return {
          data: { user: currentUser },
          error: null,
        };
      },
    },

    storage: {
      from(bucket: string) {
        return {
          async upload(path, data, opts) {
            try {
              const saved = saveStorageObject(
                bucket,
                path,
                data,
                opts?.contentType
              );
              return { data: { path: saved.path }, error: null };
            } catch (err) {
              return { data: null, error: mapPgError(err) };
            }
          },
          getPublicUrl(path) {
            return { data: { publicUrl: getPublicStorageUrl(bucket, path) } };
          },
          async remove(paths) {
            try {
              deleteStorageObjects(bucket, paths);
              return { data: null, error: null };
            } catch (err) {
              return { data: null, error: mapPgError(err) };
            }
          },
        };
      },
    },
  };
}
