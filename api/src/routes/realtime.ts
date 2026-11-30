import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { authenticateToken, extractRequestToken } from "@/auth/request-auth";
import { getPool } from "@/db/pool";
import { subscribeAccountEvents } from "@/realtime/hub";

export function createRealtimeRouter(): Hono {
  const router = new Hono();

  router.get("/events", async (c) => {
    const queryToken = c.req.query("token") ?? null;
    const token =
      extractRequestToken(c.req.header("authorization"), c.req.header("cookie")) ||
      queryToken;

    const auth = await authenticateToken(token);
    if (!auth) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const { rows } = await getPool().query<{ account_id: string }>(
      `SELECT account_id FROM public.profiles WHERE user_id = $1 LIMIT 1`,
      [auth.user.id]
    );
    const accountId = rows[0]?.account_id;
    if (!accountId) {
      return c.json({ error: "Account not linked" }, 403);
    }

    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");

    return streamSSE(c, async (stream) => {
      await stream.write("event: ready\ndata: {\"ok\":true}\n\n");

      const unsubscribe = subscribeAccountEvents(
        accountId,
        {
          write: (chunk: string) => {
            void stream.write(chunk).catch(() => {});
          },
        },
        auth.user.id
      );

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          unsubscribe();
          resolve();
        });
      });
    });
  });

  return router;
}
