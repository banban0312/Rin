import { Hono } from "hono";
import type { Variables } from "../core/hono-types";
import { adminOnly } from "../core/route-boundaries";
import { getStoragePublicUrl } from "../utils/storage";
import {
  checkParserPoolHealth,
  cloneDefaultPool,
  isSafeHttpUrl,
  loadParserPool,
  mergeParserPoolUpdate,
  parseWithFailoverPool,
  saveParserPool,
  serializeParserPool,
  type ParserEndpointInput,
} from "./media-parser-pool";

export const MEDIA_PREFIX = "media/";
const MAX_MEDIA_BYTES = 80 * 1024 * 1024; // 80 MB
const PARSED_RETENTION_KEY = "media.parsed_retention_limit";
const MEDIA_PUBLIC_CONFIG_KEY = "media.public";
const DEFAULT_PARSED_RETENTION_LIMIT = 3;

async function getMediaIsPublic(clientConfig?: { getOrDefault?: (k: string, d: any) => Promise<any>; get?: (k: string) => Promise<any> }): Promise<boolean> {
  if (!clientConfig) return false;
  if (typeof clientConfig.getOrDefault === "function") {
    const val = await clientConfig.getOrDefault(MEDIA_PUBLIC_CONFIG_KEY, false);
    return val === true || val === "true";
  }
  if (typeof clientConfig.get === "function") {
    const val = await clientConfig.get(MEDIA_PUBLIC_CONFIG_KEY);
    return val === true || val === "true";
  }
  return false;
}

function resolveMediaBucket(env: Env): R2Bucket | undefined {
  return env.MEDIA_R2_BUCKET;
}

function getMediaExternalUrl(env: Env, key: string, origin: string): string {
  const host = env.MEDIA_PUBLIC_HOST?.trim().replace(/\/+$/, "");
  if (host) {
    const encodedKey = key
      .split("/")
      .filter(Boolean)
      .map((s) => encodeURIComponent(s))
      .join("/");
    return `${host}/${encodedKey}`;
  }
  return getStoragePublicUrl(env, key, origin);
}

function getSameOriginDownloadUrl(key: string, origin: string, name: string): string {
  const encodedKey = key
    .split("/")
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join("/");
  return `${origin.replace(/\/+$/, "")}/api/blob/${encodedKey}?download=1&name=${encodeURIComponent(name)}`;
}

async function getParsedRetentionLimit(serverConfig: { get(k: string): Promise<any> }): Promise<number> {
  const raw = await serverConfig.get(PARSED_RETENTION_KEY);
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_PARSED_RETENTION_LIMIT;
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0 || n > 100) {
    return DEFAULT_PARSED_RETENTION_LIMIT;
  }
  return n;
}

async function pruneOldParsedMedia(
  bucket: R2Bucket,
  newestKey: string,
  limit: number,
): Promise<string[]> {
  if (limit <= 0) return [];
  const listed = await bucket.list({
    prefix: MEDIA_PREFIX,
    limit: 200,
    include: ["customMetadata"],
  });
  const parsedObjects = listed.objects
    .filter((obj) => obj.customMetadata?.source === "parsed")
    .slice()
    .sort((a, b) => {
      if (a.key === newestKey) return -1;
      if (b.key === newestKey) return 1;
      return b.uploaded.getTime() - a.uploaded.getTime();
    });

  const toDelete = parsedObjects.slice(limit).map((obj) => obj.key);
  if (toDelete.length > 0) {
    await Promise.all(toDelete.map((k) => bucket.delete(k)));
  }
  return toDelete;
}

const EXT_TO_MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};

const MIME_TO_EXT: Record<string, string> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-matroska": "mkv",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
};

function isSafeExternalUrl(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return null;
  }
  return parsed;
}

function normalizeExtension(filename?: string, contentType?: string): string {
  if (filename) {
    const clean = filename.split("?")[0].split("#")[0];
    const dot = clean.lastIndexOf(".");
    if (dot > 0 && dot < clean.length - 1) {
      const ext = clean.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "");
      if (ext.length > 0 && ext.length <= 8) {
        return ext;
      }
    }
  }
  if (contentType) {
    const baseMime = contentType.split(";")[0].trim().toLowerCase();
    if (MIME_TO_EXT[baseMime]) {
      return MIME_TO_EXT[baseMime];
    }
  }
  return "mp4";
}

