import type { VideoBookmark } from "./bookmarks-store.ts";
import { sanitizeBookmarks } from "./bookmarks-store.ts";
import type { VideoCollection } from "./collections-store.ts";
import { sanitizeCollections } from "./collections-store.ts";
import type { DownloadArchive } from "./download-archive.ts";
import { parseDownloadArchive } from "./download-archive.ts";
import type { HistoryItem } from "./history-store.ts";
import type { UserPreferences } from "./preferences-store.ts";
import { sanitizePreferences } from "./preferences-store.ts";
import type { CustomPromptTemplate } from "./prompt-store.ts";
import { sanitizeCustomPrompts } from "./prompt-store.ts";
import type { WatchedChannel } from "./watch-store.ts";

export type WorkspaceBackupV1 = {
  app: "velo";
  version: 1;
  exportedAt: string;
  preferences: UserPreferences;
  history: HistoryItem[];
  collections: VideoCollection[];
  watchedChannels: WatchedChannel[];
  bookmarks: VideoBookmark[];
  customPrompts: CustomPromptTemplate[];
  downloadArchive: DownloadArchive;
};

export function createWorkspaceBackup(data: Omit<WorkspaceBackupV1, "app" | "version" | "exportedAt">): WorkspaceBackupV1 {
  return {
    app: "velo",
    version: 1,
    exportedAt: new Date().toISOString(),
    ...data,
  };
}

export function serializeWorkspaceBackup(backup: WorkspaceBackupV1): string {
  return JSON.stringify(backup, null, 2);
}

function sanitizeHistory(raw: unknown): HistoryItem[] {
  if (!Array.isArray(raw)) return [];
  const out: HistoryItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== "string" || typeof o.url !== "string" || typeof o.title !== "string") continue;
    out.push({
      id: o.id,
      title: o.title,
      author: typeof o.author === "string" ? o.author : "",
      thumbnail: typeof o.thumbnail === "string" ? o.thumbnail : "",
      duration: typeof o.duration === "number" && Number.isFinite(o.duration) ? o.duration : null,
      url: o.url,
      lastItag: typeof o.lastItag === "number" && Number.isFinite(o.lastItag) ? o.lastItag : 18,
      lastPreset: typeof o.lastPreset === "string" ? o.lastPreset : "Video",
      lastExt: typeof o.lastExt === "string" ? o.lastExt : "mp4",
      downloadedAt: typeof o.downloadedAt === "number" && Number.isFinite(o.downloadedAt) ? o.downloadedAt : Date.now(),
    });
    if (out.length >= 250) break;
  }
  return out;
}

function sanitizeWatched(raw: unknown): WatchedChannel[] {
  if (!Array.isArray(raw)) return [];
  const out: WatchedChannel[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (typeof o.channelId !== "string" || !o.channelId || seen.has(o.channelId)) continue;
    seen.add(o.channelId);
    out.push({
      channelId: o.channelId,
      title: typeof o.title === "string" && o.title ? o.title : o.channelId,
      lastSeenMs: typeof o.lastSeenMs === "number" && Number.isFinite(o.lastSeenMs) ? o.lastSeenMs : Date.now(),
      addedAt: typeof o.addedAt === "number" && Number.isFinite(o.addedAt) ? o.addedAt : Date.now(),
      tags: Array.isArray(o.tags) ? o.tags.filter((t): t is string => typeof t === "string").slice(0, 6) : [],
    });
  }
  return out;
}

export function parseWorkspaceBackup(rawText: string): { backup: WorkspaceBackupV1 | null; error: string | null } {
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || parsed.app !== "velo" || parsed.version !== 1) {
      return { backup: null, error: "Not a valid Velo v1 workspace backup file." };
    }
    return {
      backup: {
        app: "velo",
        version: 1,
        exportedAt: typeof parsed.exportedAt === "string" ? parsed.exportedAt : new Date().toISOString(),
        preferences: sanitizePreferences(parsed.preferences),
        history: sanitizeHistory(parsed.history),
        collections: sanitizeCollections(parsed.collections),
        watchedChannels: sanitizeWatched(parsed.watchedChannels),
        bookmarks: sanitizeBookmarks(parsed.bookmarks),
        customPrompts: sanitizeCustomPrompts(parsed.customPrompts),
        downloadArchive: parseDownloadArchive(
          parsed.downloadArchive ? JSON.stringify(parsed.downloadArchive) : null,
        ),
      },
      error: null,
    };
  } catch {
    return { backup: null, error: "Could not parse backup JSON." };
  }
}

export type BackupScope = {
  preferences: boolean;
  history: boolean;
  collections: boolean;
  watchedChannels: boolean;
  bookmarks: boolean;
  customPrompts: boolean;
  downloadArchive: boolean;
};

export const FULL_BACKUP_SCOPE: BackupScope = {
  preferences: true,
  history: true,
  collections: true,
  watchedChannels: true,
  bookmarks: true,
  customPrompts: true,
  downloadArchive: true,
};

export type StorageBucket = {
  category: string;
  keys: number;
  bytes: number;
};

/** Inspect browser localStorage usage across Velo workspace namespaces. */
export function inspectVeloStorageBreakdown(storage?: Pick<Storage, "length" | "key" | "getItem"> | null): {
  totalBytes: number;
  buckets: StorageBucket[];
} {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return { totalBytes: 0, buckets: [] };
  const map = new Map<string, StorageBucket>();
  let totalBytes = 0;

  const classify = (k: string): string => {
    if (k.includes("history")) return "Download History";
    if (k.includes("collection")) return "Collections & Favorites";
    if (k.includes("watch")) return "Channel Watch";
    if (k.includes("bookmark")) return "Bookmarks & Notes";
    if (k.includes("archive")) return "Duplicate Archive";
    if (k.includes("bulk") || k.includes("snapshot")) return "Bulk Queue & Snapshots";
    if (k.includes("prompt")) return "Custom Prompts";
    if (k.includes("pref")) return "Preferences";
    return "Other Workspace Data";
  };

  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key || !key.startsWith("velo-")) continue;
    const val = store.getItem(key) ?? "";
    const bytes = (key.length + val.length) * 2;
    totalBytes += bytes;
    const cat = classify(key);
    const existing = map.get(cat) ?? { category: cat, keys: 0, bytes: 0 };
    existing.keys += 1;
    existing.bytes += bytes;
    map.set(cat, existing);
  }

  return {
    totalBytes,
    buckets: [...map.values()].sort((a, b) => b.bytes - a.bytes),
  };
}
