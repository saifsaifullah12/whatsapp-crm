import { Hono } from "hono";
import { corsMiddleware } from "@/middleware/cors";
import { createApiRouter } from "@/routes";

export function createApp(): Hono {
  const app = new Hono();

  // Sync Cloudflare Workers `env` bindings into `process.env` when running on Workers
  app.use("*", async (c, next) => {
    const env = c.env as Record<string, unknown> | undefined;
    if (env && typeof env === "object") {
      for (const [k, v] of Object.entries(env)) {
        if (typeof v === "string" && process.env[k] === undefined) {
          process.env[k] = v;
        }
      }
    }
    await next();
  });

  // Baseline security headers for API responses
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    if (!c.res.headers.has("Cache-Control")) {
      c.header("Cache-Control", "no-store");
    }
  });

  app.use("*", corsMiddleware);

  app.get("/health", (c) => {
    return c.json({ ok: true });
  });

  app.route("/api", createApiRouter());

  app.notFound((c) => {
    return c.json({ error: "Not found" }, 404);
  });

  app.onError((err, c) => {
    console.error("[hono] unhandled error:", err);
    return c.json({ error: "Internal server error" }, 500);
  });

  return app;
}
