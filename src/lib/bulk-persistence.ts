import { browserStorage } from "./browser-storage.ts";
import {
  createBulkItems,
  DEFAULT_BULK_OPTIONS,
  type BulkItem,
  type BulkItemStatus,
  type BulkQualityPreset,
  type BulkQueueOptions,
} from "./bulk-download.ts";
import { normalizeCollectionLimit, PLAYLIST_DEFAULT_LIMIT } from "./playlist-pagination.ts";
import { DEFAULT_OUTPUT_TEMPLATE } from "./output-template.ts";

export type BulkQueueSnapshot = {
  version: 1;
  updatedAt: number;
  items: BulkItem[];
  globalPreset: BulkQualityPreset;
  expandPlaylists: boolean;
  playlistLimit: number;
  outputTemplate: string;
  queueOptions: BulkQueueOptions;
};

const QUEUE_KEY_PREFIX = "velo-bulk-queue:";
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const VALID_PRESETS = new Set<BulkQualityPreset>(["4k", "1080p", "720p", "360p", "audio", "transcript"]);
const VALID_STATUSES = new Set<BulkItemStatus>([
  "pending",
  "resolving",
  "ready",
  "downloading",
  "completed",
  "failed",
  "skipped",
]);

function coercePreset(value: unknown, fallback: BulkQualityPreset): BulkQualityPreset {
  return typeof value === "string" && VALID_PRESETS.has(value as BulkQualityPreset)
    ? value as BulkQualityPreset
    : fallback;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function intOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : null;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(min, Math.min(max, number));
}

function normalizeStatus(value: unknown): BulkItemStatus {
  return typeof value === "string" && VALID_STATUSES.has(value as BulkItemStatus)
    ? value as BulkItemStatus
    : "pending";
}

function normalizeItem(value: unknown): BulkItem | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || !VIDEO_ID_RE.test(raw.id)) return null;
  const preset = coercePreset(raw.preset, "1080p");
  const [base] = createBulkItems([raw.id], preset);
  let status = normalizeStatus(raw.status);
  let progress = clampInt(raw.progress, 0, 0, 100);
  if (status === "downloading" || status === "resolving") {
    // Reloading cannot complete a partial browser download. Make the item
    // honestly retryable instead of preserving a stale in-flight state.
    status = "ready";
    progress = 0;
  }
  if (status === "completed") progress = 100;
  const skipReason = raw.skipReason === "manual" || raw.skipReason === "archive" || raw.skipReason === "picker"
    ? raw.skipReason
    : null;
  return {
    ...base,
    title: text(raw.title),
    author: text(raw.author),
    channelId: text(raw.channelId),
    duration: intOrNull(raw.duration),
    durationFormatted: text(raw.durationFormatted),
    thumbnail: text(raw.thumbnail) ?? base.thumbnail,
    status,
    progress,
    sizeFormatted: text(raw.sizeFormatted),
    filename: text(raw.filename),
    downloadUrl: null,
    error: text(raw.error),
    retryCount: clampInt(raw.retryCount, 0, 0, 99),
    selected: raw.selected !== false,
    customFilename: text(raw.customFilename),
    collectionTitle: text(raw.collectionTitle),
    collectionIndex: intOrNull(raw.collectionIndex),
    forceRedownload: raw.forceRedownload === true,
    skipReason,
  };
}

export function normalizeBulkQueueItems(value: unknown): BulkItem[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, BulkItem>();
  for (const raw of value) {
    const item = normalizeItem(raw);
    if (item && !byId.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()];
}

function normalizeQueueOptions(value: unknown): BulkQueueOptions {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    sanitizationMode: raw.sanitizationMode === "ascii-slug" || raw.sanitizationMode === "windows-strict"
      ? raw.sanitizationMode : "standard",
    maxConcurrency: clampInt(raw.maxConcurrency, DEFAULT_BULK_OPTIONS.maxConcurrency, 1, 4),
    staggerDelayMs: clampInt(raw.staggerDelayMs, DEFAULT_BULK_OPTIONS.staggerDelayMs, 0, 10_000),
    maxRetries: clampInt(raw.maxRetries, DEFAULT_BULK_OPTIONS.maxRetries, 0, 5),
    retryBaseDelayMs: clampInt(raw.retryBaseDelayMs, DEFAULT_BULK_OPTIONS.retryBaseDelayMs, 0, 30_000),
  };
}

export function serializeBulkQueueSnapshot(snapshot: BulkQueueSnapshot): string {
  return JSON.stringify({
    ...snapshot,
    version: 1,
    // Do not persist ephemeral stream choices. Old queue versions may contain
    // an itag selected for another preset. Re-resolve on the next download.
    items: snapshot.items.map((row) => ({ ...row, resolvedPreset: undefined })),
  });
}

export function parseBulkQueueSnapshot(rawText: string | null): BulkQueueSnapshot | null {
  if (!rawText) return null;
  try {
    const raw = JSON.parse(rawText) as Record<string, unknown>;
    if (raw.version !== 1) return null;
    return {
      version: 1,
      updatedAt: clampInt(raw.updatedAt, 0, 0, Number.MAX_SAFE_INTEGER),
      items: normalizeBulkQueueItems(raw.items),
      globalPreset: coercePreset(raw.globalPreset, "1080p"),
      expandPlaylists: typeof raw.expandPlaylists === "boolean" ? raw.expandPlaylists : true,
      playlistLimit: normalizeCollectionLimit(
        typeof raw.playlistLimit === "number" ? raw.playlistLimit : PLAYLIST_DEFAULT_LIMIT,
      ),
      outputTemplate: typeof raw.outputTemplate === "string" && raw.outputTemplate.trim()
        ? raw.outputTemplate.slice(0, 300)
        : DEFAULT_OUTPUT_TEMPLATE,
      queueOptions: normalizeQueueOptions(raw.queueOptions),
    };
  } catch {
    return null;
  }
}

export function bulkQueueStorageKey(ownerId: string): string {
  return `${QUEUE_KEY_PREFIX}${ownerId || "guest"}`;
}

export function readPersistedBulkQueue(ownerId: string, storage = browserStorage()): BulkQueueSnapshot | null {
  return parseBulkQueueSnapshot(storage.getItem(bulkQueueStorageKey(ownerId)));
}

export function writePersistedBulkQueue(
  ownerId: string,
  snapshot: BulkQueueSnapshot,
  storage = browserStorage(),
): boolean {
  try {
    // browserStorage falls back to memory when localStorage is blocked.
    if (typeof window !== "undefined" && storage === browserStorage() && storage !== window.localStorage) return false;
    storage.setItem(bulkQueueStorageKey(ownerId), serializeBulkQueueSnapshot(snapshot));
    return true;
  } catch {
    return false;
  }
}
