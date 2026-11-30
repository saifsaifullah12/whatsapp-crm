import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { authenticateToken, extractRequestToken } from "@/auth/request-auth";
import { getPool } from "@/db/pool";
import { subscribeAccountSocket } from "./hub";

export function attachRealtimeWebSocket(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on(
    "upgrade",
    async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      try {
        const url = new URL(
          req.url || "/",
          `http://${req.headers.host || "localhost"}`
        );
        if (
          url.pathname !== "/ws/realtime" &&
          url.pathname !== "/api/realtime/ws"
        ) {
          socket.destroy();
          return;
        }

        const queryToken = url.searchParams.get("token")?.trim() || null;
        const cookieOrHeaderToken = extractRequestToken(
          typeof req.headers.authorization === "string"
            ? req.headers.authorization
            : null,
          typeof req.headers.cookie === "string" ? req.headers.cookie : null
        );

        let auth = queryToken ? await authenticateToken(queryToken) : null;
        if (!auth && cookieOrHeaderToken && cookieOrHeaderToken !== queryToken) {
          auth = await authenticateToken(cookieOrHeaderToken);
        }

        if (!auth) {
          console.warn("[ws/realtime] 401 Unauthorized upgrade attempt");
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }

        const { rows } = await getPool().query<{ account_id: string }>(
          `SELECT account_id FROM public.profiles WHERE user_id = $1 LIMIT 1`,
          [auth.user.id]
        );
        const accountId = rows[0]?.account_id;
        if (!accountId) {
          console.warn("[ws/realtime] 403 No account associated with user", auth.user.id);
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }

        wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
          const unsubscribe = subscribeAccountSocket(accountId, ws, auth.user.id);
          ws.send(JSON.stringify({ type: "ready" }));
          ws.on("close", () => {
            unsubscribe();
          });
          ws.on("error", () => {
            unsubscribe();
          });
        });
      } catch (err) {
        console.error("[ws/realtime] upgrade failed:", err);
        socket.destroy();
      }
    }
  );

  return wss;
}
