import { describe, expect, it, beforeEach } from "bun:test";
import { Hono } from "hono";
import { MediaService } from "../media";
import { PARSE_TIMEOUT_MS, parseWithFailoverPool, saveParserPool } from "../media-parser-pool";
import { parseByteRange } from "../../utils/storage";
import type { Variables } from "../../core/hono-types";

function createMockR2Bucket() {
  const store = new Map<
    string,
    {
      data: Uint8Array;
      httpMetadata?: { contentType?: string };
      customMetadata?: Record<string, string>;
      uploaded: Date;
    }
  >();

  return {
    store,
    async put(key: string, value: any, options?: any) {
      let bytes: Uint8Array;
      if (value instanceof Uint8Array) {
        bytes = value;
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value);
      } else if (value && typeof value.getReader === "function") {
        const reader = value.getReader();
        const chunks: Uint8Array[] = [];
        while (true) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          chunks.push(chunk);
        }
        const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          bytes.set(c, offset);
          offset += c.byteLength;
        }
      } else {
        bytes = new TextEncoder().encode(String(value ?? ""));
      }
      store.set(key, {
        data: bytes,
        httpMetadata: options?.httpMetadata,
        customMetadata: options?.customMetadata,
        uploaded: new Date(),
      });
      return { key, size: bytes.byteLength };
    },
    async list(options?: { prefix?: string }) {
      const prefix = options?.prefix || "";
      const objects = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, v]) => ({
          key,
          size: v.data.byteLength,
          uploaded: v.uploaded,
          httpMetadata: v.httpMetadata,
          customMetadata: v.customMetadata,
        }));
      return { objects, truncated: false };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

function createTestApp(isAdmin: boolean) {
  const bucket = createMockR2Bucket();
  const configMap = new Map<string, any>();
  const clientConfigMap = new Map<string, any>();
  const serverConfig = {
    async get(key: string) {
      const raw = configMap.get(key);
      if (typeof raw !== "string") return raw;
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    },
    async set(key: string, value: any) {
      configMap.set(key, typeof value === "string" ? value : JSON.stringify(value));
    },
  };
  const clientConfig = {
    async get(key: string) {
      return clientConfigMap.get(key);
    },
    async getOrDefault(key: string, fallback: any) {
      return clientConfigMap.has(key) ? clientConfigMap.get(key) : fallback;
    },
    async set(key: string, value: any) {
      clientConfigMap.set(key, value);
    },
  };
  const env = {
    MEDIA_R2_BUCKET: bucket,
  } as unknown as Env;

  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use("*", async (c, next) => {
    c.set("env", env);
    c.set("admin", isAdmin);
    c.set("uid", isAdmin ? 1 : undefined);
    c.set("serverConfig", serverConfig as any);
    c.set("clientConfig", clientConfig as any);
    await next();
  });
  app.route("/media", MediaService());
  return { app, bucket, configMap, clientConfigMap, env };
}

describe("parseByteRange", () => {
  it("parses standard start-end range", () => {
    expect(parseByteRange("bytes=0-99", 500)).toEqual({ kind: "range", start: 0, end: 99 });
  });

  it("parses open-ended range", () => {
    expect(parseByteRange("bytes=100-", 500)).toEqual({ kind: "range", start: 100, end: 499 });
  });

  it("parses suffix range", () => {
    expect(parseByteRange("bytes=-50", 500)).toEqual({ kind: "range", start: 450, end: 499 });
  });

  it("rejects out-of-bounds range", () => {
    expect(parseByteRange("bytes=500-600", 500)).toEqual({ kind: "invalid" });
  });
});

