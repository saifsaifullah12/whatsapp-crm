import { describe, it, expect, vi } from "vitest";
import { createPgClient } from "./pg-client";
import { CONVERSATION_SELECT } from "@/lib/inbox/conversations";
import { emitAccountEvent } from "@/realtime/hub";
import { getPool } from "./pool";

vi.mock("@/realtime/hub", () => ({
  emitAccountEvent: vi.fn(),
}));

let executedSql = "";
const mockClient = {
  query: vi.fn().mockImplementation((sql: string) => {
    executedSql = sql;
    return Promise.resolve({ rows: [] });
  }),
};

vi.mock("./pool", () => ({
  getPool: vi.fn(),
  withTransaction: vi.fn((fn: any) => fn(mockClient)),
}));

describe("PgQueryBuilder SQL generation", () => {
  it("generates correct SQL for CONVERSATION_SELECT without column t1.contact_tag_id", async () => {
    const supabase = createPgClient();
    await supabase
      .from("conversations")
      .select(CONVERSATION_SELECT)
      .order("last_message_at", { ascending: false });

    expect(executedSql).not.toContain("contact_tag_id");
    expect(executedSql).toContain('LEFT JOIN public."contacts" t1 ON t0."contact_id" = t1."id"');
    expect(executedSql).toContain('FROM public."contact_tags"');
    expect(executedSql).toContain('LEFT JOIN public."tags"');
    expect(executedSql).toContain('"contact_id" = t1."id"');
    expect(executedSql).toContain('ORDER BY t0."last_message_at" DESC');
  });

  it("publishes a newly inserted idempotent message upsert as INSERT", async () => {
    vi.mocked(getPool).mockReturnValue(mockClient as never);
    mockClient.query.mockImplementation((sql: string) => {
      executedSql = sql;
      if (sql.includes('INSERT INTO public."messages"')) {
        return Promise.resolve({
          rows: [
            {
              id: "message-1",
              account_id: "account-1",
              conversation_id: "conversation-1",
              __realtime_inserted: true,
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const supabase = createPgClient();
    const { data, error } = await supabase
      .from("messages")
      .upsert(
        { conversation_id: "conversation-1", message_id: "wamid.1" },
        { onConflict: "conversation_id,message_id", ignoreDuplicates: true }
      )
      .select()
      .single();

    expect(error).toBeNull();
    expect(data).not.toHaveProperty("__realtime_inserted");
    expect(executedSql).toContain("(xmax = 0) AS __realtime_inserted");
    expect(emitAccountEvent).toHaveBeenCalledWith("account-1", {
      table: "messages",
      eventType: "INSERT",
      new: {
        id: "message-1",
        account_id: "account-1",
        conversation_id: "conversation-1",
      },
    });
  });
});
