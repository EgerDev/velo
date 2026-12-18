import { browserStorage } from "./browser-storage.ts";

export type DownloadArchiveEntry = {
  videoId: string;
  presetId: string;
  title: string | null;
  filename: string | null;
  downloadedAt: number;
};

export type DownloadArchive = {
  version: 1;
  entries: Record<string, DownloadArchiveEntry>;
};

export const DOWNLOAD_ARCHIVE_MAX_ENTRIES = 2000;
const ARCHIVE_KEY_PREFIX = "velo-download-archive:";
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export function createEmptyDownloadArchive(): DownloadArchive {
  return { version: 1, entries: {} };
}

export function downloadArchiveKey(videoId: string, presetId: string): string {
  if (!VIDEO_ID_RE.test(videoId)) throw new TypeError(`Invalid YouTube video id for archive: ${videoId}`);
  if (!presetId || presetId.length > 100 || presetId.includes(":")) {
    throw new TypeError(`Invalid download preset id for archive: ${presetId}`);
  }
  return `${videoId}:${presetId}`;
}

function validEntry(value: unknown): DownloadArchiveEntry | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.videoId !== "string" || !VIDEO_ID_RE.test(raw.videoId)) return null;
  if (typeof raw.presetId !== "string" || !raw.presetId || raw.presetId.includes(":")) return null;
  const downloadedAt = typeof raw.downloadedAt === "number" && Number.isFinite(raw.downloadedAt)
    ? Math.max(0, Math.floor(raw.downloadedAt))
    : 0;
  return {
    videoId: raw.videoId,
    presetId: raw.presetId,
    title: typeof raw.title === "string" ? raw.title : null,
    filename: typeof raw.filename === "string" ? raw.filename : null,
    downloadedAt,
  };
}

export function addDownloadArchiveEntry(
  archive: DownloadArchive,
  entry: DownloadArchiveEntry,
  maxEntries = DOWNLOAD_ARCHIVE_MAX_ENTRIES,
): DownloadArchive {
  const key = downloadArchiveKey(entry.videoId, entry.presetId);
  const entries: Record<string, DownloadArchiveEntry> = {
    ...archive.entries,
    [key]: {
      videoId: entry.videoId,
      presetId: entry.presetId,
      title: entry.title ?? null,
      filename: entry.filename ?? null,
      downloadedAt: Math.max(0, Math.floor(entry.downloadedAt || Date.now())),
    },
  };
  const keys = Object.keys(entries);
  const cap = Math.max(1, Math.floor(maxEntries));
  if (keys.length > cap) {
    const sorted = keys.sort((a, b) => (entries[a]?.downloadedAt ?? 0) - (entries[b]?.downloadedAt ?? 0));
    for (const oldKey of sorted.slice(0, keys.length - cap)) delete entries[oldKey];
  }
  return { version: 1, entries };
}

export function hasDownloadArchiveEntry(archive: DownloadArchive, videoId: string, presetId: string): boolean {
  try {
    return Boolean(archive.entries[downloadArchiveKey(videoId, presetId)]);
  } catch {
    return false;
  }
}

export function serializeDownloadArchive(archive: DownloadArchive): string {
  return JSON.stringify({ version: 1, entries: archive.entries });
}

export function parseDownloadArchive(raw: string | null): DownloadArchive {
  if (!raw) return createEmptyDownloadArchive();
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; entries?: unknown };
    if (parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== "object" || Array.isArray(parsed.entries)) {
      return createEmptyDownloadArchive();
    }
    const entries: Record<string, DownloadArchiveEntry> = {};
    for (const value of Object.values(parsed.entries)) {
      const entry = validEntry(value);
      if (!entry) continue;
      entries[downloadArchiveKey(entry.videoId, entry.presetId)] = entry;
    }
    return { version: 1, entries };
  } catch {
    return createEmptyDownloadArchive();
  }
}

export function downloadArchiveStorageKey(ownerId: string): string {
  return `${ARCHIVE_KEY_PREFIX}${ownerId || "guest"}`;
}

export function readDownloadArchive(ownerId: string, storage = browserStorage()): DownloadArchive {
  return parseDownloadArchive(storage.getItem(downloadArchiveStorageKey(ownerId)));
}

export function writeDownloadArchive(ownerId: string, archive: DownloadArchive, storage = browserStorage()): boolean {
  try {
    storage.setItem(downloadArchiveStorageKey(ownerId), serializeDownloadArchive(archive));
    return true;
  } catch {
    return false;
  }
}

export function recordDownloadArchiveEntry(
  ownerId: string,
  entry: DownloadArchiveEntry,
  storage = browserStorage(),
): boolean {
  const next = addDownloadArchiveEntry(readDownloadArchive(ownerId, storage), entry);
  return writeDownloadArchive(ownerId, next, storage);
}
