export interface StoredParserEndpoint {
  id: string;
  label: string;
  url: string;
  apiKey?: string;
  enabled: boolean;
  builtin?: boolean;
  status?: "unknown" | "healthy" | "degraded";
  lastError?: string;
  lastCheckedAt?: string;
  latencyMs?: number;
  cooldownUntil?: number;
}

export interface ParserEndpointInput {
  id?: string;
  label?: string;
  url: string;
  apiKey?: string;
  clearApiKey?: boolean;
  enabled?: boolean;
  builtin?: boolean;
}

export interface ParsedMediaItem {
  url: string;
  filename: string;
  type: "video" | "audio" | "photo";
  thumb?: string;
}

export interface ParseSuccessResult {
  status: "stream" | "picker";
  items: ParsedMediaItem[];
  usedEndpoint: {
    id: string;
    label: string;
    url: string;
  };
  triedCount: number;
}

export interface ConfigStoreLike {
  get(key: string): Promise<any>;
  set(key: string, value: any): Promise<any>;
}

const POOL_CONFIG_KEY = "media.parser.pool";
const LEGACY_COBALT_URL_KEY = "media.cobalt.url";
const LEGACY_COBALT_API_KEY = "media.cobalt.api_key";
const COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
export const PARSE_TIMEOUT_MS = 65_000; // >= 60s per node before failover
const HEALTH_TIMEOUT_MS = 6_000;

export const DEFAULT_FREE_PARSER_ENDPOINTS: StoredParserEndpoint[] = [
  {
    id: "builtin-liubquanti",
    label: "Cobalt 节点 #1 (liubquanti)",
    url: "https://api.cobalt.liubquanti.click",
    enabled: true,
    builtin: true,
    status: "unknown",
  },
  {
    id: "builtin-xenon",
    label: "Cobalt 节点 #2 (xenon.zone)",
    url: "https://rue-cobalt.xenon.zone",
    enabled: true,
    builtin: true,
    status: "unknown",
  },
  {
    id: "builtin-meowing",
    label: "Cobalt 社区节点 #3 (meowing.de)",
    url: "https://cobalt.meowing.de",
    enabled: true,
    builtin: true,
    status: "unknown",
  },
  {
    id: "builtin-canine",
    label: "Cobalt 社区节点 #4 (canine.tools)",
    url: "https://cobalt.canine.tools",
    enabled: true,
    builtin: true,
    status: "unknown",
  },
  {
    id: "builtin-kwiatekmiki",
    label: "Cobalt 社区节点 #5 (kwiatekmiki)",
    url: "https://cobalt-api.kwiatekmiki.com",
    enabled: true,
    builtin: true,
    status: "unknown",
  },
  {
    id: "builtin-timelessnesses",
    label: "Cobalt 社区节点 #6 (timelessnesses)",
    url: "https://cobalt.api.timelessnesses.me",
    enabled: true,
    builtin: true,
    status: "unknown",
  },
];

export function isSafeHttpUrl(rawUrl: string): URL | null {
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

function normalizeEndpointUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  const safe = isSafeHttpUrl(trimmed);
  return safe ? safe.toString().replace(/\/+$/, "") : null;
}

export function cloneDefaultPool(): StoredParserEndpoint[] {
  return DEFAULT_FREE_PARSER_ENDPOINTS.map((item) => ({ ...item }));
}

export async function loadParserPool(serverConfig: ConfigStoreLike): Promise<StoredParserEndpoint[]> {
  const raw = await serverConfig.get(POOL_CONFIG_KEY);
  let parsed: unknown = raw;
  if (typeof raw === "string" && raw.trim()) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  if (Array.isArray(parsed)) {
    return parsed
      .filter(
        (item): item is StoredParserEndpoint =>
          Boolean(item && typeof item.id === "string" && typeof item.url === "string"),
      )
      .map((item) => ({ ...item }));
  }

  // Migrate legacy single Cobalt URL if present
  const [legacyUrlRaw, legacyKeyRaw] = await Promise.all([
    serverConfig.get(LEGACY_COBALT_URL_KEY),
    serverConfig.get(LEGACY_COBALT_API_KEY),
  ]);
  const legacyUrl = typeof legacyUrlRaw === "string" ? normalizeEndpointUrl(legacyUrlRaw) : null;
  const legacyKey = typeof legacyKeyRaw === "string" ? legacyKeyRaw.trim() : "";

  const defaults = cloneDefaultPool();
  if (legacyUrl) {
    const custom: StoredParserEndpoint = {
      id: "custom-primary",
      label: "Custom Cobalt",
      url: legacyUrl,
      apiKey: legacyKey || undefined,
      enabled: true,
      builtin: false,
      status: "unknown",
    };
    return [custom, ...defaults.filter((d) => d.url !== legacyUrl)];
  }

  return defaults;
}

