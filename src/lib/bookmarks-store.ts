import { onWorkspaceData, workspaceKey } from "./workspace-owner.ts";
import { create } from "zustand";
import { browserStorage } from "./browser-storage.ts";
import { cuesToSrt, cuesToVtt, formatTime } from "./transcript.ts";
import { canonicalizeYoutubeUrl } from "./url-tools.ts";

export type BookmarkTag = "quote" | "clip" | "research" | "music" | "todo";

export const BOOKMARK_TAGS: ReadonlyArray<{ id: BookmarkTag; label: string }> = [
  { id: "quote", label: "Quote" },
  { id: "clip", label: "Clip" },
  { id: "research", label: "Research" },
  { id: "music", label: "Music" },
  { id: "todo", label: "Todo" },
];

const VALID_TAGS = new Set<string>(BOOKMARK_TAGS.map((t) => t.id));

export type VideoBookmark = {
  id: string;
  videoId: string;
  videoTitle: string;
  timestampSec: number;
  note: string;
  tag?: BookmarkTag;
  createdAt: number;
};

export type BookmarkExportFormat = "markdown" | "chapters" | "srt" | "vtt" | "csv" | "json";

const MAX_BOOKMARKS = 500;

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

function sanitizeTag(raw: unknown): BookmarkTag | undefined {
  return typeof raw === "string" && VALID_TAGS.has(raw) ? (raw as BookmarkTag) : undefined;
}

export function sanitizeBookmarks(raw: unknown): VideoBookmark[] {
  if (!Array.isArray(raw)) return [];
  const out: VideoBookmark[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== "string" || typeof obj.videoId !== "string" || typeof obj.timestampSec !== "number") continue;
    if (!Number.isFinite(obj.timestampSec) || obj.timestampSec < 0) continue;
    const tag = sanitizeTag(obj.tag);
    out.push({
      id: obj.id,
      videoId: obj.videoId,
      videoTitle: typeof obj.videoTitle === "string" ? obj.videoTitle : obj.videoId,
      timestampSec: Math.floor(obj.timestampSec),
      note: typeof obj.note === "string" ? obj.note.slice(0, 500) : "",
      ...(tag ? { tag } : {}),
      createdAt: typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : Date.now(),
    });
    if (out.length >= MAX_BOOKMARKS) break;
  }
  return out;
}

