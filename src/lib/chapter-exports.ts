import type { Chapter } from "./chapters.ts";
import { formatDuration } from "./youtube.ts";

export type ChapterExportFormat = "comment" | "audacity" | "ffmetadata" | "podlove" | "resolve-csv";

function escapeFfMeta(raw: string): string {
  return raw.replace(/([=;#\\\n])/g, "\\$1");
}

function csvCell(raw: string): string {
  const s = raw.replace(/\r?\n/g, " ");
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function formatResolveTimecode(seconds: number, fps = 30): string {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const f = Math.min(fps - 1, Math.floor((clamped % 1) * fps));
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
}

/** YouTube pinned-comment / description chapter list. */
export function chaptersToYouTubeComment(chapters: Chapter[]): string {
  return chapters.map((c) => `${c.startFormatted} ${c.title}`).join("\n");
}

/** Audacity tab-separated labels (.txt) with start, end, and title. */
export function chaptersToAudacityLabels(chapters: Chapter[]): string {
  return chapters
    .map((c) => `${c.start.toFixed(6)}\t${c.end.toFixed(6)}\t${c.title.replace(/[\t\r\n]+/g, " ")}`)
    .join("\n");
}

/** FFmpeg FFMETADATA1 file (`ffmpeg -i in.mp4 -i chapters.txt -map_metadata 1 -codec copy out.mp4`). */
export function chaptersToFfmetadata(
  chapters: Chapter[],
  meta: { title?: string; author?: string } = {},
): string {
  const lines = [";FFMETADATA1"];
  if (meta.title) lines.push(`title=${escapeFfMeta(meta.title)}`);
  if (meta.author) lines.push(`artist=${escapeFfMeta(meta.author)}`);
  lines.push("");
  for (const ch of chapters) {
    lines.push("[CHAPTER]");
    lines.push("TIMEBASE=1/1000");
    lines.push(`START=${Math.round(ch.start * 1000)}`);
    lines.push(`END=${Math.round(ch.end * 1000)}`);
    lines.push(`title=${escapeFfMeta(ch.title)}`);
    lines.push("");
  }
  return lines.join("\n").trimEnd() + "\n";
}

/** Podlove Simple Chapters JSON (podcast players & RSS feeds). */
export function chaptersToPodloveJson(chapters: Chapter[]): string {
  const payload = {
    version: "1.2",
    chapters: chapters.map((c) => ({
      start: formatDuration(c.start),
      title: c.title,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

/** DaVinci Resolve / Premiere Pro marker CSV. */
export function chaptersToResolveCsv(chapters: Chapter[], fps = 30): string {
  const header = ["#", "Record In", "Record Out", "Duration", "Color", "Name", "Notes"].join(",");
  const rows = chapters.map((c, idx) =>
    [
      String(idx + 1),
      formatResolveTimecode(c.start, fps),
      formatResolveTimecode(c.end, fps),
      formatResolveTimecode(Math.max(0, c.end - c.start), fps),
      "Blue",
      csvCell(c.title),
      csvCell(`Chapter ${idx + 1} (${c.startFormatted})`),
    ].join(","),
  );
  return [header, ...rows].join("\n");
}

export function exportChaptersAs(
  chapters: Chapter[],
  format: ChapterExportFormat,
  meta: { title?: string; author?: string; videoId?: string } = {},
): { content: string; filename: string; mime: string } {
  const slug = (meta.videoId || "chapters").replace(/[^a-zA-Z0-9_-]/g, "");
  switch (format) {
    case "comment":
      return {
        content: chaptersToYouTubeComment(chapters),
        filename: `${slug}-chapters.txt`,
        mime: "text/plain;charset=utf-8",
      };
    case "audacity":
      return {
        content: chaptersToAudacityLabels(chapters),
        filename: `${slug}-audacity-labels.txt`,
        mime: "text/plain;charset=utf-8",
      };
    case "ffmetadata":
      return {
        content: chaptersToFfmetadata(chapters, meta),
        filename: `${slug}-ffmetadata.txt`,
        mime: "text/plain;charset=utf-8",
      };
    case "podlove":
      return {
        content: chaptersToPodloveJson(chapters),
        filename: `${slug}-podlove-chapters.json`,
        mime: "application/json;charset=utf-8",
      };
    case "resolve-csv":
      return {
        content: chaptersToResolveCsv(chapters),
        filename: `${slug}-markers.csv`,
        mime: "text/csv;charset=utf-8",
      };
  }
}
