import { path_join } from "./path";
import { buildS3ObjectUrl, createS3Client, putObject as putS3Object } from "./s3";

type StorageTarget =
  | {
      type: "r2";
      bucket: R2Bucket;
      folder: string;
      publicBaseUrl: string;
    }
  | {
      type: "s3";
      env: Env;
      folder: string;
      publicBaseUrl: string;
    };

function trimTrailingSlash(value: string) {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

export function resolveStorageTarget(env: Env): StorageTarget {
  const folder = env.S3_FOLDER || "";
  const publicBaseUrl = trimTrailingSlash(env.S3_ACCESS_HOST || env.S3_ENDPOINT || "");

  if (env.R2_BUCKET) {
    return {
      type: "r2",
      bucket: env.R2_BUCKET,
      folder,
      publicBaseUrl,
    };
  }

  if (!env.S3_ENDPOINT) {
    throw new Error("S3_ENDPOINT is not defined");
  }
  if (!env.S3_ACCESS_KEY_ID) {
    throw new Error("S3_ACCESS_KEY_ID is not defined");
  }
  if (!env.S3_SECRET_ACCESS_KEY) {
    throw new Error("S3_SECRET_ACCESS_KEY is not defined");
  }
  if (!env.S3_BUCKET) {
    throw new Error("S3_BUCKET is not defined");
  }

  return {
    type: "s3",
    env,
    folder,
    publicBaseUrl,
  };
}

function encodeStorageKey(key: string) {
  return key
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function buildBlobUrl(storageKey: string, baseUrl?: string) {
  const encodedKey = encodeStorageKey(storageKey);
  const path = `/api/blob/${encodedKey}`;

  if (!baseUrl) {
    return path;
  }

  return `${trimTrailingSlash(baseUrl)}${path}`;
}

function createStorageResponse(
  object: R2ObjectBody | R2Object,
  body?: BodyInit | null,
  options?: {
    status?: number;
    contentRange?: string;
    contentLength?: number;
  },
) {
  const headers = new Headers();
  object.writeHttpMetadata(headers);

  if (object.httpEtag) {
    headers.set("ETag", object.httpEtag);
  }

  headers.set("Accept-Ranges", "bytes");

  if (options?.contentRange) {
    headers.set("Content-Range", options.contentRange);
  }

  if (typeof options?.contentLength === "number") {
    headers.set("Content-Length", String(options.contentLength));
  } else if (!headers.has("Content-Length")) {
    headers.set("Content-Length", String(object.size));
  }

  if (!headers.has("Last-Modified")) {
    headers.set("Last-Modified", object.uploaded.toUTCString());
  }

  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  }

  if (!headers.has("Access-Control-Allow-Origin")) {
    headers.set("Access-Control-Allow-Origin", "*");
  }

  return new Response(body ?? null, {
    status: options?.status ?? 200,
    headers,
  });
}

export type ParsedByteRange =
  | { kind: "range"; start: number; end: number }
  | { kind: "invalid" };

export function parseByteRange(rangeHeader: string, totalSize: number): ParsedByteRange {
  if (totalSize <= 0) {
    return { kind: "invalid" };
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    return { kind: "invalid" };
  }
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) {
    return { kind: "invalid" };
  }

  let start: number;
  let end: number;

  if (!startStr) {
    const suffixLength = Number(endStr);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { kind: "invalid" };
    }
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr ? Number(endStr) : totalSize - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0) {
      return { kind: "invalid" };
    }
    if (start >= totalSize) {
      return { kind: "invalid" };
    }
    end = Math.min(end, totalSize - 1);
    if (end < start) {
      return { kind: "invalid" };
    }
  }

  return { kind: "range", start, end };
}

function resolveR2BucketForKey(env: Env, storageKey: string): R2Bucket | undefined {
  if (storageKey.startsWith("media/") && env.MEDIA_R2_BUCKET) {
    return env.MEDIA_R2_BUCKET;
  }
  return env.R2_BUCKET;
}

export async function getStorageObject(
  env: Env,
  storageKey: string,
  rangeHeader?: string | null,
): Promise<Response | null> {
  const bucket = resolveR2BucketForKey(env, storageKey);
  if (bucket) {
    if (rangeHeader) {
      const head = await bucket.head(storageKey);
      if (!head) {
        return null;
      }
      const parsed = parseByteRange(rangeHeader, head.size);
      if (parsed.kind === "invalid") {
        return new Response("Range Not Satisfiable", {
          status: 416,
          headers: {
            "Content-Range": `bytes */${head.size}`,
            "Accept-Ranges": "bytes",
          },
        });
      }
      const length = parsed.end - parsed.start + 1;
      const rangedObject = await bucket.get(storageKey, {
        range: { offset: parsed.start, length },
      });
      if (!rangedObject) {
        return null;
      }
      return createStorageResponse(rangedObject, rangedObject.body, {
        status: 206,
        contentRange: `bytes ${parsed.start}-${parsed.end}/${head.size}`,
        contentLength: length,
      });
    }

    const object = await bucket.get(storageKey);
    if (!object) {
      return null;
    }
    return createStorageResponse(object, object.body);
  }

  const client = createS3Client(env);
  const fetchHeaders: Record<string, string> = {};
  if (rangeHeader) {
    fetchHeaders.Range = rangeHeader;
  }
  const response = await client.fetch(buildS3ObjectUrl(env, storageKey), {
    method: "GET",
    headers: fetchHeaders,
  });

  if (response.status === 404) {
    return null;
  }

  if (!response.ok && response.status !== 206) {
    throw new Error(`Failed to fetch storage object: ${response.status} ${response.statusText}`);
  }

  return response;
}

export async function headStorageObject(env: Env, storageKey: string): Promise<Response | null> {
  const bucket = resolveR2BucketForKey(env, storageKey);
  if (bucket) {
    const object = await bucket.head(storageKey);
    if (!object) {
      return null;
    }
    return createStorageResponse(object);
  }

  const client = createS3Client(env);
  const response = await client.fetch(buildS3ObjectUrl(env, storageKey), {
    method: "HEAD",
  });

  if (response.status === 404) {
    return null;
  }

  if (!response.ok) {
    throw new Error(`Failed to inspect storage object: ${response.status} ${response.statusText}`);
  }

  return response;
}

export function getStoragePublicUrl(env: Env, storageKey: string, baseUrl?: string) {
  if (env.S3_ACCESS_HOST) {
    return `${trimTrailingSlash(env.S3_ACCESS_HOST)}/${storageKey}`;
  }

  return buildBlobUrl(storageKey, baseUrl);
}

export async function putStorageObject(
  env: Env,
  key: string,
  body: Blob | ArrayBuffer | Uint8Array | string,
  contentType?: string,
  baseUrl?: string,
) {
  const target = resolveStorageTarget(env);
  const storageKey = path_join(target.folder, key);

  return putStorageObjectAtKey(env, storageKey, body, contentType, baseUrl);
}

export async function putStorageObjectAtKey(
  env: Env,
  storageKey: string,
  body: Blob | ArrayBuffer | Uint8Array | string,
  contentType?: string,
  baseUrl?: string,
) {
  if (env.R2_BUCKET) {
    await env.R2_BUCKET.put(storageKey, body, {
      httpMetadata: contentType ? { contentType } : undefined,
    });
  } else {
    const client = createS3Client(env);
    await putS3Object(client, env, storageKey, body, contentType);
  }

  return {
    key: storageKey,
    url: getStoragePublicUrl(env, storageKey, baseUrl),
  };
}