function inferContentType(filename?: string, providedType?: string): string {
  if (providedType && providedType !== "application/octet-stream") {
    return providedType.split(";")[0].trim();
  }
  const ext = normalizeExtension(filename);
  return EXT_TO_MIME[ext] || "application/octet-stream";
}

function sanitizeDisplayName(name: string, fallback: string): string {
  const cleaned = name.replace(/[\r\n\t/\\]/g, " ").trim().slice(0, 140);
  return cleaned || fallback;
}

function buildMediaItem(
  env: Env,
  origin: string,
  obj: {
    key: string;
    size: number;
    uploaded: Date;
    contentType: string;
    name: string;
    source?: "upload" | "parsed" | "direct";
  },
) {
  const url = getMediaExternalUrl(env, obj.key, origin);
  const downloadUrl = getSameOriginDownloadUrl(obj.key, origin, obj.name);
  return {
    key: obj.key,
    name: obj.name,
    url,
    downloadUrl,
    size: obj.size,
    contentType: obj.contentType,
    uploaded: obj.uploaded.toISOString(),
    source: obj.source,
  };
}

function isValidMediaKey(key: string): boolean {
  if (!key.startsWith(MEDIA_PREFIX)) return false;
  if (key.length <= MEDIA_PREFIX.length) return false;
  if (key.includes("..") || key.includes("\\")) return false;
  return true;
}