export function readBookmarks(storage = browserStorage()): VideoBookmark[] {
  try {
    const raw = storage.getItem(workspaceKey("bookmarks"));
    return raw ? sanitizeBookmarks(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function writeBookmarks(items: VideoBookmark[], storage = browserStorage()): boolean {
  try {
    storage.setItem(workspaceKey("bookmarks"), JSON.stringify(items.slice(0, MAX_BOOKMARKS)));
    return true;
  } catch {
    return false;
  }
}

export function exportBookmarksMarkdown(videoTitle: string, videoId: string, items: VideoBookmark[]): string {
  const sorted = [...items].filter((b) => b.videoId === videoId).sort((a, b) => a.timestampSec - b.timestampSec);
  const lines = [`# Bookmarks — ${videoTitle}`, ""];
  for (const b of sorted) {
    const href = canonicalizeYoutubeUrl(videoId, { timestampSec: b.timestampSec, short: true }) ?? "";
    const tagPrefix = b.tag ? `[${b.tag}] ` : "";
    lines.push(`- [${formatClock(b.timestampSec)}](${href}) ${tagPrefix}${b.note || "(Bookmark)"}`);
  }
  return lines.join("\n");
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function exportBookmarksAs(
  videoTitle: string,
  videoId: string | null,
  items: VideoBookmark[],
  format: BookmarkExportFormat,
): { content: string; ext: string; mime: string } {
  const scoped = videoId ? items.filter((b) => b.videoId === videoId) : items;
  const sorted = [...scoped].sort((a, b) =>
    a.videoId === b.videoId ? a.timestampSec - b.timestampSec : b.createdAt - a.createdAt,
  );

  if (format === "markdown") {
    if (videoId) {
      return { content: exportBookmarksMarkdown(videoTitle, videoId, sorted), ext: "md", mime: "text/markdown;charset=utf-8" };
    }
    const lines = [`# ${videoTitle}`, ""];
    for (const b of sorted) {
      const href = canonicalizeYoutubeUrl(b.videoId, { timestampSec: b.timestampSec, short: true }) ?? "";
      const tagPrefix = b.tag ? `\`${b.tag}\` ` : "";
      lines.push(`- **${b.videoTitle}** [${formatClock(b.timestampSec)}](${href}) — ${tagPrefix}${b.note || "(Bookmark)"}`);
    }
    return { content: `${lines.join("\n")}\n`, ext: "md", mime: "text/markdown;charset=utf-8" };
  }

  if (format === "chapters") {
    const lines = sorted.map((b) => `${formatClock(b.timestampSec)} ${b.note || "Chapter"}`);
    return { content: `${lines.join("\n")}\n`, ext: "txt", mime: "text/plain;charset=utf-8" };
  }

  if (format === "srt" || format === "vtt") {
    const cues = sorted.map((b, idx) => {
      const start = b.timestampSec;
      const next = sorted[idx + 1];
      const nextStart = next?.videoId === b.videoId ? next.timestampSec : start + 5;
      const end = Math.max(start + 2, Math.min(start + 10, nextStart));
      return {
        id: idx + 1,
        start,
        end,
        startFormatted: formatTime(start),
        endFormatted: formatTime(end),
        // A blank line would terminate the cue early.
        text: b.note.replace(/\s*[\r\n]+\s*/g, " ").trim() || `Bookmark ${idx + 1}`,
      };
    });
    return {
      content: format === "vtt" ? cuesToVtt(cues) : cuesToSrt(cues),
      ext: format,
      mime: format === "vtt" ? "text/vtt;charset=utf-8" : "application/x-subrip;charset=utf-8",
    };
  }

  if (format === "csv") {
    const lines = ["video_id,video_title,timestamp_sec,clock,tag,note,url"];
    for (const b of sorted) {
      const href = canonicalizeYoutubeUrl(b.videoId, { timestampSec: b.timestampSec, short: true }) ?? "";
      lines.push(
        [b.videoId, b.videoTitle, String(b.timestampSec), formatClock(b.timestampSec), b.tag ?? "", b.note, href]
          .map(escapeCsvCell)
          .join(","),
      );
    }
    return { content: `${lines.join("\n")}\n`, ext: "csv", mime: "text/csv;charset=utf-8" };
  }

  return {
    content: JSON.stringify(sorted, null, 2),
    ext: "json",
    mime: "application/json;charset=utf-8",
  };
}

/** Parse pasted YouTube timestamp lines (`01:23 Intro`, `- [2:05](url) Note`, `90s Hook`) into bookmark drafts. */
export function parseTimestampBookmarkLines(
  raw: string,
  maxDurationSec?: number | null,
): Array<{ timestampSec: number; note: string }> {
  const out: Array<{ timestampSec: number; note: string }> = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[-*•]\s*/, "");
    if (!line) continue;
    const mdMatch = line.match(/^\[(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)\]\([^)]*\)\s*(.*)$/);
    const clockMatch = !mdMatch ? line.match(/^(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)\b[\s\-–—:|]*(.*)$/) : null;
    const secMatch = !mdMatch && !clockMatch ? line.match(/^(\d+)s\b[\s\-–—:|]*(.*)$/i) : null;

    let sec: number | null = null;
    let note = "";
    if (mdMatch) {
      sec = Number(mdMatch[1] || 0) * 3600 + Number(mdMatch[2]) * 60 + Number(mdMatch[3]);
      note = mdMatch[4].trim();
    } else if (clockMatch) {
      sec = Number(clockMatch[1] || 0) * 3600 + Number(clockMatch[2]) * 60 + Number(clockMatch[3]);
      note = clockMatch[4].trim();
    } else if (secMatch) {
      sec = Number(secMatch[1]);
      note = secMatch[2].trim();
    }
    if (sec == null || !Number.isFinite(sec) || sec < 0) continue;
    if (typeof maxDurationSec === "number" && maxDurationSec > 0 && sec > maxDurationSec) continue;
    out.push({ timestampSec: Math.floor(sec), note: (note || `Moment at ${formatClock(sec)}`).slice(0, 500) });
  }
  return out;
}

/** Derive sequential clip ranges from a video's sorted bookmarks. */
export function bookmarksToClipRanges(
  items: VideoBookmark[],
  videoDurationSec?: number | null,
): Array<{ start: number; end: number; label: string }> {
  const sorted = [...items].sort((a, b) => a.timestampSec - b.timestampSec);
  const ranges: Array<{ start: number; end: number; label: string }> = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const next = sorted[i + 1];
    const fallbackEnd =
      typeof videoDurationSec === "number" && videoDurationSec > cur.timestampSec
        ? Math.min(videoDurationSec, cur.timestampSec + 45)
        : cur.timestampSec + 45;
    const end = next ? Math.max(cur.timestampSec + 1, next.timestampSec) : fallbackEnd;
    if (end > cur.timestampSec) {
      ranges.push({
        start: cur.timestampSec,
        end: Math.floor(end),
        label: cur.note || `Bookmark ${i + 1}`,
      });
    }
  }
  return ranges;
}

