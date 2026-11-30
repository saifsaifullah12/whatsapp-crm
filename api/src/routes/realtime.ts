import { Router, type Request, type Response } from "express";
import { authenticateToken, extractRequestToken } from "@/auth/request-auth";
import { getPool } from "@/db/pool";
import { subscribeAccountEvents } from "@/realtime/hub";

export function createRealtimeRouter(): Router {
  const router = Router();

  router.get("/events", async (req: Request, res: Response) => {
    const queryToken =
      typeof req.query.token === "string" ? req.query.token : null;
    const token =
      extractRequestToken(req.headers.authorization, req.headers.cookie) ||
      queryToken;

    const auth = await authenticateToken(token);
    if (!auth) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const { rows } = await getPool().query<{ account_id: string }>(
      `SELECT account_id FROM public.profiles WHERE user_id = $1 LIMIT 1`,
      [auth.user.id]
    );
    const accountId = rows[0]?.account_id;
    if (!accountId) {
      res.status(403).json({ error: "Account not linked" });
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    res.write("event: ready\ndata: {\"ok\":true}\n\n");

    const unsubscribe = subscribeAccountEvents(accountId, res, auth.user.id);
    res.on("close", () => {
      unsubscribe();
      res.end();
    });
  });

  return router;
}