export async function saveParserPool(
  serverConfig: ConfigStoreLike,
  endpoints: StoredParserEndpoint[],
): Promise<void> {
  await serverConfig.set(POOL_CONFIG_KEY, endpoints);
}

export function mergeParserPoolUpdate(
  existing: StoredParserEndpoint[],
  inputs: ParserEndpointInput[],
): StoredParserEndpoint[] {
  const byId = new Map(existing.map((e) => [e.id, e]));
  const result: StoredParserEndpoint[] = [];
  const seenUrls = new Set<string>();

  for (const input of inputs) {
    const normalizedUrl = normalizeEndpointUrl(input.url);
    if (!normalizedUrl) {
      throw new Error(`Invalid parser endpoint URL: ${input.url}`);
    }
    if (seenUrls.has(normalizedUrl)) {
      continue;
    }
    seenUrls.add(normalizedUrl);

    const prev = input.id ? byId.get(input.id) : undefined;
    const id = prev?.id || input.id || `custom-${crypto.randomUUID().slice(0, 8)}`;
    const hostLabel = new URL(normalizedUrl).hostname;
    const label = (input.label || prev?.label || hostLabel).trim().slice(0, 80);

    let apiKey = prev?.apiKey;
    if (input.clearApiKey) {
      apiKey = undefined;
    } else if (typeof input.apiKey === "string" && input.apiKey.trim()) {
      apiKey = input.apiKey.trim();
    }

    const urlChanged = prev && prev.url !== normalizedUrl;
    result.push({
      id,
      label,
      url: normalizedUrl,
      apiKey,
      enabled: input.enabled ?? prev?.enabled ?? true,
      builtin: input.builtin ?? prev?.builtin ?? false,
      status: urlChanged ? "unknown" : (prev?.status ?? "unknown"),
      lastError: urlChanged ? undefined : prev?.lastError,
      lastCheckedAt: urlChanged ? undefined : prev?.lastCheckedAt,
      latencyMs: urlChanged ? undefined : prev?.latencyMs,
      cooldownUntil: urlChanged ? undefined : prev?.cooldownUntil,
    });
  }

  return result;
}

export function serializeParserPool(endpoints: StoredParserEndpoint[], now = Date.now()) {
  const views = endpoints.map((e) => ({
    id: e.id,
    label: e.label,
    url: e.url,
    enabled: e.enabled,
    hasApiKey: Boolean(e.apiKey && e.apiKey.trim().length > 0),
    builtin: Boolean(e.builtin),
    status: e.status ?? ("unknown" as const),
    lastError: e.lastError,
    lastCheckedAt: e.lastCheckedAt,
    latencyMs: e.latencyMs,
    inCooldown: typeof e.cooldownUntil === "number" && e.cooldownUntil > now,
  }));

  return {
    endpoints: views,
    enabledCount: views.filter((v) => v.enabled).length,
    healthyCount: views.filter((v) => v.enabled && v.status === "healthy" && !v.inCooldown).length,
  };
}

function orderCandidatesForFailover(endpoints: StoredParserEndpoint[], now: number): StoredParserEndpoint[] {
  const enabled = endpoints.filter((e) => e.enabled);
  const ready: StoredParserEndpoint[] = [];
  const cooling: StoredParserEndpoint[] = [];

  for (const endpoint of enabled) {
    if (typeof endpoint.cooldownUntil === "number" && endpoint.cooldownUntil > now) {
      cooling.push(endpoint);
    } else {
      ready.push(endpoint);
    }
  }

  // Try ready endpoints in configured priority order first, then oldest-cooled endpoints as last resort.
  cooling.sort((a, b) => (a.cooldownUntil ?? 0) - (b.cooldownUntil ?? 0));
  return [...ready, ...cooling];
}

