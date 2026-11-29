import { createPgClient, type DbClient } from "@/db/pg-client";

let _adminClient: DbClient | null = null;

export function supabaseAdmin(): DbClient {
  if (!_adminClient) {
    _adminClient = createPgClient();
  }
  return _adminClient;
}
