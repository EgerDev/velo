import type { BulkItem, BulkItemStatus, BulkQualityPreset } from "./bulk-download.ts";
import { DEFAULT_OUTPUT_TEMPLATE, renderOutputTemplate } from "./output-template.ts";

export type BulkStatusTab = "all" | "pending" | "active" | "completed" | "failed" | "skipped";
export type BulkSortMode = "manual" | "title" | "author" | "duration-desc" | "duration-asc" | "status";

const STATUS_ORDER: Record<BulkItemStatus, number> = {
  downloading: 0,
  resolving: 1,
  ready: 2,
  pending: 3,
  failed: 4,
  skipped: 5,
  completed: 6,
};

export type BulkFilterOptions = {
  query?: string;
  status?: BulkStatusTab;
  hideShorts?: boolean;
  minDurationSec?: number | null;
  maxDurationSec?: number | null;
  titleRegex?: string;
};

export function filterBulkItems(
  items: BulkItem[],
  opts: BulkFilterOptions,
): BulkItem[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  const tab = opts.status ?? "all";
  let regex: RegExp | null = null;
  if (opts.titleRegex?.trim()) {
    try {
      regex = new RegExp(opts.titleRegex.trim(), "i");
    } catch {
      regex = null;
    }
  }
  return items.filter((item) => {
    if (tab === "pending" && item.status !== "pending" && item.status !== "ready" && item.status !== "resolving") {
      return false;
    }
    if (tab === "active" && item.status !== "downloading") return false;
    if (tab === "completed" && item.status !== "completed") return false;
    if (tab === "failed" && item.status !== "failed") return false;
    if (tab === "skipped" && item.status !== "skipped") return false;
    if (opts.hideShorts && item.duration != null && item.duration <= 62) return false;
    if (opts.minDurationSec != null && opts.minDurationSec > 0 && item.duration != null && item.duration < opts.minDurationSec) {
      return false;
    }
    if (opts.maxDurationSec != null && opts.maxDurationSec > 0 && item.duration != null && item.duration > opts.maxDurationSec) {
      return false;
    }
    if (regex && !regex.test(item.title ?? item.id)) return false;
    if (!q) return true;
    return (
      (item.title ?? "").toLowerCase().includes(q) ||
      (item.author ?? "").toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      (item.collectionTitle ?? "").toLowerCase().includes(q)
    );
  });
}

export function sortBulkItems(items: BulkItem[], mode: BulkSortMode): BulkItem[] {
  if (mode === "manual") return items;
  const copy = [...items];
  copy.sort((a, b) => {
    if (mode === "title") return (a.title ?? a.id).localeCompare(b.title ?? b.id);
    if (mode === "author") return (a.author ?? "").localeCompare(b.author ?? "");
    if (mode === "duration-desc") return (b.duration ?? -1) - (a.duration ?? -1);
    if (mode === "duration-asc") return (a.duration ?? Infinity) - (b.duration ?? Infinity);
    return (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9);
  });
  return copy;
}

export function moveBulkItem(items: BulkItem[], id: string, direction: "up" | "down"): BulkItem[] {
  const idx = items.findIndex((i) => i.id === id);
  if (idx < 0) return items;
  const target = direction === "up" ? idx - 1 : idx + 1;
  if (target < 0 || target >= items.length) return items;
  const copy = [...items];
  const [moved] = copy.splice(idx, 1);
  copy.splice(target, 0, moved);
  return copy;
}

/**
 * Parses 1-based range selectors such as `"1-5, 8, 12-15"` into sorted 0-based indices
 * clamped within `[0, total - 1]`. Also supports `"odd"`, `"even"`, and `"all"`.
 */
export function parseRangeExpression(expr: string, total: number): number[] {
  if (total <= 0) return [];
  const trimmed = expr.trim().toLowerCase();
  if (!trimmed) return [];
  if (trimmed === "all") return Array.from({ length: total }, (_, i) => i);
  if (trimmed === "odd") return Array.from({ length: total }, (_, i) => i).filter((i) => (i + 1) % 2 === 1);
  if (trimmed === "even") return Array.from({ length: total }, (_, i) => i).filter((i) => (i + 1) % 2 === 0);

  const out = new Set<number>();
  for (const part of trimmed.split(/[,\s;]+/).filter(Boolean)) {
    const rangeMatch = part.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const rawA = Number(rangeMatch[1]);
      const rawB = Number(rangeMatch[2]);
      const lo = Math.max(1, Math.min(rawA, rawB));
      const hi = Math.min(total, Math.max(rawA, rawB));
      for (let n = lo; n <= hi; n++) {
        out.add(n - 1);
      }
      continue;
    }
    const single = Number(part);
    if (Number.isInteger(single) && single >= 1 && single <= total) {
      out.add(single - 1);
    }
  }
  return [...out].sort((a, b) => a - b);
}

