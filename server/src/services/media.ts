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
  },
) {
  const url = getStoragePublicUrl(env, obj.key, origin);
  const separator = url.includes("?") ? "&" : "?";
  const downloadUrl = `${url}${separator}download=1&name=${encodeURIComponent(obj.name)}`;
  return {
    key: obj.key,
    name: obj.name,
    url,
    downloadUrl,
    size: obj.size,
    contentType: obj.contentType,
    uploaded: obj.uploaded.toISOString(),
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

  // GET /media - List R2 staged media & Cobalt config status
  app.get(
    "/",
    adminOnly(async (c) => {
      const env = c.get("env");
      const serverConfig = c.get("serverConfig");
      const origin = new URL(c.req.url).origin;

      const pool = await loadParserPool(serverConfig);

      if (!env.R2_BUCKET) {
        return c.json({
          r2Configured: false,
          items: [],
          parserPool: serializeParserPool(pool),
        });
      }

      const listed = await env.R2_BUCKET.list({
        prefix: MEDIA_PREFIX,
        limit: 200,
        include: ["httpMetadata", "customMetadata"],
      });

      const items = listed.objects
        .slice()
        .sort((a, b) => b.uploaded.getTime() - a.uploaded.getTime())
        .map((obj) => {
          const fallbackName = obj.key.slice(MEDIA_PREFIX.length);
          const name = obj.customMetadata?.originalName || fallbackName;
          const contentType = inferContentType(name, obj.httpMetadata?.contentType);
          return buildMediaItem(env, origin, {
            key: obj.key,
            size: obj.size,
            uploaded: obj.uploaded,
            contentType,
            name,
          });
        });

      return c.json({
        r2Configured: true,
        items,
        parserPool: serializeParserPool(pool),
      });
    }, { message: "Permission denied", status: 403 }),
  );

  // POST /media/upload - Upload video/image/file to R2 media/ prefix
  app.post(
    "/upload",
    adminOnly(async (c) => {
      const env = c.get("env");
      if (!env.R2_BUCKET) {
        return c.text("R2_BUCKET is not configured", 500);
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

      await env.R2_BUCKET.put(key, file.stream(), {
        httpMetadata: { contentType },
        customMetadata: { originalName: displayName },
      });

      const origin = new URL(c.req.url).origin;
      return c.json(
        buildMediaItem(env, origin, {
          key,
          size: file.size,
          uploaded: new Date(),
          contentType,
          name: displayName,
        }),
      );
    }, { message: "Permission denied", status: 403 }),
  );

  // POST /media/import - Fetch a direct media URL and stage it into R2
  app.post(
    "/import",
    adminOnly(async (c) => {
      const env = c.get("env");
      if (!env.R2_BUCKET) {
        return c.text("R2_BUCKET is not configured", 500);
      }

      let payload: { url?: string; filename?: string };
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

      const buffer = await upstream.arrayBuffer();
      if (buffer.byteLength > MAX_MEDIA_BYTES) {
        return c.text("Remote file exceeds 80MB limit", 413);
      }

      await env.R2_BUCKET.put(key, buffer, {
        httpMetadata: { contentType },
        customMetadata: { originalName: displayName, sourceUrl: safeUrl.toString().slice(0, 500) },
      });

      const origin = new URL(c.req.url).origin;
      return c.json(
        buildMediaItem(env, origin, {
          key,
          size: buffer.byteLength,
          uploaded: new Date(),
          contentType,
          name: displayName,
        }),
      );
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

  // DELETE /media - Delete a staged R2 media object
  app.delete(
    "/",
    adminOnly(async (c) => {
      const env = c.get("env");
      if (!env.R2_BUCKET) {
        return c.text("R2_BUCKET is not configured", 500);
      }

      const key = c.req.query("key") || "";
      if (!isValidMediaKey(key)) {
        return c.text("Invalid media key", 400);
      }

      await env.R2_BUCKET.delete(key);
      return c.json({ success: true });
    }, { message: "Permission denied", status: 403 }),
  );

  return app;
}
