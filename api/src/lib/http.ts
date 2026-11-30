import { AsyncLocalStorage } from "node:async_hooks";
import type { Context } from "hono";
import { requestContextStorage, type CookieToSet } from "./request-context";

export type NextRequest = Request;

export class NextResponse extends Response {
  static override json(data: unknown, init?: ResponseInit): NextResponse {
    const headers = new Headers(init?.headers);
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json; charset=utf-8");
    }
    return new NextResponse(JSON.stringify(data), {
      ...init,
      headers,
    });
  }

  static override redirect(url: string | URL, status = 307): NextResponse {
    return new NextResponse(null, {
      status,
      headers: {
        Location: typeof url === "string" ? url : url.toString(),
      },
    });
  }
}

type ExecutionCtxLike = {
  waitUntil?: (promise: Promise<unknown>) => void;
};

const executionCtxStorage = new AsyncLocalStorage<ExecutionCtxLike | undefined>();

/**
 * Replacement for Next.js `after()`.
 * In Cloudflare Workers, uses `executionCtx.waitUntil(...)` so background work
 * completes after the HTTP response is sent; in Node.js, schedules on the microtask queue.
 */
export function after(task: () => unknown | Promise<unknown>): void {
  const execCtx = executionCtxStorage.getStore();
  const promise = Promise.resolve()
    .then(() => task())
    .catch((err) => {
      console.error("[after] background task failed:", err);
    });

  if (execCtx && typeof execCtx.waitUntil === "function") {
    try {
      execCtx.waitUntil(promise);
    } catch {
      // Outside a Worker ExecutionContext (e.g., unit tests)
    }
  }
}

export type RouteContext<P extends Record<string, string> = Record<string, string>> = {
  params: Promise<P>;
};

export type WebRouteHandler<P extends Record<string, string> = Record<string, string>> = (
  request: Request,
  context: RouteContext<P>
) => Promise<Response> | Response;

function serializeCookie(c: CookieToSet): string {
  const parts = [`${encodeURIComponent(c.name)}=${encodeURIComponent(c.value)}`];
  const opts = c.options;
  if (opts?.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts?.expires) parts.push(`Expires=${opts.expires.toUTCString()}`);
  if (opts?.domain) parts.push(`Domain=${opts.domain}`);
  parts.push(`Path=${opts?.path ?? "/"}`);
  if (opts?.httpOnly) parts.push("HttpOnly");
  if (opts?.secure) parts.push("Secure");
  if (opts?.sameSite) {
    const ss =
      opts.sameSite === true
        ? "Strict"
        : String(opts.sameSite).charAt(0).toUpperCase() +
        String(opts.sameSite).slice(1);
    parts.push(`SameSite=${ss}`);
  }
  return parts.join("; ");
}

export function adaptRoute<P extends Record<string, string> = Record<string, string>>(
  handler: WebRouteHandler<P>
) {
  return async (c: Context): Promise<Response> => {
    const store = {
      authorization: c.req.header("authorization") ?? null,
      cookieHeader: c.req.header("cookie") ?? null,
      setCookies: [] as CookieToSet[],
    };

    const paramsPromise = Promise.resolve(c.req.param() as P);

    let execCtx: ExecutionCtxLike | undefined;
    try {
      execCtx = c.executionCtx;
    } catch {
      execCtx = undefined;
    }

    const webResponse = await executionCtxStorage.run(execCtx, () =>
      requestContextStorage.run(store, () =>
        handler(c.req.raw, { params: paramsPromise })
      )
    );

    if (store.setCookies.length === 0) {
      return webResponse;
    }

    const headers = new Headers(webResponse.headers);
    for (const cookie of store.setCookies) {
      headers.append("Set-Cookie", serializeCookie(cookie));
    }

    return new Response(webResponse.body, {
      status: webResponse.status,
      statusText: webResponse.statusText,
      headers,
    });
  };
}