const PRESET_MB_PER_MIN: Record<BulkQualityPreset, number> = {
  "4k": 90,
  "1080p": 25,
  "720p": 12,
  "360p": 4.5,
  audio: 1.5,
  transcript: 0.05,
};

function parseSizeMb(sizeFormatted: string | null): number | null {
  if (!sizeFormatted) return null;
  const m = sizeFormatted.match(/([\d.]+)\s*(gb|mb|kb)/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = m[2].toLowerCase();
  if (unit === "gb") return n * 1024;
  if (unit === "kb") return n / 1024;
  return n;
}

export type QueueBacklogEstimate = {
  selectedCount: number;
  remainingCount: number;
  totalDurationSec: number;
  estimatedMb: number;
};

/** Estimate total runtime and approximate disk footprint for selected remaining queue items. */
export function estimateQueueBacklog(items: BulkItem[]): QueueBacklogEstimate {
  let selectedCount = 0;
  let remainingCount = 0;
  let totalDurationSec = 0;
  let estimatedMb = 0;

  for (const item of items) {
    if (item.selected === false) continue;
    selectedCount += 1;
    if (item.status === "completed" || item.status === "skipped") continue;
    remainingCount += 1;
    const dur = item.duration ?? 0;
    totalDurationSec += dur;
    const parsedMb = parseSizeMb(item.sizeFormatted);
    if (parsedMb != null) {
      estimatedMb += parsedMb;
    } else if (dur > 0) {
      estimatedMb += (dur / 60) * (PRESET_MB_PER_MIN[item.preset] ?? 15);
    }
  }
  return {
    selectedCount,
    remainingCount,
    totalDurationSec: Math.round(totalDurationSec),
    estimatedMb: Math.round(estimatedMb * 10) / 10,
  };
}

/** Export selected/active queue items as an extended M3U8 playlist for VLC/mpv. */
export function exportM3u8Playlist(items: BulkItem[]): string {
  const active = items.filter((i) => i.status !== "skipped" && i.selected !== false);
  const lines = ["#EXTM3U", "#PLAYLIST:Velo Queue"];
  for (const item of active) {
    const dur = item.duration != null ? Math.round(item.duration) : -1;
    const label = [item.author, item.title || item.id].filter(Boolean).join(" - ").replace(/[\r\n]/g, " ");
    lines.push(`#EXTINF:${dur},${label}`);
    lines.push(item.url);
  }
  return lines.join("\n") + "\n";
}

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Export queue metadata as RFC-4180 CSV. */
export function exportQueueCsv(items: BulkItem[]): string {
  const header = "index,id,title,author,duration_sec,preset,status,selected,url";
  const rows = items.map((item, idx) =>
    [
      idx + 1,
      item.id,
      item.title ?? "",
      item.author ?? "",
      item.duration ?? "",
      item.preset,
      item.status,
      item.selected !== false ? "true" : "false",
      item.url,
    ]
      .map(csvCell)
      .join(","),
  );
  return [header, ...rows].join("\n") + "\n";
}

/** Deduplicate queue items by video ID (preserving first occurrence) and optionally drop skipped rows. */
export function dedupeBulkItems(
  items: BulkItem[],
  opts: { dropSkipped?: boolean } = {},
): { items: BulkItem[]; removedCount: number } {
  const seen = new Set<string>();
  const out: BulkItem[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    if (opts.dropSkipped && item.status === "skipped") continue;
    seen.add(item.id);
    out.push(item);
  }
  return { items: out, removedCount: items.length - out.length };
}

/** Step down to the next safer preset when retrying failed high-res downloads. */
export function fallbackBulkPreset(preset: BulkQualityPreset): BulkQualityPreset {
  switch (preset) {
    case "4k": return "1080p";
    case "1080p": return "720p";
    case "720p": return "360p";
    default: return preset;
  }
}

export type DryRunRow = {
  id: string;
  preset: BulkQualityPreset;
  resolvedFilename: string;
  estimatedMb: number | null;
  willSkip: boolean;
  reason: string | null;
};

/** Pre-flight dry-run preview showing exact resolved filenames & skips before running downloads. */
export function buildQueueDryRunPreview(
  items: BulkItem[],
  outputTemplate = DEFAULT_OUTPUT_TEMPLATE,
): DryRunRow[] {
  return items.map((item, idx) => {
    const ext = item.preset === "audio" ? "m4a" : item.preset === "transcript" ? "srt" : "mp4";
    const custom = item.customFilename?.trim();
    const resolvedFilename = custom
      ? `${custom.replace(/[/\\?%*:|"<>]/g, "_").replace(/\.[a-z0-9]{1,5}$/i, "")}.${ext}`
      : renderOutputTemplate(outputTemplate, {
          title: item.title || `video-${item.id}`,
          id: item.id,
          author: item.author || "YouTube",
          ext,
          preset: item.preset,
          index: item.collectionIndex ?? idx + 1,
          playlist: item.collectionTitle ?? null,
        });
    const parsedMb = parseSizeMb(item.sizeFormatted);
    const estimatedMb = parsedMb ?? (item.duration ? Math.round((item.duration / 60) * (PRESET_MB_PER_MIN[item.preset] ?? 15) * 10) / 10 : null);
    const willSkip = item.selected === false || item.status === "completed" || item.status === "skipped";
    const reason =
      item.selected === false
        ? "Unselected"
        : item.status === "completed"
          ? "Already done"
          : item.status === "skipped"
            ? item.skipReason === "archive"
              ? "In download archive"
              : "Skipped"
            : null;
    return { id: item.id, preset: item.preset, resolvedFilename, estimatedMb, willSkip, reason };
  });
}

/** Export a Windows PowerShell (.ps1) yt-dlp batch script for selected queue items. */
export function exportPowerShellBatchScript(items: BulkItem[]): string {
  const active = items.filter((i) => i.selected !== false && i.status !== "skipped");
  const lines = [
    "# Velo Batch Download Script (PowerShell)",
    "$ErrorActionPreference = 'Continue'",
    "",
  ];
  for (const item of active) {
    const url = item.url.replace(/'/g, "''");
    const fmt =
      item.preset === "audio"
        ? "-x --audio-format mp3"
        : item.preset === "transcript"
          ? "--skip-download --write-subs --write-auto-subs --sub-format srt"
          : item.preset === "4k"
            ? '-f "bestvideo[height<=2160]+bestaudio/best"'
            : item.preset === "720p"
              ? '-f "bestvideo[height<=720]+bestaudio/best"'
              : item.preset === "360p"
                ? '-f "bestvideo[height<=360]+bestaudio/best"'
                : '-f "bestvideo[height<=1080]+bestaudio/best"';
    lines.push(`yt-dlp ${fmt} --sleep-interval 2 --max-sleep-interval 5 '${url}'`);
  }
  return lines.join("\n") + "\n";
}

/** Build a shareable Velo Bulk deep-link encoding selected video IDs (`?tab=bulk&batch=...`). */
export function buildShareableBatchLink(origin: string, items: BulkItem[], maxIds = 40): string {
  const ids = items
    .filter((i) => i.selected !== false)
    .map((i) => i.id)
    .slice(0, maxIds);
  const base = origin.replace(/\/+$/, "");
  return `${base}/?tab=bulk&batch=${encodeURIComponent(ids.join(","))}`;
}

export type SmartQueueRule = {
  id: string;
  label: string;
  condition: "long" | "shorts" | "music" | "lecture" | "regex";
  pattern?: string;
  action: { type: "preset"; preset: BulkQualityPreset } | { type: "deselect" } | { type: "select" };
};

export const BUILTIN_SMART_QUEUE_RULES: SmartQueueRule[] = [
  { id: "long-audio", label: "Long (>30m) → Audio", condition: "long", action: { type: "preset", preset: "audio" } },
  { id: "skip-shorts", label: "Shorts (≤62s) → Deselect", condition: "shorts", action: { type: "deselect" } },
  { id: "music-audio", label: "Music/Mix titles → Audio", condition: "music", action: { type: "preset", preset: "audio" } },
  { id: "lecture-720", label: "Course/Lecture → 720p", condition: "lecture", action: { type: "preset", preset: "720p" } },
];

/** Apply a smart auto-rule across non-active queue items (returning updated list + match count). */
export function applySmartQueueRule(
  items: BulkItem[],
  rule: SmartQueueRule,
): { items: BulkItem[]; affectedCount: number } {
  let customRe: RegExp | null = null;
  if (rule.condition === "regex" && rule.pattern?.trim()) {
    try {
      customRe = new RegExp(rule.pattern.trim(), "i");
    } catch {
      return { items, affectedCount: 0 };
    }
  }
  const matches = (item: BulkItem): boolean => {
    const title = item.title ?? "";
    switch (rule.condition) {
      case "long":
        return item.duration != null && item.duration >= 1800;
      case "shorts":
        return (item.duration != null && item.duration <= 62) || /#shorts?\b/i.test(title) || item.url.includes("/shorts/");
      case "music":
        return /\b(?:official\s+(?:audio|music|lyric)|full\s+album|soundtrack|ost|lo-?fi|mix|remix|playlist|concert)\b/i.test(title);
      case "lecture":
        return /\b(?:lecture|course|tutorial|walkthrough|seminar|lesson|part\s*\d+|ep\.?\s*\d+)\b/i.test(title);
      case "regex":
        return customRe ? customRe.test(`${title} ${item.author ?? ""}`) : false;
    }
  };

  let affectedCount = 0;
  const next = items.map((item) => {
    if (item.status === "downloading" || item.status === "completed") return item;
    if (!matches(item)) return item;
    affectedCount += 1;
    if (rule.action.type === "deselect") return { ...item, selected: false };
    if (rule.action.type === "select") return { ...item, selected: true };
    return { ...item, preset: rule.action.preset };
  });
  return { items: next, affectedCount };
}

export type QueueFailureBreakdown = {
  rateLimit: number;
  authOrAge: number;
  unavailable: number;
  network: number;
  other: number;
  byPreset: Record<string, number>;
  topAuthors: Array<{ author: string; count: number }>;
};

/** Summarize preset distribution, top channels, and categorized failure causes across the queue. */
export function analyzeQueueBreakdown(items: BulkItem[]): QueueFailureBreakdown {
  let rateLimit = 0;
  let authOrAge = 0;
  let unavailable = 0;
  let network = 0;
  let other = 0;
  const byPreset: Record<string, number> = {};
  const authors = new Map<string, number>();

  for (const item of items) {
    byPreset[item.preset] = (byPreset[item.preset] ?? 0) + 1;
    if (item.author?.trim()) authors.set(item.author.trim(), (authors.get(item.author.trim()) ?? 0) + 1);
    if (item.status === "failed") {
      const err = (item.error ?? "").toLowerCase();
      if (/429|rate|throttl|too many|quota|bot/i.test(err)) rateLimit += 1;
      else if (/sign in|cookie|age|member|private|login|auth|403/i.test(err)) authOrAge += 1;
      else if (/unavailable|removed|deleted|blocked|404|copyright/i.test(err)) unavailable += 1;
      else if (/timeout|network|fetch|reset|aborted|socket|502|503|504/i.test(err)) network += 1;
      else other += 1;
    }
  }
  const topAuthors = [...authors.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([author, count]) => ({ author, count }));

  return { rateLimit, authOrAge, unavailable, network, other, byPreset, topAuthors };
}

/** Extract clean canonical YouTube URLs from messy prose, Markdown, emails, HTML, or JSON text. */
export function extractYoutubeLinksFromProse(raw: string): string[] {
  const found = new Set<string>();
  const urlRe = /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?[^\s"'<>)\]]+|shorts\/[A-Za-z0-9_-]{11}|live\/[A-Za-z0-9_-]{11}|embed\/[A-Za-z0-9_-]{11}|playlist\?[^\s"'<>)\]]+)|youtu\.be\/[A-Za-z0-9_-]{11}(?:\?[^\s"'<>)\]]+)?)/gi;
  for (const m of raw.matchAll(urlRe)) {
    const rawUrl = m[0].replace(/[.,;:!?]+$/, "");
    const normalized = rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`;
    const vid = normalized.match(/(?:[?&]v=|youtu\.be\/|\/(?:shorts|live|embed)\/)([A-Za-z0-9_-]{11})/);
    if (vid) {
      found.add(`https://www.youtube.com/watch?v=${vid[1]}`);
      continue;
    }
    const list = normalized.match(/[?&]list=([A-Za-z0-9_-]{10,})/);
    if (list) {
      found.add(`https://www.youtube.com/playlist?list=${list[1]}`);
    }
  }
  return [...found];
}

/** Reverse the order of queue items cleanly (useful for chronological oldest-first downloads). */
export function reverseBulkItems(items: BulkItem[]): BulkItem[] {
  return [...items].reverse();
}