describe("MediaService", () => {
  let adminCtx: ReturnType<typeof createTestApp>;

  beforeEach(() => {
    adminCtx = createTestApp(true);
  });

  it("rejects non-admin access to all media endpoints", async () => {
    const { app, env } = createTestApp(false);
    const listRes = await app.request("/media", { method: "GET" }, env);
    expect(listRes.status).toBe(403);

    const delRes = await app.request("/media?key=media/test.mp4", { method: "DELETE" }, env);
    expect(delRes.status).toBe(403);
  });

  it("uploads, lists, and deletes media in R2 media/ prefix", async () => {
    const { app, env } = adminCtx;
    const form = new FormData();
    form.append("file", new File([new Uint8Array([1, 2, 3, 4])], "clip.mp4", { type: "video/mp4" }));

    const uploadRes = await app.request("/media/upload", { method: "POST", body: form }, env);
    expect(uploadRes.status).toBe(200);
    const uploaded = (await uploadRes.json()) as any;
    expect(uploaded.key.startsWith("media/")).toBe(true);
    expect(uploaded.name).toBe("clip.mp4");
    expect(uploaded.url).toContain("/api/blob/media/");
    expect(uploaded.downloadUrl).toContain("download=1");

    const listRes = await app.request("/media", { method: "GET" }, env);
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as any;
    expect(listed.r2Configured).toBe(true);
    expect(listed.items.length).toBe(1);
    expect(listed.items[0].key).toBe(uploaded.key);

    const delRes = await app.request(`/media?key=${encodeURIComponent(uploaded.key)}`, { method: "DELETE" }, env);
    expect(delRes.status).toBe(200);

    const listAfter = await app.request("/media", { method: "GET" }, env);
    const afterData = (await listAfter.json()) as any;
    expect(afterData.items.length).toBe(0);
  });

  it("blocks deleting keys outside media/ prefix", async () => {
    const { app, env } = adminCtx;
    const res = await app.request("/media?key=images/secret.png", { method: "DELETE" }, env);
    expect(res.status).toBe(400);
  });

  it("blocks private/loopback URLs on import", async () => {
    const { app, env } = adminCtx;
    const res = await app.request(
      "/media/import",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "http://127.0.0.1:8080/video.mp4" }),
      },
      env,
    );
    expect(res.status).toBe(400);
  });

  it("manages backup pool endpoints and restores default free pool", async () => {
    const { app, env } = adminCtx;
    const initialRes = await app.request("/media", { method: "GET" }, env);
    expect(initialRes.status).toBe(200);
    const initial = (await initialRes.json()) as any;
    expect(initial.parserPool.endpoints.length).toBeGreaterThanOrEqual(4);
    expect(initial.parserPool.enabledCount).toBeGreaterThanOrEqual(4);

    const updateRes = await app.request(
      "/media/pool",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoints: [
            {
              url: "https://my-cobalt.example.com",
              label: "Self-hosted",
              apiKey: "secret-key",
              enabled: true,
            },
          ],
        }),
      },
      env,
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as any;
    expect(updated.endpoints.length).toBe(1);
    expect(updated.endpoints[0].label).toBe("Self-hosted");
    expect(updated.endpoints[0].hasApiKey).toBe(true);

    const resetRes = await app.request("/media/pool/reset", { method: "POST" }, env);
    expect(resetRes.status).toBe(200);
    const reset = (await resetRes.json()) as any;
    expect(reset.endpoints.length).toBeGreaterThanOrEqual(4);
  });

  it("automatically fails over to next healthy endpoint and cools down failed endpoint", async () => {
    const configMap = new Map<string, string>();
    const serverConfig = {
      async get(key: string) {
        return configMap.get(key);
      },
      async set(key: string, value: string) {
        configMap.set(key, value);
      },
    };

    await saveParserPool(serverConfig, [
      { id: "n1", label: "Node 1", url: "https://node1.example.com", enabled: true },
      { id: "n2", label: "Node 2", url: "https://node2.example.com", enabled: true },
    ]);

    const calledUrls: string[] = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      calledUrls.push(url);
      if (url === "https://node1.example.com") {
        return new Response(JSON.stringify({ status: "error", error: { code: "rate_limit" } }), { status: 429 });
      }
      return new Response(
        JSON.stringify({
          status: "tunnel",
          url: "https://cdn.example.com/video.mp4",
          filename: "demo.mp4",
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    // First call: tries Node 1 (fails & enters cooldown), automatically switches to Node 2 (succeeds)
    const t0 = 1_700_000_000_000;
    const first = await parseWithFailoverPool(serverConfig, "https://www.youtube.com/watch?v=dQw4w9WgXcQ", {
      fetcher: mockFetch,
      now: t0,
    });
    expect(first.usedEndpoint.id).toBe("n2");
    expect(first.triedCount).toBe(2);
    expect(first.items[0].url).toBe("https://cdn.example.com/video.mp4");
    expect(calledUrls).toEqual(["https://node1.example.com", "https://node2.example.com"]);

    // Second call 10s later: Node 1 is in cooldown, so Node 2 is tried directly first!
    calledUrls.length = 0;
    const second = await parseWithFailoverPool(serverConfig, "https://www.youtube.com/watch?v=dQw4w9WgXcQ", {
      fetcher: mockFetch,
      now: t0 + 10_000,
    });
    expect(second.usedEndpoint.id).toBe("n2");
    expect(second.triedCount).toBe(1);
    expect(calledUrls).toEqual(["https://node2.example.com"]);
  });

  it("uses dedicated MEDIA_R2_BUCKET and MEDIA_PUBLIC_HOST when configured", async () => {
    const blogBucket = createMockR2Bucket();
    const mediaBucket = createMockR2Bucket();
    const configMap = new Map<string, string>();
    const env = {
      R2_BUCKET: blogBucket,
      MEDIA_R2_BUCKET: mediaBucket,
      MEDIA_PUBLIC_HOST: "https://pub-demo.r2.dev/",
    } as unknown as Env;

    const app = new Hono<{ Bindings: Env; Variables: Variables }>();
    app.use("*", async (c, next) => {
      c.set("env", env);
      c.set("admin", true);
      c.set("uid", 1);
      c.set("serverConfig", {
        async get(k: string) {
          return configMap.get(k);
        },
        async set(k: string, v: string) {
          configMap.set(k, v);
        },
      } as any);
      await next();
    });
    app.route("/media", MediaService());

    const form = new FormData();
    form.append("file", new File([new Uint8Array([9, 8, 7])], "private.mp4", { type: "video/mp4" }));
    const uploadRes = await app.request("/media/upload", { method: "POST", body: form }, env);
    expect(uploadRes.status).toBe(200);
    const uploaded = (await uploadRes.json()) as any;
    expect(uploaded.url.startsWith("https://pub-demo.r2.dev/media/")).toBe(true);
    expect(uploaded.downloadUrl).toContain("/api/blob/media/");
    expect(mediaBucket.store.size).toBe(1);
    expect(blogBucket.store.size).toBe(0);

    const listRes = await app.request("/media", { method: "GET" }, env);
    const listData = (await listRes.json()) as any;
    expect(listData.dedicatedBucket).toBe(true);
    expect(listData.settings.parsedRetentionLimit).toBe(3);
  });

  it("updates parsed retention limit via /media/settings", async () => {
    const { app, env } = adminCtx;
    const res = await app.request(
      "/media/settings",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parsedRetentionLimit: 5 }),
      },
      env,
    );
    expect(res.status).toBe(200);
    expect((await res.json()) as any).toEqual({ parsedRetentionLimit: 5 });

    const listRes = await app.request("/media", { method: "GET" }, env);
    const listData = (await listRes.json()) as any;
    expect(listData.settings.parsedRetentionLimit).toBe(5);
  });

  it("never falls back to blog R2_BUCKET when MEDIA_R2_BUCKET is unbound", async () => {
    const blogBucket = createMockR2Bucket();
    const configMap = new Map<string, string>();
    const env = {
      R2_BUCKET: blogBucket,
    } as unknown as Env;

    const app = new Hono<{ Bindings: Env; Variables: Variables }>();
    app.use("*", async (c, next) => {
      c.set("env", env);
      c.set("admin", true);
      c.set("uid", 1);
      c.set("serverConfig", {
        async get(k: string) {
          return configMap.get(k);
        },
        async set(k: string, v: string) {
          configMap.set(k, v);
        },
      } as any);
      await next();
    });
    app.route("/media", MediaService());

    const listRes = await app.request("/media", { method: "GET" }, env);
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as any;
    expect(listData.r2Configured).toBe(false);
    expect(listData.items).toEqual([]);

    const form = new FormData();
    form.append("file", new File([new Uint8Array([1, 2])], "blocked.mp4", { type: "video/mp4" }));
    const uploadRes = await app.request("/media/upload", { method: "POST", body: form }, env);
    expect(uploadRes.status).toBe(500);
    expect(blogBucket.store.size).toBe(0);
  });

  it("allows visitors read-only gallery access only when visibility is public without leaking admin pool", async () => {
    const bucket = createMockR2Bucket();
    const serverConfigMap = new Map<string, any>();
    const clientConfigMap = new Map<string, any>();
    const env = { MEDIA_R2_BUCKET: bucket } as unknown as Env;
    const sharedServerConfig = {
      async get(k: string) {
        return serverConfigMap.get(k);
      },
      async set(k: string, v: any) {
        serverConfigMap.set(k, v);
      },
    };
    const sharedClientConfig = {
      async get(k: string) {
        return clientConfigMap.get(k);
      },
      async getOrDefault(k: string, fallback: any) {
        return clientConfigMap.has(k) ? clientConfigMap.get(k) : fallback;
      },
      async set(k: string, v: any) {
        clientConfigMap.set(k, v);
      },
    };

    const app = new Hono<{ Bindings: Env; Variables: Variables }>();
    app.use("*", async (c, next) => {
      const isAdmin = c.req.header("x-test-admin") === "1";
      c.set("env", env);
      c.set("admin", isAdmin);
      c.set("uid", isAdmin ? 1 : undefined);
      c.set("serverConfig", sharedServerConfig as any);
      c.set("clientConfig", sharedClientConfig as any);
      await next();
    });
    app.route("/media", MediaService());

    // Default private: visitor denied
    const privateRes = await app.request("/media", { method: "GET" }, env);
    expect(privateRes.status).toBe(403);

    // Visitor cannot toggle visibility
    const visitorToggle = await app.request(
      "/media/visibility",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPublic: true }),
      },
      env,
    );
    expect(visitorToggle.status).toBe(403);

    // Admin enables public visibility
    const adminToggle = await app.request(
      "/media/visibility",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-test-admin": "1" },
        body: JSON.stringify({ isPublic: true }),
      },
      env,
    );
    expect(adminToggle.status).toBe(200);
    expect((await adminToggle.json()) as any).toEqual({ isPublic: true });

    // Visitor can now read gallery, but receives no parserPool or settings
    const publicRes = await app.request("/media", { method: "GET" }, env);
    expect(publicRes.status).toBe(200);
    const publicData = (await publicRes.json()) as any;
    expect(publicData.isPublic).toBe(true);
    expect(publicData.parserPool).toBeUndefined();
    expect(publicData.settings).toBeUndefined();

    // Visitor still cannot delete even when public
    const visitorDel = await app.request("/media?key=media/a.mp4", { method: "DELETE" }, env);
    expect(visitorDel.status).toBe(403);
  });

  it("persists added endpoints across reloads when serverConfig deserializes JSON arrays, with >= 60s timeout", async () => {
    expect(PARSE_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);

    const { app, env } = adminCtx;
    const initialRes = await app.request("/media", { method: "GET" }, env);
    const initial = (await initialRes.json()) as any;
    expect(initial.parserPool.endpoints[0].url).toBe("https://api.cobalt.liubquanti.click");
    expect(initial.parserPool.endpoints[1].url).toBe("https://rue-cobalt.xenon.zone");
    expect(initial.parserPool.endpoints.length).toBe(6);

    // Add a custom node on top and verify a subsequent GET /media (page refresh) still returns 7 nodes
    const saveRes = await app.request(
      "/media/pool",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoints: [
            { url: "https://custom-top.example.com", label: "Custom Top", enabled: true },
            ...initial.parserPool.endpoints.map((e: any) => ({
              id: e.id,
              label: e.label,
              url: e.url,
              enabled: e.enabled,
              builtin: e.builtin,
            })),
          ],
        }),
      },
      env,
    );
    expect(saveRes.status).toBe(200);

    const reloadRes = await app.request("/media", { method: "GET" }, env);
    expect(reloadRes.status).toBe(200);
    const reloaded = (await reloadRes.json()) as any;
    expect(reloaded.parserPool.endpoints.length).toBe(7);
    expect(reloaded.parserPool.endpoints[0].url).toBe("https://custom-top.example.com");
    expect(reloaded.parserPool.endpoints[1].url).toBe("https://api.cobalt.liubquanti.click");
    expect(reloaded.parserPool.endpoints[2].url).toBe("https://rue-cobalt.xenon.zone");
  });
});
