import { getStoredAuthToken } from "@/lib/api-fetch";

export type RealtimeEventPayload = {
  eventType: "INSERT" | "UPDATE" | "DELETE";
  new: Record<string, any>;
  old: Record<string, any>;
  table: string;
};

type Listener = {
  table: string;
  event: string;
  filter?: string;
  callback: (payload: RealtimeEventPayload) => void;
};

type StatusCallback = (status: string) => void;
type TableInvalidationListener = (table: string) => void;

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let isConnected = false;

function safeCloseSocket(ws: WebSocket | null): void {
  if (!ws) return;
  try {
    if (ws.readyState === WebSocket.CONNECTING) {
      ws.onopen = () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      };
    } else if (ws.readyState === WebSocket.OPEN) {
      ws.close();
    }
  } catch {
    // ignore
  }
}

const invalidationListeners = new Set<TableInvalidationListener>();

export function onRealtimeTableChange(cb: TableInvalidationListener): () => void {
  invalidationListeners.add(cb);
  return () => invalidationListeners.delete(cb);
}

const activeChannels = new Map<
  string,
  { listeners: Listener[]; statusCb?: StatusCallback }
>();

function getWebSocketUrl(): string {
  const token = getStoredAuthToken() || "";
  const rawApiUrl = import.meta.env.VITE_API_URL?.trim();

  let wsBase: string;
  if (rawApiUrl) {
    const parsed = new URL(rawApiUrl);
    const proto = parsed.protocol === "https:" ? "wss:" : "ws:";
    wsBase = `${proto}//${parsed.host}`;
  } else {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    wsBase = `${proto}//${window.location.host}`;
  }

  return token
    ? `${wsBase}/ws/realtime?token=${encodeURIComponent(token)}`
    : `${wsBase}/ws/realtime`;
}

function matchesFilter(
  filter: string | undefined,
  row: Record<string, unknown>
): boolean {
  if (!filter) return true;
  const m = filter.match(/^([a-zA-Z0-9_]+)=eq\.(.+)$/);
  if (!m) return true;
  const [, col, val] = m;
  return String(row[col] ?? "") === val;
}

function notifyStatus(status: string): void {
  for (const ch of activeChannels.values()) {
    ch.statusCb?.(status);
  }
}

function dispatchEvent(data: RealtimeEventPayload): void {
  for (const inv of invalidationListeners) {
    inv(data.table);
  }
  for (const ch of activeChannels.values()) {
    for (const l of ch.listeners) {
      if (l.table !== "*" && l.table !== data.table) continue;
      if (l.event !== "*" && l.event !== data.eventType) continue;
      const targetRow =
        data.eventType === "DELETE" ? data.old : data.new;
      if (!matchesFilter(l.filter, targetRow)) continue;
      l.callback(data);
    }
  }
}

function ensureConnected(): void {
  if (typeof window === "undefined") return;
  if (disconnectTimer) {
    clearTimeout(disconnectTimer);
    disconnectTimer = null;
  }
  if (
    socket &&
    (socket.readyState === WebSocket.CONNECTING ||
      socket.readyState === WebSocket.OPEN)
  ) {
    return;
  }
  if (activeChannels.size === 0) return;

  const url = getWebSocketUrl();
  const ws = new WebSocket(url);
  socket = ws;

  ws.onopen = () => {
    reconnectAttempt = 0;
  };

  ws.onmessage = (evt) => {
    try {
      const msg = JSON.parse(String(evt.data)) as {
        type?: string;
        table?: string;
        eventType?: "INSERT" | "UPDATE" | "DELETE";
        new?: Record<string, unknown>;
        old?: Record<string, unknown>;
      };

      if (msg.type === "ready") {
        isConnected = true;
        if (import.meta.env.DEV) {
          console.debug("[realtime] connected");
        }
        notifyStatus("SUBSCRIBED");
        return;
      }

      if (msg.type === "db_change" && msg.table && msg.eventType) {
        if (import.meta.env.DEV) {
          console.debug("[realtime] event", {
            table: msg.table,
            eventType: msg.eventType,
            id: msg.new?.id ?? msg.old?.id,
          });
        }
        dispatchEvent({
          table: msg.table,
          eventType: msg.eventType,
          new: msg.new ?? {},
          old: msg.old ?? {},
        });
      }
    } catch {
      // ignore malformed frame
    }
  };

  ws.onerror = () => {
    // onclose handles reconnect
  };

  ws.onclose = (event) => {
    isConnected = false;
    notifyStatus("CHANNEL_ERROR");
    if (socket === ws) socket = null;

    // Browsers only report a generic "WebSocket connection failed" at the
    // constructor call. Keep the useful close details here so an actual
    // rejected upgrade or a dropped connection can be diagnosed without
    // guessing from the React stack trace. Normal cleanup is intentionally
    // silent (React Strict Mode performs it once in development).
    if (event.code !== 1000 && activeChannels.size > 0) {
      console.warn("[realtime] socket closed", {
        code: event.code,
        reason: event.reason || "No close reason supplied",
        wasClean: event.wasClean,
      });
    }

    if (activeChannels.size > 0 && !reconnectTimer) {
      const delay = Math.min(10_000, 1000 * Math.pow(2, reconnectAttempt));
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        ensureConnected();
      }, delay);
    }
  };
}

export function resetRealtimeConnection(): void {
  if (disconnectTimer) {
    clearTimeout(disconnectTimer);
    disconnectTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempt = 0;
  if (socket) {
    safeCloseSocket(socket);
    socket = null;
  }
  isConnected = false;
  if (activeChannels.size > 0) {
    ensureConnected();
  }
}

export interface RealtimeChannelHandle {
  name: string;
  on: (
    type: string,
    opts: { event?: string; schema?: string; table: string; filter?: string },
    callback: (payload: RealtimeEventPayload) => void
  ) => RealtimeChannelHandle;
  subscribe: (cb?: StatusCallback) => RealtimeChannelHandle;
}

export function createRealtimeChannel(name: string): RealtimeChannelHandle {
  const entry = {
    listeners: [] as Listener[],
    statusCb: undefined as StatusCallback | undefined,
  };

  const handle: RealtimeChannelHandle = {
    name,
    on(_type, opts, callback) {
      entry.listeners.push({
        table: opts.table,
        event: opts.event ?? "*",
        filter: opts.filter,
        callback,
      });
      return handle;
    },
    subscribe(cb) {
      entry.statusCb = cb;
      activeChannels.set(name, entry);
      if (isConnected) {
        cb?.("SUBSCRIBED");
      } else {
        ensureConnected();
      }
      return handle;
    },
  };

  return handle;
}

export function removeRealtimeChannel(
  handle: RealtimeChannelHandle | null | undefined
): void {
  if (!handle) return;
  activeChannels.delete(handle.name);
  if (activeChannels.size === 0) {
    if (disconnectTimer) {
      clearTimeout(disconnectTimer);
    }
    disconnectTimer = setTimeout(() => {
      disconnectTimer = null;
      if (activeChannels.size === 0) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (socket) {
          safeCloseSocket(socket);
          socket = null;
        }
        isConnected = false;
      }
    }, 500);
  }
}