async function callSingleCobaltEndpoint(
  endpoint: StoredParserEndpoint,
  targetUrl: string,
  options: { videoQuality: string; downloadMode: "auto" | "audio" | "mute" },
  fetcher: typeof fetch,
): Promise<{ status: "stream" | "picker"; items: ParsedMediaItem[] }> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (endpoint.apiKey?.trim()) {
    headers.Authorization = `Api-Key ${endpoint.apiKey.trim()}`;
  }

  const res = await fetcher(endpoint.url, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(PARSE_TIMEOUT_MS),
    body: JSON.stringify({
      url: targetUrl,
      videoQuality: options.videoQuality,
      downloadMode: options.downloadMode,
    }),
  });

  const data = (await res.json().catch(() => null)) as any;
  if (!res.ok || !data || data.status === "error") {
    const errCode = data?.error?.code || data?.text || `HTTP ${res.status}`;
    throw new Error(String(errCode));
  }

  if ((data.status === "tunnel" || data.status === "redirect") && typeof data.url === "string") {
    const filename = typeof data.filename === "string" && data.filename ? data.filename : "video.mp4";
    const type = options.downloadMode === "audio" ? "audio" : "video";
    return {
      status: "stream",
      items: [{ url: data.url, filename, type }],
    };
  }

  if (data.status === "picker" && Array.isArray(data.picker)) {
    const items: ParsedMediaItem[] = data.picker
      .filter((item: any) => typeof item?.url === "string")
      .map((item: any, idx: number) => ({
        url: item.url as string,
        filename: item.filename || `media-${idx + 1}.${item.type === "photo" ? "jpg" : "mp4"}`,
        type: item.type === "photo" ? "photo" : "video",
        thumb: typeof item.thumb === "string" ? item.thumb : undefined,
      }));
    if (items.length > 0) {
      return { status: "picker", items };
    }
  }

  throw new Error("unexpected_response");
}

export async function parseWithFailoverPool(
  serverConfig: ConfigStoreLike,
  targetUrl: string,
  options?: {
    videoQuality?: string;
    downloadMode?: "auto" | "audio" | "mute";
    fetcher?: typeof fetch;
    now?: number;
  },
): Promise<ParseSuccessResult> {
  const fetcher = options?.fetcher ?? fetch;
  const now = options?.now ?? Date.now();
  const pool = await loadParserPool(serverConfig);
  const candidates = orderCandidatesForFailover(pool, now);

  if (candidates.length === 0) {
    throw new Error("No enabled parser endpoints in pool");
  }

  const videoQuality = options?.videoQuality || "1080";
  const downloadMode = options?.downloadMode || "auto";
  const failures: string[] = [];
  let triedCount = 0;

  for (const endpoint of candidates) {
    triedCount++;
    const started = Date.now();
    try {
      const parsed = await callSingleCobaltEndpoint(
        endpoint,
        targetUrl,
        { videoQuality, downloadMode },
        fetcher,
      );
      endpoint.status = "healthy";
      endpoint.lastError = undefined;
      endpoint.cooldownUntil = undefined;
      endpoint.lastCheckedAt = new Date(now).toISOString();
      endpoint.latencyMs = Math.max(1, Date.now() - started);
      await saveParserPool(serverConfig, pool);

      return {
        status: parsed.status,
        items: parsed.items,
        usedEndpoint: {
          id: endpoint.id,
          label: endpoint.label,
          url: endpoint.url,
        },
        triedCount,
      };
    } catch (err: any) {
      const reason = err?.message || "request_failed";
      endpoint.status = "degraded";
      endpoint.lastError = reason.slice(0, 160);
      endpoint.cooldownUntil = now + COOLDOWN_MS;
      endpoint.lastCheckedAt = new Date(now).toISOString();
      failures.push(`${endpoint.label}: ${reason}`);
    }
  }

  await saveParserPool(serverConfig, pool);
  throw new Error(`All ${triedCount} parser endpoint(s) failed — ${failures.join(" | ")}`);
}

export async function checkParserPoolHealth(
  serverConfig: ConfigStoreLike,
  fetcher: typeof fetch = fetch,
): Promise<StoredParserEndpoint[]> {
  const pool = await loadParserPool(serverConfig);
  const now = Date.now();

  await Promise.all(
    pool.map(async (endpoint) => {
      if (!endpoint.enabled) return;
      const started = Date.now();
      try {
        const res = await fetcher(endpoint.url, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
        });
        const data = (await res.json().catch(() => null)) as any;
        if (res.ok && data?.cobalt?.version) {
          endpoint.status = "healthy";
          endpoint.lastError = undefined;
          endpoint.cooldownUntil = undefined;
          endpoint.latencyMs = Math.max(1, Date.now() - started);
        } else {
          endpoint.status = "degraded";
          endpoint.lastError = res.ok ? "not_cobalt_api" : `HTTP ${res.status}`;
          endpoint.cooldownUntil = now + COOLDOWN_MS;
        }
      } catch (err: any) {
        endpoint.status = "degraded";
        endpoint.lastError = (err?.message || "unreachable").slice(0, 160);
        endpoint.cooldownUntil = now + COOLDOWN_MS;
      } finally {
        endpoint.lastCheckedAt = new Date(now).toISOString();
      }
    }),
  );

  await saveParserPool(serverConfig, pool);
  return pool;
}