export function MediaService(): Hono<{
  Bindings: Env;
  Variables: Variables;
}> {
  const app = new Hono<{
    Bindings: Env;
    Variables: Variables;
  }>();

  // GET /media - List R2 staged media (public read-only when media.public=true, otherwise admin-only)
  app.get("/", async (c) => {
    const env = c.get("env");
    const admin = Boolean(c.get("admin"));
    const clientConfig = c.get("clientConfig");
    const serverConfig = c.get("serverConfig");
    const origin = new URL(c.req.url).origin;

    const isPublic = await getMediaIsPublic(clientConfig);
    if (!admin && !isPublic) {
      return c.text("Permission denied", 403);
    }

    const bucket = resolveMediaBucket(env);
    let items: ReturnType<typeof buildMediaItem>[] = [];

    if (bucket) {
      const listed = await bucket.list({
        prefix: MEDIA_PREFIX,
        limit: 200,
        include: ["httpMetadata", "customMetadata"],
      });

      items = listed.objects
        .slice()
        .sort((a, b) => b.uploaded.getTime() - a.uploaded.getTime())
        .map((obj) => {
          const fallbackName = obj.key.slice(MEDIA_PREFIX.length);
          const name = obj.customMetadata?.originalName || fallbackName;
          const contentType = inferContentType(name, obj.httpMetadata?.contentType);
          const rawSource = obj.customMetadata?.source;
          const source =
            rawSource === "parsed" || rawSource === "direct" || rawSource === "upload"
              ? rawSource
              : undefined;
          return buildMediaItem(env, origin, {
            key: obj.key,
            size: obj.size,
            uploaded: obj.uploaded,
            contentType,
            name,
            source,
          });
        });
    }

    if (!admin) {
      return c.json({
        r2Configured: Boolean(bucket),
        dedicatedBucket: Boolean(env.MEDIA_R2_BUCKET),
        isPublic: true,
        items,
      });
    }

    const [pool, parsedRetentionLimit] = await Promise.all([
      loadParserPool(serverConfig),
      getParsedRetentionLimit(serverConfig),
    ]);

    return c.json({
      r2Configured: Boolean(bucket),
      dedicatedBucket: Boolean(env.MEDIA_R2_BUCKET),
      isPublic,
      items,
      parserPool: serializeParserPool(pool),
      settings: { parsedRetentionLimit },
    });
  });

  // POST /media/visibility - Toggle media library public/admin-only visibility
  app.post(
    "/visibility",
    adminOnly(async (c) => {
      const clientConfig = c.get("clientConfig");
      let payload: { isPublic?: boolean };
      try {
        payload = await c.req.json();
      } catch {
        return c.text("Invalid JSON body", 400);
      }

      const isPublic = Boolean(payload.isPublic);
      await clientConfig.set(MEDIA_PUBLIC_CONFIG_KEY, isPublic);
      return c.json({ isPublic });
    }, { message: "Permission denied", status: 403 }),
  );

  // POST /media/upload - Upload video/image/file to R2 media/ prefix
  app.post(
    "/upload",
    adminOnly(async (c) => {
      const env = c.get("env");
      const bucket = resolveMediaBucket(env);
      if (!bucket) {
        return c.text("R2 bucket is not configured", 500);
      }

      const body = await c.req.parseBody();
      const file = body.file;
      if (!(file instanceof File)) {
        return c.text("No file uploaded", 400);
      }

      if (file.size > MAX_MEDIA_BYTES) {
        return c.text("File exceeds 80MB limit", 413);
      }

      const customName = typeof body.name === "string" && body.name.trim() ? body.name.trim() : file.name;
      const ext = normalizeExtension(customName || file.name, file.type);
      const key = `${MEDIA_PREFIX}${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
      const displayName = sanitizeDisplayName(customName || file.name || key.slice(MEDIA_PREFIX.length), key.slice(MEDIA_PREFIX.length));
      const contentType = inferContentType(displayName, file.type);

      await bucket.put(key, file.stream(), {
        httpMetadata: { contentType },
        customMetadata: { originalName: displayName, source: "upload" },
      });

      const origin = new URL(c.req.url).origin;
      return c.json(
        buildMediaItem(env, origin, {
          key,
          size: file.size,
          uploaded: new Date(),
          contentType,
          name: displayName,
          source: "upload",
        }),
      );
    }, { message: "Permission denied", status: 403 }),
  );

  // POST /media/import - Fetch a direct media URL and stage it into R2
  app.post(
    "/import",
    adminOnly(async (c) => {
      const env = c.get("env");
      const serverConfig = c.get("serverConfig");
      const bucket = resolveMediaBucket(env);
      if (!bucket) {
        return c.text("R2 bucket is not configured", 500);
      }

      let payload: { url?: string; filename?: string; source?: "parsed" | "direct" };
      try {
        payload = await c.req.json();
      } catch {
        return c.text("Invalid JSON body", 400);
      }

      const rawUrl = typeof payload.url === "string" ? payload.url.trim() : "";
      const safeUrl = isSafeExternalUrl(rawUrl);
      if (!safeUrl) {
        return c.text("Invalid or disallowed URL", 400);
      }

      const upstream = await fetch(safeUrl.toString(), {
        method: "GET",
        redirect: "follow",
        headers: {
          "User-Agent": "Rin-Media-Fetcher/1.0",
        },
      });

      if (!upstream.ok || !upstream.body) {
        return c.text(`Failed to fetch remote media: ${upstream.status} ${upstream.statusText}`, 502);
      }

      const contentLengthHeader = upstream.headers.get("content-length");
      const declaredSize = contentLengthHeader ? Number(contentLengthHeader) : 0;
      if (declaredSize > MAX_MEDIA_BYTES) {
        return c.text("Remote file exceeds 80MB limit", 413);
      }

      const urlPathName = decodeURIComponent(safeUrl.pathname.split("/").pop() || "");
      const rawContentType = upstream.headers.get("content-type") || undefined;
      const ext = normalizeExtension(payload.filename || urlPathName, rawContentType);
      const key = `${MEDIA_PREFIX}${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
      const fallbackName = `media-${Date.now()}.${ext}`;
      const displayName = sanitizeDisplayName(payload.filename || urlPathName || fallbackName, fallbackName);
      const contentType = inferContentType(displayName, rawContentType);
      const source = payload.source === "parsed" ? "parsed" : "direct";

      const buffer = await upstream.arrayBuffer();
      if (buffer.byteLength > MAX_MEDIA_BYTES) {
        return c.text("Remote file exceeds 80MB limit", 413);
      }

      await bucket.put(key, buffer, {
        httpMetadata: { contentType },
        customMetadata: {
          originalName: displayName,
          source,
          sourceUrl: safeUrl.toString().slice(0, 500),
        },
      });

      let prunedKeys: string[] = [];
      if (source === "parsed") {
        const retentionLimit = await getParsedRetentionLimit(serverConfig);
        prunedKeys = await pruneOldParsedMedia(bucket, key, retentionLimit);
      }

      const origin = new URL(c.req.url).origin;
      return c.json({
        ...buildMediaItem(env, origin, {
          key,
          size: buffer.byteLength,
          uploaded: new Date(),
          contentType,
          name: displayName,
          source,
        }),
        prunedKeys,
      });
    }, { message: "Permission denied", status: 403 }),
  );

  // POST /media/parse - Parse a platform URL via backup pool with automatic failover
  app.post(
    "/parse",
    adminOnly(async (c) => {
      const serverConfig = c.get("serverConfig");
      let payload: { url?: string; videoQuality?: string; downloadMode?: "auto" | "audio" | "mute" };
      try {
        payload = await c.req.json();
      } catch {
        return c.text("Invalid JSON body", 400);
      }

      const targetUrl = typeof payload.url === "string" ? payload.url.trim() : "";
      if (!isSafeHttpUrl(targetUrl)) {
        return c.text("Invalid URL", 400);
      }

      try {
        const result = await parseWithFailoverPool(serverConfig, targetUrl, {
          videoQuality: payload.videoQuality,
          downloadMode: payload.downloadMode,
        });
        return c.json(result);
      } catch (err: any) {
        const message = err?.message || "Parse failed";
        const status = message.includes("No enabled parser endpoints") ? 400 : 502;
        return c.text(message, status);
      }
    }, { message: "Permission denied", status: 403 }),
  );

  // POST /media/pool - Save updated parser backup pool
  app.post(
    "/pool",
    adminOnly(async (c) => {
      const serverConfig = c.get("serverConfig");
      let payload: { endpoints?: ParserEndpointInput[] };
      try {
        payload = await c.req.json();
      } catch {
        return c.text("Invalid JSON body", 400);
      }

      if (!Array.isArray(payload.endpoints)) {
        return c.text("endpoints array is required", 400);
      }

      try {
        const existing = await loadParserPool(serverConfig);
        const merged = mergeParserPoolUpdate(existing, payload.endpoints);
        await saveParserPool(serverConfig, merged);
        return c.json(serializeParserPool(merged));
      } catch (err: any) {
        return c.text(err?.message || "Failed to update parser pool", 400);
      }
    }, { message: "Permission denied", status: 403 }),
  );

  // POST /media/pool/health - Probe all enabled endpoints in parallel
  app.post(
    "/pool/health",
    adminOnly(async (c) => {
      const serverConfig = c.get("serverConfig");
      const checked = await checkParserPoolHealth(serverConfig);
      return c.json(serializeParserPool(checked));
    }, { message: "Permission denied", status: 403 }),
  );

  // POST /media/pool/reset - Restore built-in free community pool
  app.post(
    "/pool/reset",
    adminOnly(async (c) => {
      const serverConfig = c.get("serverConfig");
      const defaults = cloneDefaultPool();
      await saveParserPool(serverConfig, defaults);
      return c.json(serializeParserPool(defaults));
    }, { message: "Permission denied", status: 403 }),
  );

  // POST /media/settings - Update parsed video retention limit
  app.post(
    "/settings",
    adminOnly(async (c) => {
      const serverConfig = c.get("serverConfig");
      let payload: { parsedRetentionLimit?: number };
      try {
        payload = await c.req.json();
      } catch {
        return c.text("Invalid JSON body", 400);
      }

      const limit = Number(payload.parsedRetentionLimit);
      if (!Number.isSafeInteger(limit) || limit < 0 || limit > 100) {
        return c.text("parsedRetentionLimit must be an integer between 0 and 100", 400);
      }

      await serverConfig.set(PARSED_RETENTION_KEY, String(limit));
      return c.json({ parsedRetentionLimit: limit });
    }, { message: "Permission denied", status: 403 }),
  );

  // DELETE /media - Delete a staged R2 media object
  app.delete(
    "/",
    adminOnly(async (c) => {
      const env = c.get("env");
      const bucket = resolveMediaBucket(env);
      if (!bucket) {
        return c.text("R2 bucket is not configured", 500);
      }

      const key = c.req.query("key") || "";
      if (!isValidMediaKey(key)) {
        return c.text("Invalid media key", 400);
      }

      await bucket.delete(key);
      return c.json({ success: true });
    }, { message: "Permission denied", status: 403 }),
  );

  return app;
}
