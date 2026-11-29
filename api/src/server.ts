import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import dotenv from "dotenv";

for (const envFile of [".env.local", ".env"]) {
  const full = path.resolve(process.cwd(), envFile);
  if (fs.existsSync(full)) {
    dotenv.config({ path: full });
  }
}

import { createApp } from "./app";
import { attachRealtimeWebSocket } from "./realtime/ws-server";

const port = Number.parseInt(process.env.PORT ?? "3000", 10) || 3000;
const app = createApp();
const server = http.createServer(app);
attachRealtimeWebSocket(server);

server.listen(port, () => {
  console.log(
    `[wacrm-api] Express + WebSocket server listening on http://localhost:${port}`
  );
});
