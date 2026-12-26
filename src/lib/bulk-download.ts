/**
 * Velo Bulk & Batch Download Engine
 * - Robust URL extraction (watch, shorts, embed, youtu.be, playlists)
 * - Anti-throttling concurrency control (staggered bursts, max concurrency limits)
 * - Rate-limit backoff & auto-retry ladder
 * - Export formats: yt-dlp script, curl batch, text list, JSON
 */

import { audioTracksFromFormats } from "./audio-tracks.ts";
import { pickMergedPreset, savedExt } from "./youtube-format.ts";
import type { FilenameSanitizationMode } from "./output-template.ts";
import type { VideoFormat, VideoPreset } from "./youtube-types.ts";
import { buildPresets, parseVideoId, parsePlaylistId, youtubeWatchUrl } from "./youtube.ts";
import { channelRefKey, channelRefUrl, parseChannelInput } from "./youtube-channel.ts";

export type BulkQualityPreset = "4k" | "1080p" | "720p" | "360p" | "audio" | "transcript";

export type BulkItemStatus =
  | "pending"
  | "resolving"
  | "ready"
  | "downloading"
  | "completed"
  | "failed"
  | "skipped";

export type BulkItem = {
  id: string; // YouTube Video ID (11 chars)
  url: string;
  title: string | null;
  author: string | null;
  channelId?: string | null;
  duration: number | null;
  durationFormatted: string | null;
  thumbnail: string | null;
  status: BulkItemStatus;
  progress: number; // 0 to 100
  preset: BulkQualityPreset;
  sizeFormatted: string | null;
  filename: string | null;
  downloadUrl: string | null;
  error: string | null;
  retryCount: number;
  /** Runtime-only. Fresh metadata is required after restoring an older queue. */
  resolvedPreset?: VideoPreset;
  metadataRequest?: symbol;
  selectedItag: number | null;
  selectedAudioItag: number | null;
  /** Ordering/source metadata retained so filename templates can number collection items. */
  collectionTitle?: string | null;
  collectionIndex?: number | null;
  /** Whether the row is included in queue runs and bulk exports. Undefined means selected. */
  selected?: boolean;
  /** Explicit user override for one archived copy; archive skips still win without it. */
  forceRedownload?: boolean;
  /** Optional per-item custom filename stem override (replaces template when set). */
  customFilename?: string | null;
  skipReason?: "manual" | "archive" | "picker" | null;
};

const HEIGHT_LIMITS = { "4k": 2160, "1080p": 1080, "720p": 720, "360p": 360 } as const;

/** Preset names such as "quick" or "hd" are not resolution guarantees. */
export function resolveBulkPreset(
  preset: BulkQualityPreset,
  presets: VideoPreset[],
  formats: VideoFormat[] = [],
): VideoPreset | undefined {
  if (preset === "transcript") return undefined;
  // Choose the spoken track before choosing its codec family. A dubbed AAC
  // stream must not displace an original Opus track just because AAC is
  // preferred for MP4. Rebuild only when the menu includes alternate audio.
  const tracks = audioTracksFromFormats(formats);
  const originals = formats.filter((format) => format.kind !== "audio" ||
    (format.isOriginal && !format.isDubbed && !format.isAutoDubbed && !format.isDescriptive));
  if (originals.length !== formats.length) {
    formats = originals;
    presets = buildPresets(formats);
  }
  const withOriginalTrack = (target?: VideoPreset) => {
    const audioItag = target?.kind === "audio" ? target.itag : target?.audioItag;
    if (!audioItag || !target) return target;
    const original = formats.find((format) => format.kind === "audio" && format.itag === audioItag && format.isOriginal);
    const id = original?.formatId?.replace(/-dashy$/, "");
    // Bulk metadata deliberately skips enrichment. Returning no resolved
    // choice makes the worker enrich only a selected multi-track video at
    // save time. If that also fails, never guess an enumerated track ID.
    if (tracks.length > 1 && !id) return undefined;
    if (!original || !id?.startsWith(`${audioItag}-`)) return target;
    return { ...target, formatTrack: { language: original.language, ids: { [audioItag]: id } } };
  };
  if (preset === "audio") return withOriginalTrack(presets.find((candidate) => candidate.kind === "audio"));
  let best: VideoPreset | undefined;
  for (const candidate of presets) {
    if (candidate.kind === "audio" || (!candidate.hasAudio && !candidate.audioItag)) continue;
    if (!candidate.height || candidate.height > HEIGHT_LIMITS[preset]) continue;
    if (!best || candidate.height > (best.height ?? 0)) best = candidate;
  }
  // The compact preset menu omits some resolutions (e.g. Quick can be
  // 720p when a 360p file has no known size). Recover those from raw formats.
  const limit = HEIGHT_LIMITS[preset];
  const min = (best?.height ?? 0) + 1;
  if (min <= limit && formats.length) {
    const raw = pickMergedPreset(formats, preset, (height) => `${height}p`, min, limit);
    if (raw) return withOriginalTrack(raw);
  }
  return withOriginalTrack(best);
}

