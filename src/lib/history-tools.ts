import type { HistoryItem } from "./history-store.ts";
import type { VideoCollection } from "./collections-store.ts";

export type HistoryFilterKind = "all" | "video" | "audio";

const AUDIO_EXTS = new Set(["m4a", "mp3", "opus", "ogg", "flac", "wav", "aac", "webm-audio"]);

export function isAudioHistoryItem(item: HistoryItem): boolean {
  const ext = (item.lastExt ?? "").toLowerCase();
  if (AUDIO_EXTS.has(ext)) return true;
  return /audio|mp3|m4a|opus|flac|wav|alac/i.test(item.lastPreset ?? "");
}

export function filterHistoryItems(
  items: HistoryItem[],
  opts: { query?: string; kind?: HistoryFilterKind } = {},
): HistoryItem[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  const kind = opts.kind ?? "all";
  return items.filter((item) => {
    const audio = isAudioHistoryItem(item);
    if (kind === "audio" && !audio) return false;
    if (kind === "video" && audio) return false;
    if (!q) return true;
    return (
      item.title.toLowerCase().includes(q) ||
      item.author.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      item.lastPreset.toLowerCase().includes(q) ||
      (item.note ?? "").toLowerCase().includes(q) ||
      (item.tags ?? []).some((t) => t.toLowerCase().includes(q.replace(/^#/, "")))
    );
  });
}

function csvCell(value: unknown): string {
  const str = value == null ? "" : String(value);
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function exportHistoryCsv(items: HistoryItem[]): string {
  const header = "id,title,author,duration_sec,preset,ext,downloaded_at,url";
  const rows = items.map((item) =>
    [
      item.id,
      item.title,
      item.author,
      item.duration ?? "",
      item.lastPreset,
      item.lastExt,
      new Date(item.downloadedAt).toISOString(),
      item.url,
    ]
      .map(csvCell)
      .join(","),
  );
  return [header, ...rows].join("\n") + "\n";
}

export function exportHistoryJson(items: HistoryItem[]): string {
  return JSON.stringify(items, null, 2);
}

export type LocalDownloadStats = {
  totalDownloads: number;
  videoCount: number;
  audioCount: number;
  totalDurationSec: number;
  uniqueChannels: number;
  last7DaysCount: number;
  topChannels: Array<{ author: string; count: number }>;
  formatBreakdown: Array<{ ext: string; count: number }>;
};

/** Compute local-only download telemetry from saved history. */
export function computeDownloadStats(items: HistoryItem[], nowMs = Date.now()): LocalDownloadStats {
  let videoCount = 0;
  let audioCount = 0;
  let totalDurationSec = 0;
  let last7DaysCount = 0;
  const channels = new Map<string, number>();
  const formats = new Map<string, number>();
  const weekCutoff = nowMs - 7 * 24 * 60 * 60 * 1000;

  for (const item of items) {
    if (isAudioHistoryItem(item)) audioCount += 1;
    else videoCount += 1;
    if (item.duration && item.duration > 0) totalDurationSec += item.duration;
    if (item.downloadedAt >= weekCutoff) last7DaysCount += 1;
    const author = item.author.trim() || "Unknown";
    channels.set(author, (channels.get(author) ?? 0) + 1);
    const ext = (item.lastExt || "mp4").toLowerCase();
    formats.set(ext, (formats.get(ext) ?? 0) + 1);
  }

  return {
    totalDownloads: items.length,
    videoCount,
    audioCount,
    totalDurationSec: Math.round(totalDurationSec),
    uniqueChannels: channels.size,
    last7DaysCount,
    topChannels: [...channels.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([author, count]) => ({ author, count })),
    formatBreakdown: [...formats.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([ext, count]) => ({ ext, count })),
  };
}

export type DailyActivityPoint = {
  dateKey: string;
  label: string;
  count: number;
};

/** Compute a chronological N-day bar chart series of local download counts. */
export function buildDailyActivitySeries(
  items: HistoryItem[],
  days = 14,
  nowMs = Date.now(),
): DailyActivityPoint[] {
  const totalDays = Math.max(1, Math.min(60, Math.floor(days)));
  const counts = new Map<string, number>();
  const dayMs = 86_400_000;
  const points: DailyActivityPoint[] = [];

  for (let i = totalDays - 1; i >= 0; i--) {
    const d = new Date(nowMs - i * dayMs);
    const key = d.toISOString().slice(0, 10);
    counts.set(key, 0);
    points.push({ dateKey: key, label: key.slice(5), count: 0 });
  }

  for (const item of items) {
    if (!Number.isFinite(item.downloadedAt)) continue;
    const key = new Date(item.downloadedAt).toISOString().slice(0, 10);
    if (counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return points.map((p) => ({ ...p, count: counts.get(p.dateKey) ?? 0 }));
}

export function exportCollectionMarkdown(collection: VideoCollection): string {
  const lines = [`# ${collection.name}`, ""];
  for (const v of collection.items) {
    lines.push(`- [${v.title}](${v.url}) — ${v.author || "YouTube"}`);
  }
  return lines.join("\n") + "\n";
}

export function exportCollectionM3u8(collection: VideoCollection): string {
  const lines = ["#EXTM3U", `#PLAYLIST:${collection.name}`];
  for (const v of collection.items) {
    const dur = v.duration != null ? Math.round(v.duration) : -1;
    lines.push(`#EXTINF:${dur},${v.author ? `${v.author} - ` : ""}${v.title}`);
    lines.push(v.url);
  }
  return lines.join("\n") + "\n";
}

export function exportCollectionJson(collection: VideoCollection): string {
  return JSON.stringify(collection, null, 2);
}

export function collectionShareIds(collection: VideoCollection, maxIds = 40): string[] {
  return collection.items.map((v) => v.id).filter((id) => /^[a-zA-Z0-9_-]{11}$/.test(id)).slice(0, maxIds);
}

export function buildCollectionShareLink(origin: string, collection: VideoCollection, maxIds = 40): string {
  const base = origin.replace(/\/+$/, "");
  const ids = collectionShareIds(collection, maxIds);
  return `${base}/?tab=bulk&batch=${encodeURIComponent(ids.join(","))}`;
}
