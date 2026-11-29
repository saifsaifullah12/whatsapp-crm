import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from "express";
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

/**
 * Replacement for Next.js `after()`. In a persistent Express server,
 * background work continues after the HTTP response is sent; we schedule it
 * on the next event-loop tick and trap errors so unhandled rejections never
 * crash the process.
 */
export function after(task: () => unknown | Promise<unknown>): void {
  setImmediate(() => {
    Promise.resolve()
      .then(() => task())
      .catch((err) => {
        console.error("[after] background task failed:", err);
      });
  });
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

function buildWebRequest(req: ExpressRequest): Request {
  const proto =
    (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim() ||
    req.protocol ||
    "http";
  const host =
    (req.headers["x-forwarded-host"] as string | undefined)?.split(",")[0]?.trim() ||
    req.get("host") ||
    "localhost";
  const url = `${proto}://${host}${req.originalUrl}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else {
      headers.set(key, value);
    }
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  let body: BodyInit | undefined;
  if (hasBody && req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > 0) {
        body = new Uint8Array(req.body);
      }
    } else if (typeof req.body === "string") {
      body = req.body;
    } else {
      body = JSON.stringify(req.body);
    }
  }

  return new Request(url, {
    method,
    headers,
    body,
  });
}

export function adaptRoute<P extends Record<string, string> = Record<string, string>>(
  handler: WebRouteHandler<P>
) {
  return async (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
    const store = {
      authorization:
        typeof req.headers.authorization === "string"
          ? req.headers.authorization
          : null,
      cookieHeader:
        typeof req.headers.cookie === "string" ? req.headers.cookie : null,
      setCookies: [] as CookieToSet[],
    };

    try {
      const webRequest = buildWebRequest(req);
      const paramsPromise = Promise.resolve(req.params as P);

      const webResponse = await requestContextStorage.run(store, () =>
        handler(webRequest, { params: paramsPromise })
      );

      res.status(webResponse.status);

      const getSetCookie = (
        webResponse.headers as Headers & { getSetCookie?: () => string[] }
      ).getSetCookie;
      const setCookies =
        typeof getSetCookie === "function" ? getSetCookie.call(webResponse.headers) : [];

      webResponse.headers.forEach((value, key) => {
        if (key.toLowerCase() === "set-cookie") return;
        res.setHeader(key, value);
      });

      const mergedSetCookies = [
        ...setCookies,
        ...store.setCookies.map(serializeCookie),
      ];
      if (mergedSetCookies.length > 0) {
        res.setHeader("Set-Cookie", mergedSetCookies);
      }

      if (webResponse.status === 204 || webResponse.status === 304 || !webResponse.body) {
        res.end();
        return;
      }

      const buf = Buffer.from(await webResponse.arrayBuffer());
      res.send(buf);
    } catch (err) {
      next(err);
    }
  };
}
