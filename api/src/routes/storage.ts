import fs from "node:fs";
import path from "node:path";
import multer from "multer";
import { Router, type Request, type Response } from "express";
import { authenticateToken, extractRequestToken } from "@/auth/request-auth";
import { getPool } from "@/db/pool";
import { buildMediaPath, MEDIA_MAX_BYTES } from "@/lib/storage/upload-media";
import {
  deleteStorageObjects,
  isAllowedBucket,
  readStorageObject,
  saveStorageObject,
} from "@/storage/local-storage";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MEDIA_MAX_BYTES },
});

export function createStorageRouter(): Router {
  const router = Router();

  router.post(
    "/upload",
    upload.single("file"),
    async (req: Request, res: Response) => {
      try {
        const token = extractRequestToken(
          req.headers.authorization,
          req.headers.cookie
        );
        const auth = await authenticateToken(token);
        if (!auth) {
          res.status(401).json({ error: "Unauthorized" });
          return;
        }

        const bucket =
          typeof req.query.bucket === "string"
            ? req.query.bucket
            : typeof req.body?.bucket === "string"
              ? req.body.bucket
              : "";

        if (!isAllowedBucket(bucket)) {
          res.status(400).json({ error: "Invalid storage bucket" });
          return;
        }

        if (!req.file) {
          res.status(400).json({ error: "No file uploaded" });
          return;
        }

        const { rows } = await getPool().query<{ account_id: string }>(
          `SELECT account_id FROM public.profiles WHERE user_id = $1 LIMIT 1`,
          [auth.user.id]
        );
        const accountId = rows[0]?.account_id;
        if (!accountId) {
          res.status(403).json({ error: "Account not resolved" });
          return;
        }

        const objectPath = buildMediaPath(
          accountId,
          req.file.originalname || "file"
        );
        const saved = saveStorageObject(
          bucket,
          objectPath,
          req.file.buffer,
          req.file.mimetype
        );

        res.status(201).json(saved);
      } catch (err) {
        console.error("[storage/upload] error:", err);
        res.status(500).json({ error: "Upload failed" });
      }
    }
  );

  router.delete("/object", async (req: Request, res: Response) => {
    try {
      const token = extractRequestToken(
        req.headers.authorization,
        req.headers.cookie
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const body = Buffer.isBuffer(req.body)
        ? (JSON.parse(req.body.toString("utf8") || "{}") as Record<
            string,
            unknown
          >)
        : ((req.body ?? {}) as Record<string, unknown>);

      const bucket = typeof body.bucket === "string" ? body.bucket : "";
      const objectPath = typeof body.path === "string" ? body.path : "";
      if (!isAllowedBucket(bucket) || !objectPath) {
        res.status(400).json({ error: "Invalid bucket or path" });
        return;
      }

      const { rows } = await getPool().query<{ account_id: string }>(
        `SELECT account_id FROM public.profiles WHERE user_id = $1 LIMIT 1`,
        [auth.user.id]
      );
      const accountId = rows[0]?.account_id;
      if (
        !accountId ||
        (!objectPath.startsWith(`account-${accountId}/`) &&
          !objectPath.startsWith(`${auth.user.id}/`))
      ) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      deleteStorageObjects(bucket, [objectPath]);
      res.json({ ok: true });
    } catch (err) {
      console.error("[storage/delete] error:", err);
      res.status(500).json({ error: "Delete failed" });
    }
  });

  router.get("/files/:bucket/{*objectPath}", (req: Request, res: Response) => {
    const bucket = String(req.params.bucket || "");
    const rawRest = req.params.objectPath;
    const objectPath = Array.isArray(rawRest)
      ? rawRest.join("/")
      : String(rawRest || "");

    const found = readStorageObject(bucket, objectPath);
    if (!found) {
      res.status(404).json({ error: "File not found" });
      return;
    }

    if (found.contentType) {
      res.setHeader("Content-Type", found.contentType);
    } else {
      const ext = path.extname(found.filePath).toLowerCase();
      const mimeMap: Record<string, string> = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".mp4": "video/mp4",
        ".webm": "video/webm",
        ".ogg": "audio/ogg",
        ".mp3": "audio/mpeg",
        ".pdf": "application/pdf",
      };
      if (mimeMap[ext]) res.setHeader("Content-Type", mimeMap[ext]);
    }
    res.setHeader("Cache-Control", "public, max-age=3600");
    fs.createReadStream(found.filePath).pipe(res);
  });

  return router;
}
