import { WebSocket } from "ws";

export type RealtimeEventType = "INSERT" | "UPDATE" | "DELETE";

export interface RealtimeTableEvent {
  table: string;
  eventType: RealtimeEventType;
  new?: Record<string, unknown>;
  old?: Record<string, unknown>;
}

export interface SseSink {
  write: (chunk: string) => void | Promise<void>;
}

type SseSubscriber = { res: SseSink; userId: string };

const sseSubscribers = new Map<string, Set<SseSubscriber>>();
type SocketSubscriber = { ws: WebSocket; userId: string };

const wsSubscribers = new Map<string, Set<SocketSubscriber>>();

export function subscribeAccountSocket(
  accountId: string,
  ws: WebSocket,
  userId: string
): () => void {
  let set = wsSubscribers.get(accountId);
  if (!set) {
    set = new Set();
    wsSubscribers.set(accountId, set);
  }
  const subscriber = { ws, userId };
  set.add(subscriber);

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
    current.delete(subscriber);
    if (current.size === 0) {
      wsSubscribers.delete(accountId);
    }
  };
}

export function subscribeAccountEvents(
  accountId: string,
  res: SseSink,
  userId: string
): () => void {
  let set = sseSubscribers.get(accountId);
  if (!set) {
    set = new Set();
    sseSubscribers.set(accountId, set);
  }
  const subscriber = { res, userId };
  set.add(subscriber);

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
    current.delete(subscriber);
    if (current.size === 0) {
      sseSubscribers.delete(accountId);
    }
  };
}

type ExternalEmitter = (accountId: string, event: RealtimeTableEvent) => void;
let externalEmitter: ExternalEmitter | null = null;

export function setExternalRealtimeEmitter(fn: ExternalEmitter | null): void {
  externalEmitter = fn;
}

export function emitAccountEvent(
  accountId: string | null | undefined,
  event: RealtimeTableEvent
): void {
  if (!accountId) return;

  if (externalEmitter) {
    try {
      externalEmitter(accountId, event);
    } catch {
      // ignore
    }
  }

  const wsSet = wsSubscribers.get(accountId);
  if (wsSet && wsSet.size > 0) {
    const frame = JSON.stringify({ type: "db_change", ...event });
    const recipientId =
      event.table === "notifications"
        ? event.new?.user_id ?? event.old?.user_id
        : null;
    for (const subscriber of wsSet) {
      const { ws, userId } = subscriber;
      // The old Supabase subscription was protected by RLS. Preserve that
      // behavior here: assignment notifications are visible only to their
      // intended recipient, not every teammate on the account channel.
      if (recipientId && recipientId !== userId) continue;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(frame);
        } catch {
          wsSet.delete(subscriber);
        }
      }
    }
  }

  const sseSet = sseSubscribers.get(accountId);
  if (sseSet && sseSet.size > 0) {
    const payload = `event: db_change\ndata: ${JSON.stringify(event)}\n\n`;
    const recipientId =
      event.table === "notifications"
        ? event.new?.user_id ?? event.old?.user_id
        : null;
    for (const subscriber of sseSet) {
      const { res, userId } = subscriber;
      if (recipientId && recipientId !== userId) continue;
      try {
        res.write(payload);
      } catch {
        sseSet.delete(subscriber);
      }
    }
  }
}
