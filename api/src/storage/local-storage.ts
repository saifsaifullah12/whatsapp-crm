import fs from "node:fs";
import path from "node:path";

const ALLOWED_BUCKETS = new Set(["avatars", "chat-media", "flow-media"]);

export function getUploadsRoot(): string {
  return path.resolve(process.cwd(), "uploads");
}

export function isAllowedBucket(bucket: string): boolean {
  return ALLOWED_BUCKETS.has(bucket);
}

export function resolveSafeStoragePath(
  bucket: string,
  objectPath: string
): string | null {
  if (!isAllowedBucket(bucket)) return null;
  const cleaned = objectPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleaned || cleaned.includes("..")) return null;
  const bucketRoot = path.resolve(getUploadsRoot(), bucket);
  const fullPath = path.resolve(bucketRoot, cleaned);
  if (!fullPath.startsWith(bucketRoot + path.sep) && fullPath !== bucketRoot) {
    return null;
  }
  return fullPath;
}

export function saveStorageObject(
  bucket: string,
  objectPath: string,
  data: Buffer | Uint8Array,
  contentType?: string
): { publicUrl: string; path: string } {
  const fullPath = resolveSafeStoragePath(bucket, objectPath);
  if (!fullPath) {
    throw new Error(`Invalid storage path: ${bucket}/${objectPath}`);
  }
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, data);
  if (contentType) {
    fs.writeFileSync(`${fullPath}.meta.json`, JSON.stringify({ contentType }));
  }
  const normalizedPath = objectPath.replace(/\\/g, "/").replace(/^\/+/, "");
  return {
    publicUrl: getPublicStorageUrl(bucket, normalizedPath),
    path: normalizedPath,
  };
}

export function getPublicStorageUrl(bucket: string, objectPath: string): string {
  const normalizedPath = objectPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const base =
    (process.env.API_PUBLIC_URL || process.env.SITE_URL || "").trim().replace(/\/+$/, "");
  // Return a relative `/api/storage/files/...` URL by default so both Vite proxy
  // and production reverse proxies serve it; Meta media fetches that require an
  // absolute URL can prepend SITE_URL/API_PUBLIC_URL when needed.
  if (base && process.env.API_PUBLIC_URL) {
    return `${base}/api/storage/files/${bucket}/${normalizedPath}`;
  }
  return `/api/storage/files/${bucket}/${normalizedPath}`;
}

export function deleteStorageObjects(
  bucket: string,
  objectPaths: string[]
): void {
  for (const objectPath of objectPaths) {
    const fullPath = resolveSafeStoragePath(bucket, objectPath);
    if (!fullPath) continue;
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    const metaPath = `${fullPath}.meta.json`;
    if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath);
  }
}

export function readStorageObject(
  bucket: string,
  objectPath: string
): { filePath: string; contentType: string | null } | null {
  const fullPath = resolveSafeStoragePath(bucket, objectPath);
  if (!fullPath || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    return null;
  }
  let contentType: string | null = null;
  const metaPath = `${fullPath}.meta.json`;
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
        contentType?: string;
      };
      contentType = meta.contentType ?? null;
    } catch {
      // ignore
    }
  }
  return { filePath: fullPath, contentType };
}
