import express, { type NextFunction, type Request, type Response } from "express";
import { corsMiddleware } from "@/middleware/cors";
import { createApiRouter } from "@/routes";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);

  // Baseline security headers for API responses
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.use(corsMiddleware);

  // Keep the raw byte buffer intact for every non-multipart route so Web
  // Request adapters (including Meta's HMAC-SHA256 webhook signature check)
  // read exact bytes, while allowing multer to parse multipart/form-data uploads.
  const rawBodyParser = express.raw({
    type: "*/*",
    limit: "25mb",
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const contentType = req.headers["content-type"] || "";
    if (contentType.toLowerCase().startsWith("multipart/form-data")) {
      next();
      return;
    }
    rawBodyParser(req, res, next);
  });

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.use("/api", createApiRouter());

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      console.error("[express] unhandled error:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: "Internal server error" });
      }
    }
  );

  return app;
}
