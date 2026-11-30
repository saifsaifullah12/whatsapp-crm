import "./env";
import type http from "node:http";
import { serve } from "@hono/node-server";

import { createApp } from "./app";
import { attachRealtimeWebSocket } from "./realtime/ws-server";

const port = Number.parseInt(process.env.PORT ?? "3000", 10) || 3000;
const app = createApp();

const server = serve(
  {
    fetch: app.fetch,
    port,
  },
  () => {
    console.log(
      `[wacrm-api] Hono + WebSocket server listening on http://localhost:${port}`
    );
  }
);

attachRealtimeWebSocket(server as unknown as http.Server);
