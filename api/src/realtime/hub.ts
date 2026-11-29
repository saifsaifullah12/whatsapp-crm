import type { Response as ExpressResponse } from "express";
import { WebSocket } from "ws";

export type RealtimeEventType = "INSERT" | "UPDATE" | "DELETE";

export interface RealtimeTableEvent {
  table: string;
  eventType: RealtimeEventType;
  new?: Record<string, unknown>;
  old?: Record<string, unknown>;
}

const sseSubscribers = new Map<string, Set<ExpressResponse>>();
const wsSubscribers = new Map<string, Set<WebSocket>>();

export function subscribeAccountSocket(
  accountId: string,
  ws: WebSocket
): () => void {
  let set = wsSubscribers.get(accountId);
  if (!set) {
    set = new Set();
    wsSubscribers.set(accountId, set);
  }
  set.add(ws);

  let isAlive = true;
  ws.on("pong", () => {
    isAlive = true;
  });

  const heartbeat = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (!isAlive) {
      ws.terminate();
      return;
    }
    isAlive = false;
    ws.ping();
  }, 25_000);

  return () => {
    clearInterval(heartbeat);
    const current = wsSubscribers.get(accountId);
    if (!current) return;
    current.delete(ws);
    if (current.size === 0) {
      wsSubscribers.delete(accountId);
    }
  };
}

export function subscribeAccountEvents(
  accountId: string,
  res: ExpressResponse
): () => void {
  let set = sseSubscribers.get(accountId);
  if (!set) {
    set = new Set();
    sseSubscribers.set(accountId, set);
  }
  set.add(res);

  const keepalive = setInterval(() => {
    try {
      res.write(": keepalive\n\n");
    } catch {
      // Closed socket cleaned up on 'close'
    }
  }, 25_000);

  return () => {
    clearInterval(keepalive);
    const current = sseSubscribers.get(accountId);
    if (!current) return;
    current.delete(res);
    if (current.size === 0) {
      sseSubscribers.delete(accountId);
    }
  };
}

export function emitAccountEvent(
  accountId: string | null | undefined,
  event: RealtimeTableEvent
): void {
  if (!accountId) return;

  const wsSet = wsSubscribers.get(accountId);
  if (wsSet && wsSet.size > 0) {
    const frame = JSON.stringify({ type: "db_change", ...event });
    for (const ws of wsSet) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(frame);
        } catch {
          wsSet.delete(ws);
        }
      }
    }
  }

  const sseSet = sseSubscribers.get(accountId);
  if (sseSet && sseSet.size > 0) {
    const payload = `event: db_change\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of sseSet) {
      try {
        res.write(payload);
      } catch {
        sseSet.delete(res);
      }
    }
  }
}
