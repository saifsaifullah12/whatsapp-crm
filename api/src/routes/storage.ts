import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { authenticateToken, extractRequestToken } from "@/auth/request-auth";
import { getPool } from "@/db/pool";
import { buildMediaPath, MEDIA_MAX_BYTES } from "@/lib/storage/upload-media";
import {
  deleteStorageObjects,
  getPublicStorageUrl,
  isAllowedBucket,
  readStorageObject,
  saveStorageObject,
} from "@/storage/local-storage";

type R2BucketLike = {
  put: (
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } }
  ) => Promise<unknown>;
  get: (
    key: string
  ) => Promise<{
    body: ReadableStream | null;
    httpMetadata?: { contentType?: string };
  } | null>;
  delete: (keys: string | string[]) => Promise<void>;
};

type StorageEnv = {
  Bindings?: {
    MEDIA_BUCKET?: R2BucketLike;
  };
};

const MIME_MAP: Record<string, string> = {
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

export function createStorageRouter(): Hono<StorageEnv> {
  const router = new Hono<StorageEnv>();

  router.post("/upload", async (c) => {
    try {
      const token = extractRequestToken(
        c.req.header("authorization"),
        c.req.header("cookie")
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        return c.json({ error: "Unauthorized" }, 401);
      }

      const body = await c.req.parseBody();
      const bucket =
        c.req.query("bucket") ||
        (typeof body.bucket === "string" ? body.bucket : "");

      if (!isAllowedBucket(bucket)) {
        return c.json({ error: "Invalid storage bucket" }, 400);
      }

      const file = body.file;
      if (!file || typeof file === "string") {
        return c.json({ error: "No file uploaded" }, 400);
      }

      if (file.size > MEDIA_MAX_BYTES) {
        return c.json({ error: "File exceeds maximum allowed size" }, 413);
      }

      const { rows } = await getPool().query<{ account_id: string }>(
        `SELECT account_id FROM public.profiles WHERE user_id = $1 LIMIT 1`,
        [auth.user.id]
      );
      const accountId = rows[0]?.account_id;
      if (!accountId) {
        return c.json({ error: "Account not resolved" }, 403);
      }

      const objectPath = buildMediaPath(accountId, file.name || "file");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const contentType = file.type || undefined;

      const r2 = c.env?.MEDIA_BUCKET;
      if (r2) {
        await r2.put(`${bucket}/${objectPath}`, bytes, {
          httpMetadata: contentType ? { contentType } : undefined,
        });
        return c.json(
          {
            publicUrl: getPublicStorageUrl(bucket, objectPath),
            path: objectPath,
          },
          201
        );
      }

      const saved = saveStorageObject(bucket, objectPath, bytes, contentType);
      return c.json(saved, 201);
    } catch (err) {
      console.error("[storage/upload] error:", err);
      return c.json({ error: "Upload failed" }, 500);
    }
  });

  router.delete("/object", async (c) => {
    try {
      const token = extractRequestToken(
        c.req.header("authorization"),
        c.req.header("cookie")
      );
      const auth = await authenticateToken(token);
      if (!auth) {
        return c.json({ error: "Unauthorized" }, 401);
      }

      const body = (await c.req.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const bucket = typeof body.bucket === "string" ? body.bucket : "";
      const objectPath = typeof body.path === "string" ? body.path : "";
      if (!isAllowedBucket(bucket) || !objectPath) {
        return c.json({ error: "Invalid bucket or path" }, 400);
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
        return c.json({ error: "Forbidden" }, 403);
      }

      const r2 = c.env?.MEDIA_BUCKET;
      if (r2) {
        const cleaned = objectPath.replace(/\\/g, "/").replace(/^\/+/, "");
        await r2.delete(`${bucket}/${cleaned}`);
        return c.json({ ok: true });
      }

      deleteStorageObjects(bucket, [objectPath]);
      return c.json({ ok: true });
    } catch (err) {
      console.error("[storage/delete] error:", err);
      return c.json({ error: "Delete failed" }, 500);
    }
  });

  router.get("/files/:bucket/*", async (c) => {
    const bucket = c.req.param("bucket") || "";
    const prefix = `/api/storage/files/${bucket}/`;
    const reqPath = c.req.path;
    const objectPath = reqPath.startsWith(prefix)
      ? decodeURIComponent(reqPath.slice(prefix.length))
      : "";

    if (!isAllowedBucket(bucket) || !objectPath || objectPath.includes("..")) {
      return c.json({ error: "File not found" }, 404);
    }

    const r2 = c.env?.MEDIA_BUCKET;
    if (r2) {
      const obj = await r2.get(`${bucket}/${objectPath}`);
      if (!obj || !obj.body) {
        return c.json({ error: "File not found" }, 404);
      }
      const headers = new Headers({
        "Cache-Control": "public, max-age=3600",
      });
      const ext = path.extname(objectPath).toLowerCase();
      const ct = obj.httpMetadata?.contentType ?? MIME_MAP[ext];
      if (ct) headers.set("Content-Type", ct);
      return new Response(obj.body, { status: 200, headers });
    }

    const found = readStorageObject(bucket, objectPath);
    if (!found) {
      return c.json({ error: "File not found" }, 404);
    }

    const headers = new Headers({
      "Cache-Control": "public, max-age=3600",
    });
    const ext = path.extname(found.filePath).toLowerCase();
    const ct = found.contentType ?? MIME_MAP[ext];
    if (ct) headers.set("Content-Type", ct);

    const data = fs.readFileSync(found.filePath);
    return new Response(data, { status: 200, headers });
  });

  return router;
}