/** The same exact stream pair and track must be used for saving and Recent. */
export function bulkMediaChoice(target: VideoPreset) {
  const exact = true;
  return {
    request: { preset: { ...target, exact }, audioTrack: target.formatTrack },
    history: { exact, audioItag: target.audioItag, audioTrack: target.formatTrack },
  };
}

/** The extension a bulk save arrives with, for previews and the save picker. */
export function bulkSavedExt(target?: VideoPreset): string | undefined {
  if (!target) return undefined;
  const { preset, audioTrack } = bulkMediaChoice(target).request;
  return savedExt(preset, audioTrack);
}

export function withBulkPreset(item: BulkItem, preset: BulkQualityPreset): BulkItem {
  if (item.status === "downloading" || item.status === "completed" || item.preset === preset) return item;
  return {
    ...item,
    preset,
    status: item.status === "failed" || item.status === "skipped" ? "ready" : item.status,
    progress: 0,
    error: null,
    retryCount: 0,
    skipReason: null,
    forceRedownload: false,
    resolvedPreset: undefined,
    selectedItag: null,
    selectedAudioItag: null,
    filename: null,
    sizeFormatted: null,
  };
}

export function bulkFormatFlag(preset: BulkQualityPreset): string {
  if (preset === "audio") return '-f "bestaudio/best" -x --audio-format m4a';
  if (preset === "transcript") return "--write-subs --write-auto-subs --sub-lang en --skip-download";
  const limit = HEIGHT_LIMITS[preset];
  return `-f "bestvideo[height<=${limit}]+bestaudio/best[height<=${limit}]" --merge-output-format mp4`;
}

export type BulkExtractionResult = {
  videoIds: string[];
  playlistIds: string[];
  channelInputs: string[];
  totalUnique: number;
};

/** Status for a user-aborted bulk save. Picker cancellation must not be
 * rediscovered as `ready` by the running queue, or the picker immediately
 * reopens; a queue pause remains resumable. */
export function bulkAbortStatus(opts: {
  readonly pickerCancelled: boolean;
  readonly signal?: AbortSignal;
}): "ready" | "skipped" {
  return opts.pickerCancelled && !opts.signal?.aborted ? "skipped" : "ready";
}

/**
 * Parses freeform text, multi-line pastes, CSVs, or JSON and extracts unique YouTube Video and Playlist IDs.
 */
