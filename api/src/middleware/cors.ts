import type { NextFunction, Request, Response } from "express";
import { resolveCorsOrigin } from "@/lib/cors";

const DEFAULT_ALLOWED_HEADERS =
  "Content-Type, Authorization, X-Requested-With";
const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const EXPOSED_HEADERS =
  "Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset";

export function corsMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const originHeader =
    typeof req.headers.origin === "string" ? req.headers.origin : null;
  const corsOrigin = resolveCorsOrigin(originHeader);
  const requestedHeaders =
    typeof req.headers["access-control-request-headers"] === "string"
      ? req.headers["access-control-request-headers"]
      : null;

  if (corsOrigin) {
    res.setHeader("Access-Control-Allow-Origin", corsOrigin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", ALLOWED_METHODS);
    res.setHeader(
      "Access-Control-Allow-Headers",
      requestedHeaders?.trim() || DEFAULT_ALLOWED_HEADERS
    );
    res.setHeader("Access-Control-Expose-Headers", EXPOSED_HEADERS);
    res.setHeader("Access-Control-Max-Age", "86400");

    const existingVary = res.getHeader("Vary");
    if (!existingVary) {
      res.setHeader("Vary", "Origin");
    } else if (
      !String(existingVary)
        .split(",")
        .map((v) => v.trim().toLowerCase())
        .includes("origin")
    ) {
      res.setHeader("Vary", `${String(existingVary)}, Origin`);
    }
  }

  if (req.method === "OPTIONS" && corsOrigin) {
    res.status(204).end();
    return;
  }

  next();
}