type BookmarksState = {
  items: VideoBookmark[];
  add: (entry: Omit<VideoBookmark, "id" | "createdAt">) => VideoBookmark;
  addMany: (entries: Array<Omit<VideoBookmark, "id" | "createdAt">>) => number;
  update: (id: string, patch: Partial<Pick<VideoBookmark, "timestampSec" | "note" | "tag">>) => void;
  remove: (id: string) => void;
  clearVideo: (videoId: string) => void;
  replaceAll: (items: VideoBookmark[]) => void;
};

export const useBookmarksStore = create<BookmarksState>((set) => ({
  items: readBookmarks(),
  add: (entry) => {
    const tag = sanitizeTag(entry.tag);
    const bookmark: VideoBookmark = {
      id: `${entry.videoId}:${Math.floor(entry.timestampSec)}:${Date.now().toString(36)}`,
      videoId: entry.videoId,
      videoTitle: entry.videoTitle,
      timestampSec: Math.max(0, Math.floor(entry.timestampSec)),
      note: entry.note.trim().slice(0, 500),
      ...(tag ? { tag } : {}),
      createdAt: Date.now(),
    };
    set(() => {
      const next = [bookmark, ...readBookmarks()].slice(0, MAX_BOOKMARKS);
      writeBookmarks(next);
      return { items: next };
    });
    return bookmark;
  },
  addMany: (entries) => {
    let added = 0;
    set(() => {
      const items = readBookmarks();
      const existingKeys = new Set(items.map((b) => `${b.videoId}:${b.timestampSec}:${b.note.toLowerCase()}`));
      const additions: VideoBookmark[] = [];
      const now = Date.now();
      entries.forEach((entry, idx) => {
        const sec = Math.max(0, Math.floor(entry.timestampSec));
        const note = entry.note.trim().slice(0, 500);
        const key = `${entry.videoId}:${sec}:${note.toLowerCase()}`;
        if (existingKeys.has(key)) return;
        existingKeys.add(key);
        const tag = sanitizeTag(entry.tag);
        additions.push({
          id: `${entry.videoId}:${sec}:${(now + idx).toString(36)}`,
          videoId: entry.videoId,
          videoTitle: entry.videoTitle,
          timestampSec: sec,
          note,
          ...(tag ? { tag } : {}),
          createdAt: now + idx,
        });
      });
      added = additions.length;
      if (added === 0) return { items };
      const next = [...additions, ...items].slice(0, MAX_BOOKMARKS);
      writeBookmarks(next);
      return { items: next };
    });
    return added;
  },
  update: (id, patch) =>
    set(() => {
      const next = readBookmarks().map((b) => {
        if (b.id !== id) return b;
        const nextTag = "tag" in patch ? sanitizeTag(patch.tag) : b.tag;
        const updated: VideoBookmark = {
          ...b,
          timestampSec:
            typeof patch.timestampSec === "number" && Number.isFinite(patch.timestampSec) && patch.timestampSec >= 0
              ? Math.floor(patch.timestampSec)
              : b.timestampSec,
          note: typeof patch.note === "string" ? patch.note.trim().slice(0, 500) : b.note,
        };
        if (nextTag) updated.tag = nextTag;
        else delete updated.tag;
        return updated;
      });
      writeBookmarks(next);
      return { items: next };
    }),
  remove: (id) =>
    set(() => {
      const next = readBookmarks().filter((b) => b.id !== id);
      writeBookmarks(next);
      return { items: next };
    }),
  clearVideo: (videoId) =>
    set(() => {
      const next = readBookmarks().filter((b) => b.videoId !== videoId);
      writeBookmarks(next);
      return { items: next };
    }),
  replaceAll: (items) =>
    set(() => {
      const next = sanitizeBookmarks(items);
      writeBookmarks(next);
      return { items: next };
    }),
}));

onWorkspaceData("bookmarks", () => useBookmarksStore.setState({ items: readBookmarks() }));
