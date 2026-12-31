import type { MediaItem, MediaParsedItem, MediaParserEndpointView, MediaParserPoolState } from "@rin/api";
import { useEffect, useMemo, useRef, useState } from "react";
import { Helmet } from "react-helmet";
import { useTranslation } from "react-i18next";
import { client } from "../app/runtime";
import { useAlert, useConfirm } from "../components/dialog";
import { useSiteConfig } from "../hooks/useSiteConfig";
import { timeago } from "../utils/timeago";

const MAX_UPLOAD_BYTES = 80 * 1024 * 1024;

type MediaFilter = "all" | "video" | "image" | "other";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  return `${value >= 100 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

function getMediaKind(contentType: string): "video" | "image" | "audio" | "other" {
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("audio/")) return "audio";
  return "other";
}

function buildEmbedSnippet(item: MediaItem): string {
  const kind = getMediaKind(item.contentType);
  if (kind === "video") {
    return `<video src="${item.url}" controls playsinline style="max-width:100%;border-radius:12px;"></video>`;
  }
  if (kind === "audio") {
    return `<audio src="${item.url}" controls></audio>`;
  }
  if (kind === "image") {
    return `![${item.name}](${item.url})`;
  }
  return `[${item.name}](${item.url})`;
}

export function MediaPage() {
  const { t } = useTranslation();
  const siteConfig = useSiteConfig();
  const { showAlert, AlertUI } = useAlert();
  const { showConfirm, ConfirmUI } = useConfirm();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [loading, setLoading] = useState(true);
  const [r2Configured, setR2Configured] = useState(true);
  const [dedicatedBucket, setDedicatedBucket] = useState(false);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [filter, setFilter] = useState<MediaFilter>("all");
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [parsedRetentionLimit, setParsedRetentionLimit] = useState<number>(3);
  const [savingSettings, setSavingSettings] = useState(false);
  const [autoDeleteAfterDownload, setAutoDeleteAfterDownload] = useState(false);
  const [downloadingKeys, setDownloadingKeys] = useState<Record<string, boolean>>({});

  // Direct URL import
  const [directUrl, setDirectUrl] = useState("");
  const [importingDirect, setImportingDirect] = useState(false);

  // Parser backup pool state
  const [parserPool, setParserPool] = useState<MediaParserPoolState>({
    endpoints: [],
    enabledCount: 0,
    healthyCount: 0,
  });
  const [showPoolPanel, setShowPoolPanel] = useState(false);
  const [newNodeUrl, setNewNodeUrl] = useState("");
  const [newNodeLabel, setNewNodeLabel] = useState("");
  const [newNodeKey, setNewNodeKey] = useState("");
  const [updatingPool, setUpdatingPool] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);

  const [parseUrl, setParseUrl] = useState("");
  const [videoQuality, setVideoQuality] = useState("1080");
  const [downloadMode, setDownloadMode] = useState<"auto" | "audio" | "mute">("auto");
  const [parsing, setParsing] = useState(false);
  const [parsedItems, setParsedItems] = useState<MediaParsedItem[]>([]);
  const [parseMeta, setParseMeta] = useState<{ label: string; triedCount: number } | null>(null);
  const [savingParsedIndex, setSavingParsedIndex] = useState<number | null>(null);

  // Copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  async function loadMedia() {
    setLoading(true);
    try {
      const { data, error } = await client.media.list();
      if (error) {
        showAlert(error.value as string);
        return;
      }
      if (data) {
        setR2Configured(data.r2Configured);
        setDedicatedBucket(Boolean(data.dedicatedBucket));
        setItems(data.items);
        setParserPool(data.parserPool);
        if (typeof data.settings?.parsedRetentionLimit === "number") {
          setParsedRetentionLimit(data.settings.parsedRetentionLimit);
        }
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadMedia();
  }, []);

  async function copyText(text: string, token: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(token);
      setTimeout(() => {
        setCopiedKey((current) => (current === token ? null : current));
      }, 1800);
    } catch {
      showAlert(t("media.copy_failed"));
    }
  }

  async function handleFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0 || uploading) return;
    const files = Array.from(fileList);
    for (const file of files) {
      if (file.size > MAX_UPLOAD_BYTES) {
        showAlert(t("media.file_too_large", { name: file.name }));
        return;
      }
    }
    setUploading(true);
    try {
      const uploadedItems: MediaItem[] = [];
      for (const file of files) {
        const { data, error } = await client.media.upload(file, file.name);
        if (error) {
          showAlert(error.value as string);
          break;
        }
        if (data) {
          uploadedItems.push(data);
        }
      }
      if (uploadedItems.length > 0) {
        setItems((prev) => [...uploadedItems.reverse(), ...prev]);
      }
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function handleImportDirectUrl() {
    const trimmed = directUrl.trim();
    if (!trimmed || importingDirect) return;
    setImportingDirect(true);
    try {
      const { data, error } = await client.media.importFromUrl(trimmed);
      if (error) {
        showAlert(error.value as string);
        return;
      }
      if (data) {
        setItems((prev) => [data, ...prev]);
        setDirectUrl("");
      }
    } finally {
      setImportingDirect(false);
    }
  }

  async function persistPool(
    nextEndpoints: Array<{
      id?: string;
      label?: string;
      url: string;
      apiKey?: string;
      enabled?: boolean;
      builtin?: boolean;
    }>,
  ) {
    if (updatingPool) return false;
    setUpdatingPool(true);
    try {
      const { data, error } = await client.media.updatePool(nextEndpoints);
      if (error) {
        showAlert(error.value as string);
        return false;
      }
      if (data) {
        setParserPool(data);
        return true;
      }
      return false;
    } finally {
      setUpdatingPool(false);
    }
  }

  async function handleAddNode() {
    const trimmedUrl = newNodeUrl.trim();
    if (!trimmedUrl || updatingPool) return;
    const ok = await persistPool([
      {
        url: trimmedUrl,
        label: newNodeLabel.trim() || undefined,
        apiKey: newNodeKey.trim() || undefined,
        enabled: true,
        builtin: false,
      },
      ...parserPool.endpoints.map((e) => ({
        id: e.id,
        label: e.label,
        url: e.url,
        enabled: e.enabled,
        builtin: e.builtin,
      })),
    ]);
    if (ok) {
      setNewNodeUrl("");
      setNewNodeLabel("");
      setNewNodeKey("");
    }
  }

  async function handleToggleNode(target: MediaParserEndpointView) {
    await persistPool(
      parserPool.endpoints.map((e) => ({
        id: e.id,
        label: e.label,
        url: e.url,
        enabled: e.id === target.id ? !e.enabled : e.enabled,
        builtin: e.builtin,
      })),
    );
  }

  async function handleMoveNode(index: number, delta: -1 | 1) {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= parserPool.endpoints.length) return;
    const reordered = parserPool.endpoints.slice();
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIndex, 0, moved);
    await persistPool(
      reordered.map((e) => ({
        id: e.id,
        label: e.label,
        url: e.url,
        enabled: e.enabled,
        builtin: e.builtin,
      })),
    );
  }

  async function handleRemoveNode(target: MediaParserEndpointView) {
    await persistPool(
      parserPool.endpoints
        .filter((e) => e.id !== target.id)
        .map((e) => ({
          id: e.id,
          label: e.label,
          url: e.url,
          enabled: e.enabled,
          builtin: e.builtin,
        })),
    );
  }

  async function handleCheckPoolHealth() {
    if (checkingHealth) return;
    setCheckingHealth(true);
    try {
      const { data, error } = await client.media.checkPoolHealth();
      if (error) {
        showAlert(error.value as string);
        return;
      }
      if (data) {
        setParserPool(data);
      }
    } finally {
      setCheckingHealth(false);
    }
  }

  async function handleResetPool() {
    if (updatingPool) return;
    setUpdatingPool(true);
    try {
      const { data, error } = await client.media.resetPool();
      if (error) {
        showAlert(error.value as string);
        return;
      }
      if (data) {
        setParserPool(data);
      }
    } finally {
      setUpdatingPool(false);
    }
  }

  async function handleParse() {
    const trimmed = parseUrl.trim();
    if (!trimmed || parsing) return;
    if (parserPool.enabledCount === 0) {
      setShowPoolPanel(true);
      showAlert(t("media.pool_empty"));
      return;
    }
    setParsing(true);
    setParsedItems([]);
    setParseMeta(null);
    try {
      const { data, error } = await client.media.parse(trimmed, {
        videoQuality,
        downloadMode,
      });
      if (error) {
        showAlert(error.value as string);
        // Refresh pool status so newly degraded/cooled nodes show immediately
        client.media.list().then((res) => {
          if (res.data) setParserPool(res.data.parserPool);
        });
        return;
      }
      if (data && data.items.length > 0) {
        setParsedItems(data.items);
        setParseMeta({
          label: data.usedEndpoint.label,
          triedCount: data.triedCount,
        });
        client.media.list().then((res) => {
          if (res.data) setParserPool(res.data.parserPool);
        });
      } else {
        showAlert(t("media.parse_empty"));
      }
    } finally {
      setParsing(false);
    }
  }

  async function handleSaveParsedToR2(item: MediaParsedItem, index: number) {
    if (savingParsedIndex !== null) return;
    setSavingParsedIndex(index);
    try {
      const { data, error } = await client.media.importFromUrl(item.url, item.filename, "parsed");
      if (error) {
        showAlert(error.value as string);
        return;
      }
      if (data) {
        const prunedSet = new Set(data.prunedKeys || []);
        setItems((prev) => [data, ...prev.filter((x) => !prunedSet.has(x.key))]);
        if (prunedSet.size > 0) {
          showAlert(t("media.saved_to_r2_pruned", { count: prunedSet.size }));
        } else {
          showAlert(t("media.saved_to_r2"));
        }
      }
    } finally {
      setSavingParsedIndex(null);
    }
  }

  async function handleChangeRetentionLimit(nextLimit: number) {
    if (savingSettings) return;
    setSavingSettings(true);
    try {
      const { data, error } = await client.media.updateSettings(nextLimit);
      if (error) {
        showAlert(error.value as string);
        return;
      }
      if (data) {
        setParsedRetentionLimit(data.parsedRetentionLimit);
      }
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleDownloadItem(item: MediaItem) {
    if (downloadingKeys[item.key]) return;
    setDownloadingKeys((prev) => ({ ...prev, [item.key]: true }));
    try {
      const res = await fetch(item.downloadUrl);
      if (!res.ok) {
        showAlert(t("media.download_failed"));
        return;
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = item.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

      if (autoDeleteAfterDownload) {
        const { error } = await client.media.delete(item.key);
        if (error) {
          showAlert(error.value as string);
          return;
        }
        setItems((prev) => prev.filter((x) => x.key !== item.key));
      }
    } catch {
      showAlert(t("media.download_failed"));
    } finally {
      setDownloadingKeys((prev) => {
        const next = { ...prev };
        delete next[item.key];
        return next;
      });
    }
  }

  function handleDelete(item: MediaItem) {
    showConfirm(
      t("media.delete_title"),
      t("media.delete_confirm", { name: item.name }),
      async () => {
        const { error } = await client.media.delete(item.key);
        if (error) {
          showAlert(error.value as string);
          return;
        }
        setItems((prev) => prev.filter((x) => x.key !== item.key));
      },
    );
  }

  const totalSize = useMemo(
    () => items.reduce((acc, item) => acc + (item.size || 0), 0),
    [items],
  );

  const filteredItems = useMemo(() => {
    if (filter === "all") return items;
    return items.filter((item) => {
      const kind = getMediaKind(item.contentType);
      if (filter === "video") return kind === "video";
      if (filter === "image") return kind === "image";
      return kind === "audio" || kind === "other";
    });
  }, [items, filter]);

  return (
    <>
      <Helmet>
        <title>{`${t("media.title")} - ${siteConfig.name}`}</title>
      </Helmet>

      <div className="space-y-6">
        {!r2Configured && (
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
            <i className="ri-error-warning-line mr-2" />
            {t("media.r2_missing")}
          </div>
        )}

        {/* Top Workspace: R2 Upload + Platform Parser */}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          {/* Card 1: Upload to R2 & Direct URL Import */}
          <section className="flex flex-col justify-between rounded-2xl border border-black/10 bg-neutral-50/70 p-5 dark:border-white/10 dark:bg-white/[0.02]">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-theme/10 text-theme">
                    <i className="ri-upload-cloud-2-line text-lg" />
                  </span>
                  <div>
                    <h2 className="text-base font-semibold t-primary">{t("media.upload_title")}</h2>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">{t("media.upload_subtitle")}</p>
                  </div>
                </div>
                <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-600 dark:text-amber-400">
                  <i className="ri-lock-line mr-1" />
                  {t("visible.self_only")}
                </span>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  handleFiles(e.dataTransfer.files);
                }}
                onClick={() => !uploading && fileInputRef.current?.click()}
                className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-7 text-center transition ${
                  dragging
                    ? "border-theme bg-theme/5"
                    : "border-black/15 bg-w hover:border-theme/50 dark:border-white/15"
                } ${uploading ? "pointer-events-none opacity-60" : ""}`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="video/*,image/*,audio/*"
                  className="hidden"
                  onChange={(e) => handleFiles(e.target.files)}
                />
                <i className={`${uploading ? "ri-loader-4-line animate-spin" : "ri-film-line"} text-3xl text-theme`} />
                <p className="mt-2 text-sm font-medium t-primary">
                  {uploading ? t("uploading") : t("media.drop_hint")}
                </p>
                <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                  {t("media.drop_formats")}
                </p>
              </div>
            </div>

            {/* Direct URL quick import */}
            <div className="mt-4 border-t border-black/5 pt-4 dark:border-white/5">
              <label className="block text-xs font-medium text-neutral-500 dark:text-neutral-400">
                {t("media.direct_import_label")}
              </label>
              <div className="mt-2 flex gap-2">
                <input
                  type="url"
                  value={directUrl}
                  onChange={(e) => setDirectUrl(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleImportDirectUrl()}
                  placeholder={t("media.direct_import_placeholder")}
                  className="min-w-0 flex-1 rounded-xl border border-black/10 bg-w px-3 py-2 text-sm t-primary outline-none focus:border-theme dark:border-white/10"
                />
                <button
                  type="button"
                  disabled={!directUrl.trim() || importingDirect}
                  onClick={handleImportDirectUrl}
                  className="shrink-0 rounded-xl bg-theme px-4 py-2 text-sm font-medium text-white transition hover:bg-theme-hover active:bg-theme-active disabled:opacity-50"
                >
                  {importingDirect ? t("media.importing") : t("media.save_to_r2")}
                </button>
              </div>
            </div>
          </section>

          {/* Card 2: Platform URL Parser (Cobalt) */}
          <section className="flex flex-col justify-between rounded-2xl border border-black/10 bg-neutral-50/70 p-5 dark:border-white/10 dark:bg-white/[0.02]">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-theme/10 text-theme">
                    <i className="ri-links-line text-lg" />
                  </span>
                  <div>
                    <h2 className="text-base font-semibold t-primary">{t("media.parser_title")}</h2>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">{t("media.parser_subtitle")}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowPoolPanel((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition ${
                    parserPool.enabledCount > 0
                      ? "bg-emerald-500/15 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400"
                      : "bg-secondary text-neutral-600 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
                  }`}
                >
                  <i className="ri-server-line" />
                  {t("media.pool_badge", { count: parserPool.enabledCount })}
                </button>
              </div>

              {showPoolPanel && (
                <div className="mt-4 space-y-3 rounded-xl border border-black/10 bg-w p-3.5 dark:border-white/10">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                      {t("media.pool_hint")}
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={checkingHealth}
                        onClick={handleCheckPoolHealth}
                        className="inline-flex items-center gap-1 rounded-lg bg-secondary px-2.5 py-1 text-xs font-medium t-primary transition hover:bg-neutral-200 disabled:opacity-50 dark:hover:bg-neutral-700"
                      >
                        <i className={checkingHealth ? "ri-loader-4-line animate-spin" : "ri-pulse-line"} />
                        {checkingHealth ? t("media.pool_checking") : t("media.pool_check")}
                      </button>
                      <button
                        type="button"
                        disabled={updatingPool}
                        onClick={handleResetPool}
                        className="inline-flex items-center gap-1 rounded-lg bg-secondary px-2.5 py-1 text-xs font-medium text-neutral-600 transition hover:bg-neutral-200 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-700"
                      >
                        <i className="ri-restart-line" />
                        {t("media.pool_reset")}
                      </button>
                    </div>
                  </div>

                  <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
                    {parserPool.endpoints.map((ep, idx) => (
                      <div
                        key={ep.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                          ep.enabled
                            ? "border-black/10 bg-neutral-50/70 dark:border-white/10 dark:bg-white/[0.03]"
                            : "border-black/5 bg-neutral-100/50 opacity-55 dark:border-white/5 dark:bg-white/[0.01]"
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                !ep.enabled
                                  ? "bg-neutral-400"
                                  : ep.status === "healthy" && !ep.inCooldown
                                    ? "bg-emerald-500"
                                    : ep.status === "degraded" || ep.inCooldown
                                      ? "bg-amber-500"
                                      : "bg-neutral-400"
                              }`}
                            />
                            <span className="truncate font-medium t-primary">{ep.label}</span>
                            {ep.latencyMs && ep.status === "healthy" && (
                              <span className="shrink-0 text-[10px] text-emerald-600 dark:text-emerald-400">
                                {ep.latencyMs}ms
                              </span>
                            )}
                            {ep.inCooldown && (
                              <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
                                {t("media.pool_cooling")}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                            {ep.url}
                          </p>
                          {ep.lastError && (
                            <p className="mt-0.5 truncate text-[10px] text-amber-600 dark:text-amber-400" title={ep.lastError}>
                              {ep.lastError}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0 || updatingPool}
                            onClick={() => handleMoveNode(idx, -1)}
                            title={t("media.pool_move_up")}
                            className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-200 disabled:opacity-30 dark:hover:bg-neutral-700"
                          >
                            <i className="ri-arrow-up-s-line" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === parserPool.endpoints.length - 1 || updatingPool}
                            onClick={() => handleMoveNode(idx, 1)}
                            title={t("media.pool_move_down")}
                            className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-200 disabled:opacity-30 dark:hover:bg-neutral-700"
                          >
                            <i className="ri-arrow-down-s-line" />
                          </button>
                          <button
                            type="button"
                            disabled={updatingPool}
                            onClick={() => handleToggleNode(ep)}
                            title={ep.enabled ? t("media.pool_disable") : t("media.pool_enable")}
                            className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-200 dark:hover:bg-neutral-700"
                          >
                            <i className={ep.enabled ? "ri-toggle-fill text-theme" : "ri-toggle-line"} />
                          </button>
                          <button
                            type="button"
                            disabled={updatingPool}
                            onClick={() => handleRemoveNode(ep)}
                            title={t("delete.title")}
                            className="rounded-lg p-1 text-red-500 hover:bg-red-500/10"
                          >
                            <i className="ri-close-line" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Add custom / self-hosted endpoint to top of pool */}
                  <div className="space-y-2 border-t border-black/5 pt-2.5 dark:border-white/5">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="url"
                        value={newNodeUrl}
                        onChange={(e) => setNewNodeUrl(e.target.value)}
                        placeholder={t("media.pool_add_url_placeholder")}
                        className="w-full rounded-xl border border-black/10 bg-secondary px-3 py-1.5 text-xs t-primary outline-none focus:border-theme dark:border-white/10"
                      />
                      <input
                        type="text"
                        value={newNodeLabel}
                        onChange={(e) => setNewNodeLabel(e.target.value)}
                        placeholder={t("media.pool_add_label_placeholder")}
                        className="w-full rounded-xl border border-black/10 bg-secondary px-3 py-1.5 text-xs t-primary outline-none focus:border-theme dark:border-white/10"
                      />
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="password"
                        value={newNodeKey}
                        onChange={(e) => setNewNodeKey(e.target.value)}
                        placeholder={t("media.cobalt_key_placeholder")}
                        className="min-w-0 flex-1 rounded-xl border border-black/10 bg-secondary px-3 py-1.5 text-xs t-primary outline-none focus:border-theme dark:border-white/10"
                      />
                      <button
                        type="button"
                        disabled={!newNodeUrl.trim() || updatingPool}
                        onClick={handleAddNode}
                        className="shrink-0 rounded-xl bg-theme px-3 py-1.5 text-xs font-medium text-white transition hover:bg-theme-hover disabled:opacity-50"
                      >
                        {t("media.pool_add_action")}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <div className="mt-4 space-y-3">
                <input
                  type="url"
                  value={parseUrl}
                  onChange={(e) => setParseUrl(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleParse()}
                  placeholder={t("media.parse_placeholder")}
                  className="w-full rounded-xl border border-black/10 bg-w px-3.5 py-2.5 text-sm t-primary outline-none focus:border-theme dark:border-white/10"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={videoQuality}
                    onChange={(e) => setVideoQuality(e.target.value)}
                    aria-label={t("media.quality")}
                    className="rounded-xl border border-black/10 bg-w px-3 py-2 text-xs font-medium t-primary outline-none focus:border-theme dark:border-white/10"
                  >
                    <option value="1080">1080p</option>
                    <option value="720">720p</option>
                    <option value="480">480p</option>
                    <option value="max">Max</option>
                  </select>
                  <select
                    value={downloadMode}
                    onChange={(e) => setDownloadMode(e.target.value as "auto" | "audio" | "mute")}
                    aria-label={t("media.mode")}
                    className="rounded-xl border border-black/10 bg-w px-3 py-2 text-xs font-medium t-primary outline-none focus:border-theme dark:border-white/10"
                  >
                    <option value="auto">{t("media.mode_auto")}</option>
                    <option value="audio">{t("media.mode_audio")}</option>
                    <option value="mute">{t("media.mode_mute")}</option>
                  </select>
                  <select
                    value={String(parsedRetentionLimit)}
                    disabled={savingSettings}
                    onChange={(e) => handleChangeRetentionLimit(Number(e.target.value))}
                    aria-label={t("media.retention_label")}
                    title={t("media.retention_hint")}
                    className="rounded-xl border border-black/10 bg-w px-3 py-2 text-xs font-medium t-primary outline-none focus:border-theme disabled:opacity-50 dark:border-white/10"
                  >
                    <option value="3">{t("media.retention_keep", { count: 3 })}</option>
                    <option value="5">{t("media.retention_keep", { count: 5 })}</option>
                    <option value="10">{t("media.retention_keep", { count: 10 })}</option>
                    <option value="0">{t("media.retention_unlimited")}</option>
                  </select>
                  <div className="flex-1" />
                  <button
                    type="button"
                    disabled={!parseUrl.trim() || parsing}
                    onClick={handleParse}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-theme px-4 py-2 text-sm font-medium text-white transition hover:bg-theme-hover active:bg-theme-active disabled:opacity-50"
                  >
                    <i className={parsing ? "ri-loader-4-line animate-spin" : "ri-magic-line"} />
                    {parsing ? t("media.parsing") : t("media.parse_action")}
                  </button>
                </div>
              </div>
            </div>

            {parsedItems.length > 0 && (
              <div className="mt-4 space-y-2 border-t border-black/5 pt-4 dark:border-white/5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                    {t("media.parse_results", { count: parsedItems.length })}
                  </p>
                  {parseMeta && (
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      {t("media.parse_used_node", { label: parseMeta.label, tried: parseMeta.triedCount })}
                    </span>
                  )}
                </div>
                <div className="max-h-48 space-y-2 overflow-y-auto pr-1">
                  {parsedItems.map((item, idx) => (
                    <div
                      key={`${item.url}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-black/10 bg-w px-3 py-2.5 dark:border-white/10"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        {item.thumb ? (
                          <img src={item.thumb} alt="" className="h-9 w-12 shrink-0 rounded-lg object-cover" />
                        ) : (
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-neutral-500">
                            <i className={item.type === "audio" ? "ri-music-2-line" : item.type === "photo" ? "ri-image-line" : "ri-video-line"} />
                          </span>
                        )}
                        <p className="truncate text-sm font-medium t-primary" title={item.filename}>
                          {item.filename}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          download={item.filename}
                          className="inline-flex items-center gap-1 rounded-lg bg-secondary px-2.5 py-1.5 text-xs font-medium t-primary transition hover:bg-neutral-200 dark:hover:bg-neutral-700"
                        >
                          <i className="ri-download-2-line" />
                          {t("media.download")}
                        </a>
                        <button
                          type="button"
                          disabled={savingParsedIndex !== null}
                          onClick={() => handleSaveParsedToR2(item, idx)}
                          className="inline-flex items-center gap-1 rounded-lg bg-theme px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-theme-hover disabled:opacity-50"
                        >
                          <i className={savingParsedIndex === idx ? "ri-loader-4-line animate-spin" : "ri-hard-drive-2-line"} />
                          {savingParsedIndex === idx ? t("media.importing") : t("media.save_to_r2")}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Bottom Section: Private R2 Media Gallery */}
        <section>
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-lg font-semibold t-primary">{t("media.gallery_title")}</h2>
              <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-neutral-500 dark:text-neutral-400">
                {t("media.gallery_stats", { count: items.length, size: formatBytes(totalSize) })}
              </span>
              {dedicatedBucket && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  <i className="ri-hard-drive-2-line" />
                  {t("media.dedicated_bucket")}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setAutoDeleteAfterDownload((v) => !v)}
                title={t("media.auto_delete_hint")}
                className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition ${
                  autoDeleteAfterDownload
                    ? "bg-amber-500 text-white hover:bg-amber-600"
                    : "bg-secondary text-neutral-600 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
                }`}
              >
                <i className={autoDeleteAfterDownload ? "ri-delete-bin-6-line" : "ri-download-cloud-2-line"} />
                {t("media.auto_delete_toggle")}
              </button>
              {(["all", "video", "image", "other"] as MediaFilter[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    filter === key
                      ? "bg-theme text-white"
                      : "bg-secondary text-neutral-600 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
                  }`}
                >
                  {t(`media.filter_${key}`)}
                </button>
              ))}
              <button
                type="button"
                onClick={loadMedia}
                disabled={loading}
                title={t("media.refresh")}
                aria-label={t("media.refresh")}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-secondary text-neutral-600 transition hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
              >
                <i className={`ri-refresh-line ${loading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {loading ? (
            <div className="flex items-center justify-center rounded-2xl border border-black/10 py-16 text-sm text-neutral-500 dark:border-white/10">
              <i className="ri-loader-4-line mr-2 animate-spin text-lg" />
              {t("media.loading")}
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-black/15 py-16 text-center dark:border-white/15">
              <i className="ri-folder-video-line text-4xl text-neutral-400" />
              <p className="mt-3 text-sm font-medium t-primary">{t("media.empty_title")}</p>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">{t("media.empty_subtitle")}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {filteredItems.map((item) => {
                const kind = getMediaKind(item.contentType);
                const urlCopied = copiedKey === `url:${item.key}`;
                const embedCopied = copiedKey === `embed:${item.key}`;
                return (
                  <article
                    key={item.key}
                    className="flex flex-col overflow-hidden rounded-2xl border border-black/10 bg-w transition hover:border-black/20 dark:border-white/10 dark:hover:border-white/20"
                  >
                    <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-neutral-950/90">
                      {kind === "video" ? (
                        <video
                          src={item.url}
                          controls
                          preload="metadata"
                          playsInline
                          className="h-full w-full object-contain"
                        />
                      ) : kind === "image" ? (
                        <img
                          src={item.url}
                          alt={item.name}
                          loading="lazy"
                          className="h-full w-full bg-neutral-100 object-contain dark:bg-neutral-900"
                        />
                      ) : kind === "audio" ? (
                        <div className="flex w-full flex-col items-center gap-3 px-6">
                          <i className="ri-music-2-line text-4xl text-white/70" />
                          <audio src={item.url} controls className="w-full" />
                        </div>
                      ) : (
                        <div className="flex flex-col items-center text-white/70">
                          <i className="ri-file-3-line text-4xl" />
                          <span className="mt-1 text-xs">{item.contentType}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-1 flex-col justify-between p-4">
                      <div>
                        <div className="flex items-center gap-2">
                          <p className="min-w-0 flex-1 truncate text-sm font-semibold t-primary" title={item.name}>
                            {item.name}
                          </p>
                          {item.source === "parsed" && (
                            <span className="shrink-0 rounded-full bg-theme/10 px-2 py-0.5 text-[10px] font-medium text-theme">
                              {t("media.source_parsed")}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400">
                          <span>{formatBytes(item.size)}</span>
                          <span title={new Date(item.uploaded).toLocaleString()}>{timeago(item.uploaded)}</span>
                        </div>
                        <p
                          className="mt-2 truncate rounded-lg bg-secondary px-2.5 py-1.5 font-mono text-[11px] text-neutral-600 dark:text-neutral-300"
                          title={item.url}
                        >
                          {item.url}
                        </p>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => copyText(item.url, `url:${item.key}`)}
                          className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-medium transition ${
                            urlCopied
                              ? "bg-emerald-500 text-white"
                              : "bg-theme text-white hover:bg-theme-hover active:bg-theme-active"
                          }`}
                        >
                          <i className={urlCopied ? "ri-check-line" : "ri-link"} />
                          {urlCopied ? t("media.copied") : t("media.copy_url")}
                        </button>
                        <button
                          type="button"
                          onClick={() => copyText(buildEmbedSnippet(item), `embed:${item.key}`)}
                          className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-medium transition ${
                            embedCopied
                              ? "bg-emerald-500 text-white"
                              : "bg-secondary t-primary hover:bg-neutral-200 dark:hover:bg-neutral-700"
                          }`}
                        >
                          <i className={embedCopied ? "ri-check-line" : "ri-code-s-slash-line"} />
                          {embedCopied ? t("media.copied") : t("media.copy_embed")}
                        </button>
                        {autoDeleteAfterDownload ? (
                          <button
                            type="button"
                            disabled={Boolean(downloadingKeys[item.key])}
                            onClick={() => handleDownloadItem(item)}
                            className="inline-flex items-center gap-1 rounded-xl bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-700 transition hover:bg-amber-500/25 disabled:opacity-50 dark:text-amber-300"
                          >
                            <i className={downloadingKeys[item.key] ? "ri-loader-4-line animate-spin" : "ri-download-2-line"} />
                            {downloadingKeys[item.key] ? t("media.downloading") : t("media.download_and_delete")}
                          </button>
                        ) : (
                          <a
                            href={item.downloadUrl}
                            download={item.name}
                            className="inline-flex items-center gap-1 rounded-xl bg-secondary px-3 py-1.5 text-xs font-medium t-primary transition hover:bg-neutral-200 dark:hover:bg-neutral-700"
                          >
                            <i className="ri-download-2-line" />
                            {t("media.download")}
                          </a>
                        )}
                        <div className="flex-1" />
                        <button
                          type="button"
                          onClick={() => handleDelete(item)}
                          title={t("delete.title")}
                          aria-label={t("delete.title")}
                          className="inline-flex items-center justify-center rounded-xl bg-secondary px-2.5 py-1.5 text-xs font-medium text-red-500 transition hover:bg-red-500/10"
                        >
                          <i className="ri-delete-bin-line" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <AlertUI />
      <ConfirmUI />
    </>
  );
}