export function extractYoutubeLinks(rawText: string): BulkExtractionResult {
  if (!rawText || typeof rawText !== "string") {
    return { videoIds: [], playlistIds: [], channelInputs: [], totalUnique: 0 };
  }

  const videoIdSet = new Set<string>();
  const playlistIdSet = new Set<string>();
  const channelInputMap = new Map<string, string>();

  // Split by line breaks, commas, spaces, tabs, or quotes
  const tokens = rawText
    .split(/[\r\n,\t\s"';<>()\x5b\x5d]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  for (const token of tokens) {
    // 1. Try playlist match
    const playlistId = parsePlaylistId(token);
    if (playlistId && !playlistIdSet.has(playlistId)) {
      playlistIdSet.add(playlistId);
    }

    // 2. Try channel match. Keep the canonical URL so handle/user/vanity
    // inputs remain resolvable after the freeform paste is discarded.
    const channelRef = parseChannelInput(token);
    if (channelRef) {
      channelInputMap.set(channelRefKey(channelRef), channelRefUrl(channelRef));
    }

    // 3. Try video match
    const videoId = parseVideoId(token);
    if (videoId && !videoIdSet.has(videoId)) {
      videoIdSet.add(videoId);
    }
  }

  // Also run global regex over raw string in case tokens were merged
  // `watch?…&v=` scans only within one URL (the tokenizer's delimiters). A bare
  // `.+` ran to the end of the line from every `watch?`: quadratic, so a long
  // one-line paste of playlist-item links froze the tab on each keystroke.
  const genericVideoRe =
    /(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|shorts\/|watch\?v=|watch\?[^\s,"';<>()[\]#]*&v=))([\w-]{11})/gi;
  let match: RegExpExecArray | null;
  while ((match = genericVideoRe.exec(rawText)) !== null) {
    const vid = match[1];
    if (vid && vid.length === 11) {
      videoIdSet.add(vid);
    }
  }

  const genericListRe = /[?&]list=([a-zA-Z0-9_-]{10,50})/gi;
  while ((match = genericListRe.exec(rawText)) !== null) {
    const lid = match[1];
    if (lid && parsePlaylistId(lid)) {
      playlistIdSet.add(lid);
    }
  }

  return {
    videoIds: Array.from(videoIdSet),
    playlistIds: Array.from(playlistIdSet),
    channelInputs: Array.from(channelInputMap.values()),
    totalUnique: videoIdSet.size,
  };
}

/**
 * Creates initial BulkItem objects from a list of video IDs
 */
export function createBulkItems(
  videoIds: string[],
  defaultPreset: BulkQualityPreset = "1080p",
): BulkItem[] {
  return videoIds.map((id) => ({
    id,
    url: youtubeWatchUrl(id),
    title: null,
    author: null,
    duration: null,
    durationFormatted: null,
    thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    status: "pending",
    progress: 0,
    preset: defaultPreset,
    sizeFormatted: null,
    filename: null,
    downloadUrl: null,
    error: null,
    retryCount: 0,
    selectedItag: null,
    selectedAudioItag: null,
    selected: true,
  }));
}

const VALID_PRESETS: BulkQualityPreset[] = ["4k", "1080p", "720p", "360p", "audio", "transcript"];

function coercePreset(value: unknown, fallback: BulkQualityPreset): BulkQualityPreset {
  return typeof value === "string" && (VALID_PRESETS as string[]).includes(value)
    ? (value as BulkQualityPreset)
    : fallback;
}

export type BulkImportResult = {
  items: BulkItem[];
  error: string | null;
};

/**
 * Import a batch manifest previously produced by exportBatchJson (or any JSON
 * array of `{ url | id, preset?, title?, author? }`). Preserves per-item preset
 * and any known metadata so a saved queue round-trips, unlike a raw URL paste.
 * Falls back to plain link extraction when the text is not our JSON shape.
 */
export function importBatchJson(text: string, defaultPreset: BulkQualityPreset = "1080p"): BulkImportResult {
  const trimmed = text?.trim() ?? "";
  if (!trimmed) return { items: [], error: "Nothing to import." };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Not JSON — fall back to link extraction so a pasted URL list still works.
    const { videoIds } = extractYoutubeLinks(trimmed);
    if (!videoIds.length) return { items: [], error: "No videos found in that text." };
    return { items: createBulkItems(videoIds, defaultPreset), error: null };
  }

  const rows = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { items?: unknown[] })?.items) ? (parsed as { items: unknown[] }).items : null;
  if (!rows) return { items: [], error: "Expected a JSON array of items." };

  const byId = new Map<string, BulkItem>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const source = typeof record.url === "string" ? record.url : typeof record.id === "string" ? record.id : "";
    const id = parseVideoId(source);
    if (!id || byId.has(id)) continue;
    const [item] = createBulkItems([id], coercePreset(record.preset, defaultPreset));
    if (typeof record.title === "string") item.title = record.title;
    if (typeof record.author === "string") item.author = record.author;
    if (typeof record.customFilename === "string") item.customFilename = record.customFilename;
    item.selected = record.selected !== false;
    byId.set(id, item);
  }

  if (!byId.size) return { items: [], error: "No valid YouTube videos in that manifest." };
  return { items: [...byId.values()], error: null };
}

/**
 * Configuration for concurrency, staggering, and rate-limit mitigation
 */
export type BulkQueueOptions = {
  sanitizationMode?: FilenameSanitizationMode;
  maxConcurrency: number; // default 2 (safe against YouTube 429)
  staggerDelayMs: number; // default 1800ms between starting successive downloads
  maxRetries: number; // default 2
  retryBaseDelayMs: number; // default 2500ms
};

