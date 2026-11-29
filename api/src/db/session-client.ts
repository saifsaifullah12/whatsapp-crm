import { createPgClient, type DbClient } from "@/db/pg-client";
import { getAuthenticatedContext } from "@/auth/request-auth";

export async function createClient(): Promise<DbClient> {
  const ctx = await getAuthenticatedContext();
  return createPgClient({ user: ctx?.user ?? null });
}
