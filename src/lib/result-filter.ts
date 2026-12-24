import type { SearchHit } from "./youtube-types.ts";

export type ResultDurationFilter = "all" | "short" | "medium" | "long";
export type ResultSortOrder = "default" | "shortest" | "longest" | "title";
export type ResultExportFormat = "m3u8" | "csv" | "markdown" | "urls";

export type ResultFilterOptions = {
  query: string;
  duration: ResultDurationFilter;
  sort: ResultSortOrder;
  hideShorts?: boolean;
  channel?: string;
};

export type ResultAnalytics = {
  count: number;
  totalDurationSec: number;
  knownDurations: number;
  avgDurationSec: number | null;
  shortsCount: number;
  shortest: SearchHit | null;
  longest: SearchHit | null;
  topChannels: Array<{ author: string; count: number }>;
};

export function isLikelyShortHit(item: Pick<SearchHit, "title" | "duration">): boolean {
  if (/#shorts?\b/i.test(item.title)) return true;
  return typeof item.duration === "number" && Number.isFinite(item.duration) && item.duration > 0 && item.duration <= 62;
}

export function matchesDurationBucket(durationSec: number | null, bucket: ResultDurationFilter): boolean {
  if (bucket === "all") return true;
  if (durationSec == null || !Number.isFinite(durationSec)) return false;
  if (bucket === "short") return durationSec < 180;
  if (bucket === "medium") return durationSec >= 180 && durationSec <= 1200;
  return durationSec > 1200;
}

export function extractResultChannels(items: SearchHit[]): Array<{ author: string; count: number }> {
  const map = new Map<string, number>();
  for (const item of items) {
    const author = item.author.trim();
    if (!author) continue;
    map.set(author, (map.get(author) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([author, count]) => ({ author, count }))
    .sort((a, b) => b.count - a.count || a.author.localeCompare(b.author));
}

export function filterAndSortResults(items: SearchHit[], options: ResultFilterOptions): SearchHit[] {
  const needle = options.query.trim().toLowerCase();
  const channelFilter = (options.channel ?? "").trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (options.hideShorts && isLikelyShortHit(item)) return false;
    if (channelFilter && item.author.trim().toLowerCase() !== channelFilter) return false;
    if (!matchesDurationBucket(item.duration, options.duration)) return false;
    if (!needle) return true;
    return (
      item.title.toLowerCase().includes(needle) ||
      item.author.toLowerCase().includes(needle) ||
      item.id.toLowerCase().includes(needle)
    );
  });

  if (options.sort === "default") return filtered;
  return [...filtered].sort((a, b) => {
    if (options.sort === "shortest") return (a.duration ?? Infinity) - (b.duration ?? Infinity);
    if (options.sort === "longest") return (b.duration ?? -1) - (a.duration ?? -1);
    return a.title.localeCompare(b.title);
  });
}

export function summarizeResults(items: SearchHit[]): { count: number; totalDurationSec: number; knownDurations: number } {
  let totalDurationSec = 0;
  let knownDurations = 0;
  for (const item of items) {
    if (typeof item.duration === "number" && Number.isFinite(item.duration) && item.duration > 0) {
      totalDurationSec += item.duration;
      knownDurations += 1;
    }
  }
  return { count: items.length, totalDurationSec, knownDurations };
}

export function analyzeResultList(items: SearchHit[]): ResultAnalytics {
  const { count, totalDurationSec, knownDurations } = summarizeResults(items);
  let shortsCount = 0;
  let shortest: SearchHit | null = null;
  let longest: SearchHit | null = null;

  for (const item of items) {
    if (isLikelyShortHit(item)) shortsCount += 1;
    if (typeof item.duration === "number" && Number.isFinite(item.duration) && item.duration > 0) {
      if (!shortest || item.duration < (shortest.duration ?? Infinity)) shortest = item;
      if (!longest || item.duration > (longest.duration ?? -1)) longest = item;
    }
  }

  return {
    count,
    totalDurationSec,
    knownDurations,
    avgDurationSec: knownDurations > 0 ? Math.round(totalDurationSec / knownDurations) : null,
    shortsCount,
    shortest,
    longest,
    topChannels: extractResultChannels(items).slice(0, 5),
  };
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function exportResultsAs(
  items: SearchHit[],
  format: ResultExportFormat,
  listTitle = "YouTube Results",
): { content: string; ext: string; mime: string } {
  if (format === "urls") {
    return {
      content: items.map((i) => `https://www.youtube.com/watch?v=${i.id}`).join("\n") + (items.length ? "\n" : ""),
      ext: "txt",
      mime: "text/plain;charset=utf-8",
    };
  }
  if (format === "m3u8") {
    const lines = ["#EXTM3U", `#PLAYLIST:${listTitle.replace(/[\r\n]+/g, " ")}`];
    for (const item of items) {
      const dur = typeof item.duration === "number" && Number.isFinite(item.duration) ? Math.round(item.duration) : -1;
      const label = `${item.author ? `${item.author} - ` : ""}${item.title}`.replace(/[\r\n]+/g, " ");
      lines.push(`#EXTINF:${dur},${label}`);
      lines.push(`https://www.youtube.com/watch?v=${item.id}`);
    }
    return { content: `${lines.join("\n")}\n`, ext: "m3u8", mime: "application/vnd.apple.mpegurl;charset=utf-8" };
  }
  if (format === "csv") {
    const lines = ["id,title,channel,duration_sec,views,published,url"];
    for (const item of items) {
      lines.push(
        [
          item.id,
          item.title,
          item.author,
          item.duration != null ? String(Math.round(item.duration)) : "",
          item.views ?? "",
          item.published ?? "",
          `https://www.youtube.com/watch?v=${item.id}`,
        ]
          .map(escapeCsvCell)
          .join(","),
      );
    }
    return { content: `${lines.join("\n")}\n`, ext: "csv", mime: "text/csv;charset=utf-8" };
  }
  const lines = [`# ${listTitle}`, ""];
  items.forEach((item, idx) => {
    const dur = item.duration ? ` (${Math.floor(item.duration / 60)}:${String(Math.floor(item.duration % 60)).padStart(2, "0")})` : "";
    lines.push(`${idx + 1}. [${item.title.replace(/[[\]]/g, "\\$&")}](https://www.youtube.com/watch?v=${item.id}) — ${item.author}${dur}`);
  });
  return { content: `${lines.join("\n")}\n`, ext: "md", mime: "text/markdown;charset=utf-8" };
}