export const DEFAULT_BULK_OPTIONS: BulkQueueOptions = {
  maxConcurrency: 2,
  staggerDelayMs: 1800,
  maxRetries: 2,
  retryBaseDelayMs: 2500,
};

/**
 * Exports batch items as an executable bash shell script using optimal yt-dlp commands
 */
export function exportYtdlpBatchScript(items: BulkItem[]): string {
  const activeItems = items.filter((item) => item.status !== "skipped" && item.selected !== false);
  const lines: string[] = [
    "#!/usr/bin/env bash",
    "# Velo - Generated Bulk Media Ingest Script",
    "# Anti-throttling: using direct copy-mux and rate-limit safeguards",
    "set -euo pipefail",
    "",
    `echo "Starting batch download of ${activeItems.length} videos..."`,
    "mkdir -p ./velo_downloads",
    "cd ./velo_downloads",
    "",
  ];

  for (let i = 0; i < activeItems.length; i++) {
    const item = activeItems[i];
    const formatFlag = bulkFormatFlag(item.preset);

    lines.push(`echo "[${i + 1}/${activeItems.length}] Processing ${item.id}..."`);
    lines.push(
      `yt-dlp ${formatFlag} --concurrent-fragments 4 --extractor-retries 3 --fragment-retries 3 "${item.url}" || echo "Failed: ${item.id}"`,
    );
    lines.push("sleep 1.5");
    lines.push("");
  }

  lines.push('echo "All batch items completed!"');
  return lines.join("\n");
}

/**
 * Exports batch items as a clean list of URLs for IDM, JDownloader, aria2, or curl
 */
export function exportUrlList(items: BulkItem[]): string {
  return items
    .filter((item) => item.status !== "skipped" && item.selected !== false)
    .map((item) => item.url)
    .join("\n");
}

/**
 * Exports batch items as structured JSON
 */
export function exportBatchJson(items: BulkItem[]): string {
  const exportable = items.map((item) => ({
    id: item.id,
    url: item.url,
    title: item.title,
    author: item.author,
    duration: item.duration,
    preset: item.preset,
    selected: item.selected !== false,
    status: item.status,
    filename: item.filename,
    customFilename: item.customFilename,
    error: item.error,
  }));
  return JSON.stringify(exportable, null, 2);
}

/**
 * Helper to calculate total queue stats
 */
export function calculateQueueStats(items: BulkItem[]) {
  const total = items.length;
  const completed = items.filter((i) => i.status === "completed").length;
  const failed = items.filter((i) => i.status === "failed").length;
  const downloading = items.filter((i) => i.status === "downloading").length;
  const pending = items.filter((i) => i.status === "pending" || i.status === "resolving").length;
  const ready = items.filter((i) => i.status === "ready").length;
  const skipped = items.filter((i) => i.status === "skipped").length;
  const selectedItems = items.filter((i) => i.selected !== false);
  const selected = selectedItems.length;
  const selectedOutputs = selectedItems.filter((item) => item.status !== "skipped").length;
  const selectedCompleted = selectedItems.filter((i) => i.status === "completed").length;
  const selectedFailed = selectedItems.filter((i) => i.status === "failed").length;
  const hasSelectedWork = selectedItems.some(
    (i) =>
      i.status === "pending" || i.status === "resolving" || i.status === "ready" || i.status === "failed",
  );

  const totalProgress =
    selectedOutputs > 0
      ? Math.round(
          selectedItems.reduce((sum, item) => {
            if (item.status === "completed") return sum + 100;
            if (item.status === "failed" || item.status === "skipped") return sum + 0;
            return sum + (item.progress || 0);
          }, 0) / selectedOutputs,
        )
      : 0;

  return {
    total,
    completed,
    failed,
    downloading,
    pending,
    ready,
    skipped,
    selected,
    selectedOutputs,
    selectedCompleted,
    selectedFailed,
    hasSelectedWork,
    totalProgress,
    isAllDone: selected > 0 && selectedItems.every((item) => ["failed", "completed", "skipped"].includes(item.status)),
  };
}

/** Pause/drain must not leave a retry, stagger or readiness timer running. */
export function waitForQueueDelay(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || delay <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, delay);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}
