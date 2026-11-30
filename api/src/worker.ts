import { authenticateToken, extractRequestToken } from "./auth/request-auth";
import { createApp } from "./app";
import { getPool } from "./db/pool";
import { RealtimeHub } from "./realtime/durable-hub";
import { setExternalRealtimeEmitter } from "./realtime/hub";

export { RealtimeHub };

type DurableObjectStubLike = {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
};

type DurableObjectNamespaceLike = {
  idFromName: (name: string) => unknown;
  get: (id: unknown) => DurableObjectStubLike;
};

type WorkerEnv = Record<string, unknown> & {
  REALTIME_HUB?: DurableObjectNamespaceLike;
};

type ExecutionCtxLike = {
  waitUntil: (promise: Promise<unknown>) => void;
};

const app = createApp();

function syncEnvToProcess(env: WorkerEnv): void {
  if (!env || typeof env !== "object") return;
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string" && process.env[k] === undefined) {
      process.env[k] = v;
    }
  }
}

async function handleWebSocketUpgrade(
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  if (!env.REALTIME_HUB) {
    return new Response("Realtime hub unavailable", { status: 503 });
  }

  const url = new URL(request.url);
  const queryToken = url.searchParams.get("token")?.trim() || null;
  const cookieOrHeaderToken = extractRequestToken(
    request.headers.get("authorization"),
    request.headers.get("cookie")
  );

  let auth = queryToken ? await authenticateToken(queryToken) : null;
  if (!auth && cookieOrHeaderToken && cookieOrHeaderToken !== queryToken) {
    auth = await authenticateToken(cookieOrHeaderToken);
  }

  if (!auth) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { rows } = await getPool().query<{ account_id: string }>(
    `SELECT account_id FROM public.profiles WHERE user_id = $1 LIMIT 1`,
    [auth.user.id]
  );
  const accountId = rows[0]?.account_id;
  if (!accountId) {
    return new Response("Forbidden", { status: 403 });
  }

  const id = env.REALTIME_HUB.idFromName(accountId);
  const stub = env.REALTIME_HUB.get(id);
  const doUrl = new URL("https://realtime-hub/ws");
  doUrl.searchParams.set("userId", auth.user.id);

  return stub.fetch(
    new Request(doUrl.toString(), {
      headers: request.headers,
    })
  );
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: ExecutionCtxLike
  ): Promise<Response> {
    syncEnvToProcess(env);

    if (env.REALTIME_HUB) {
      const hub = env.REALTIME_HUB;
      setExternalRealtimeEmitter((accountId, event) => {
        const id = hub.idFromName(accountId);
        const stub = hub.get(id);
        ctx.waitUntil(
          stub
            .fetch("https://realtime-hub/emit", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(event),
            })
            .catch(() => {})
        );
      });
    }

    const url = new URL(request.url);
    if (
      (url.pathname === "/ws/realtime" || url.pathname === "/api/realtime/ws") &&
      request.headers.get("upgrade")?.toLowerCase() === "websocket"
    ) {
      return handleWebSocketUpgrade(request, env);
    }

    return app.fetch(request, env, ctx as never);
  },
};
