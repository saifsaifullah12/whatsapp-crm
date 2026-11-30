import type { RealtimeTableEvent } from "./hub";

type DurableObjectStateLike = {
  acceptWebSocket: (ws: WebSocket, tags?: string[]) => void;
  getWebSockets: (tag?: string) => WebSocket[];
  getTags: (ws: WebSocket) => string[];
};

export class RealtimeHub {
  private readonly ctx: DurableObjectStateLike;

  constructor(ctx: DurableObjectStateLike) {
    this.ctx = ctx;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const userId = url.searchParams.get("userId") || "";
      if (!userId) {
        return new Response("Missing userId", { status: 400 });
      }

      const PairCtor = (
        globalThis as unknown as {
          WebSocketPair: new () => { 0: WebSocket; 1: WebSocket };
        }
      ).WebSocketPair;
      const pair = new PairCtor();
      const client = pair[0];
      const server = pair[1];

      this.ctx.acceptWebSocket(server, [userId]);
      server.send(JSON.stringify({ type: "ready" }));

      return new Response(null, {
        status: 101,
        webSocket: client,
      } as ResponseInit & { webSocket: WebSocket });
    }

    if (url.pathname === "/emit" && request.method === "POST") {
      const event = (await request.json()) as RealtimeTableEvent;
      const frame = JSON.stringify({ type: "db_change", ...event });
      const recipientId =
        event.table === "notifications"
          ? String(event.new?.user_id ?? event.old?.user_id ?? "")
          : "";

      const sockets = recipientId
        ? this.ctx.getWebSockets(recipientId)
        : this.ctx.getWebSockets();

      for (const ws of sockets) {
        try {
          ws.send(frame);
        } catch {
          try {
            ws.close(1011, "Send failed");
          } catch {
            // ignore
          }
        }
      }

      return new Response("ok", { status: 200 });
    }

    return new Response("Not found", { status: 404 });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === "ping") {
      try {
        ws.send("pong");
      } catch {
        // ignore
      }
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // ignore
    }
  }
}
