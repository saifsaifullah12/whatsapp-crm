import type { Context, Next } from "hono";
import { resolveCorsOrigin } from "@/lib/cors";

const DEFAULT_ALLOWED_HEADERS =
  "Content-Type, Authorization, X-Requested-With";
const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const EXPOSED_HEADERS =
  "Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset";

export async function corsMiddleware(c: Context, next: Next): Promise<Response | void> {
  const originHeader = c.req.header("origin") ?? null;
  const corsOrigin = resolveCorsOrigin(originHeader);
  const requestedHeaders = c.req.header("access-control-request-headers") ?? null;

  if (c.req.method === "OPTIONS" && corsOrigin) {
    const headers = new Headers({
      "Access-Control-Allow-Origin": corsOrigin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": ALLOWED_METHODS,
      "Access-Control-Allow-Headers":
        requestedHeaders?.trim() || DEFAULT_ALLOWED_HEADERS,
      "Access-Control-Expose-Headers": EXPOSED_HEADERS,
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    });
    return new Response(null, { status: 204, headers });
  }

  await next();

  if (corsOrigin) {
    c.header("Access-Control-Allow-Origin", corsOrigin);
    c.header("Access-Control-Allow-Credentials", "true");
    c.header("Access-Control-Allow-Methods", ALLOWED_METHODS);
    c.header(
      "Access-Control-Allow-Headers",
      requestedHeaders?.trim() || DEFAULT_ALLOWED_HEADERS
    );
    c.header("Access-Control-Expose-Headers", EXPOSED_HEADERS);
    c.header("Access-Control-Max-Age", "86400");

    const existingVary = c.res.headers.get("Vary");
    if (!existingVary) {
      c.header("Vary", "Origin");
    } else if (
      !existingVary
        .split(",")
        .map((v) => v.trim().toLowerCase())
        .includes("origin")
    ) {
      c.header("Vary", `${existingVary}, Origin`);
    }
  }
}
