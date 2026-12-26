import { z } from "zod";
import { readBookmarks, sanitizeBookmarks, type VideoBookmark, useBookmarksStore } from "./bookmarks-store.ts";
import { browserStorage } from "./browser-storage.ts";
import { validateMediaSections } from "./clip-range.ts";
import { builderRequestSchema } from "./builder-request.ts";
import { readCollections, sanitizeCollections, type VideoCollection, useCollectionsStore } from "./collections-store.ts";
import {
  type DownloadArchive, downloadArchiveStorageKey, parseDownloadArchive, readDownloadArchive,
  withDownloadArchiveLock,
} from "./download-archive.ts";
import {
  HISTORY_MAX_ITEMS, type HistoryItem, historyItemKey, readPersistedShelf,
  shelfStorageKey, useHistoryStore, withHistoryLock,
} from "./history-store.ts";
import {
  type UserPreferences, readPreferences, sanitizePreferences, STORAGE_KEY as PREFERENCES_KEY, usePreferencesStore,
} from "./preferences-store.ts";
import { readCustomPrompts, sanitizeCustomPrompts, type CustomPromptTemplate, useCustomPromptsStore } from "./prompt-store.ts";
import { readWatchData, type WatchedChannel, useWatchStore, WATCH_VERSION } from "./watch-store.ts";
import { PERSONAL_KEYS, workspaceKey, workspaceScope } from "./workspace-owner.ts";

type WorkspaceData = {
  preferences: UserPreferences;
  history: HistoryItem[];
  collections: VideoCollection[];
  watchedChannels: WatchedChannel[];
  bookmarks: VideoBookmark[];
  customPrompts: CustomPromptTemplate[];
  downloadArchive: DownloadArchive;
};

export type BackupKey = keyof WorkspaceData;
export type BackupScope = Record<BackupKey, boolean>;
export const FULL_BACKUP_SCOPE: BackupScope = {
  preferences: true,
  history: true,
  collections: true,
  watchedChannels: true,
  bookmarks: true,
  customPrompts: true,
  downloadArchive: true,
};
const keys = Object.keys(FULL_BACKUP_SCOPE) as BackupKey[];

export type WorkspaceBackup = Partial<WorkspaceData> & {
  app: "velo";
  version: 1 | 2;
  exportedAt: string;
  included: BackupKey[];
};

export function createWorkspaceBackup(data: Partial<WorkspaceData>, scope = FULL_BACKUP_SCOPE): WorkspaceBackup {
  const included = keys.filter((key) => scope[key] && data[key] !== undefined);
  if (!included.length) throw new Error("Select at least one workspace section.");
  return {
    app: "velo",
    version: 2,
    exportedAt: new Date().toISOString(),
    included,
    ...Object.fromEntries(included.map((key) => [key, data[key]])),
  };
}

export function serializeWorkspaceBackup(backup: WorkspaceBackup): string {
  return JSON.stringify(backup, null, 2);
}

const historyItem = z.object({
  id: z.string().min(1),
  title: z.string(),
  author: z.string(),
  thumbnail: z.string(),
  duration: z.number().nullable(),
  url: z.string(),
  lastItag: z.number().int(),
  lastPreset: z.string(),
  lastExt: z.string(),
  downloadedAt: z.number(),
  note: z.string().max(280).optional(),
  tags: z.array(z.string().max(24)).max(8).optional(),
  postprocess: builderRequestSchema.shape.postprocess.unwrap().required().optional(),
  audioTrack: builderRequestSchema.shape.audioTrack,
  exact: z.boolean().optional(),
  audioItag: builderRequestSchema.shape.audioItag,
  clip: z.object({ start: z.number().nonnegative(), end: z.number() })
    .transform(validateMediaSections).optional(),
});

const channel = z.object({
  channelId: z.string().min(1),
  title: z.string(),
  lastSeenMs: z.number(),
  notified: z.object({ at: z.number(), ids: z.array(z.string()) }).optional(),
  addedAt: z.number(),
  tags: z.array(z.string()).max(6).optional(),
  muted: z.boolean().optional(),
  pinned: z.boolean().optional(),
  note: z.string().max(280).optional(),
});

// The storage readers are deliberately forgiving. A restore must reject a
// damaged section instead of silently dropping entries or filling defaults.
function sameData(input: unknown, clean: unknown): boolean {
  if (input === clean) return true;
  if (!input || !clean || typeof input !== "object" || typeof clean !== "object") return false;
  if (Array.isArray(input) !== Array.isArray(clean)) return false;
  return Object.keys(input).length === Object.keys(clean).length &&
    Object.entries(clean).every(([key, value]) => Object.hasOwn(input, key) &&
      sameData((input as Record<string, unknown>)[key], value));
}

function validateSections(raw: Record<string, unknown>): Partial<WorkspaceData> {
  const data: Partial<WorkspaceData> = {};
  if ("history" in raw) {
    data.history = z.array(historyItem).max(HISTORY_MAX_ITEMS).parse(raw.history);
    if (new Set(data.history.map(historyItemKey)).size !== data.history.length) throw new Error("Duplicate history row.");
  }
  if ("watchedChannels" in raw) {
    data.watchedChannels = z.array(channel).parse(raw.watchedChannels);
    if (new Set(data.watchedChannels.map((ch) => ch.channelId)).size !== data.watchedChannels.length)
      throw new Error("Duplicate channel.");
  }
  if ("bookmarks" in raw) data.bookmarks = sanitizeBookmarks(raw.bookmarks);
  if ("customPrompts" in raw) data.customPrompts = sanitizeCustomPrompts(raw.customPrompts);
  if ("collections" in raw) data.collections = sanitizeCollections(raw.collections);
  if ("downloadArchive" in raw) data.downloadArchive = parseDownloadArchive(JSON.stringify(raw.downloadArchive));
  if ("preferences" in raw) data.preferences = sanitizePreferences(raw.preferences);
  for (const key of keys) {
    if (key in raw && !sameData(raw[key], data[key])) throw new Error(`Invalid ${key} section.`);
  }
  return data;
}

export function parseWorkspaceBackup(rawText: string): { backup: WorkspaceBackup | null; error: string | null } {
  try {
    const raw = JSON.parse(rawText);
    if (raw?.app !== "velo" || ![1, 2].includes(raw.version) ||
        typeof raw.exportedAt !== "string" || !Number.isFinite(Date.parse(raw.exportedAt))) {
      throw new Error("Invalid backup header.");
    }
    if (raw.version === 1) {
      // V1 emitted empty placeholders even when a section was excluded.
      // Preferences were always emitted, so the UI must require explicit opt-in.
      for (const key of keys) if (Array.isArray(raw[key]) && raw[key].length === 0) delete raw[key];
      if (raw.downloadArchive?.entries && !Object.keys(raw.downloadArchive.entries).length) delete raw.downloadArchive;
    }
    const data = validateSections(raw);
    const included = keys.filter((key) => key in data);
    if (!included.length || (raw.version === 2 && (!Array.isArray(raw.included) ||
        included.length !== raw.included.length || !included.every((key) => raw.included.includes(key))))) {
      throw new Error("Missing or inconsistent manifest.");
    }
    return {
      backup: { app: "velo", version: raw.version, exportedAt: raw.exportedAt, included, ...data },
      error: null,
    };
  } catch {
    return { backup: null, error: "Invalid or incomplete Velo backup. No changes were made." };
  }
}

export function snapshotWorkspace(scope: BackupScope) {
  const { owner } = workspaceScope();
  return createWorkspaceBackup({
    preferences: scope.preferences ? readPreferences() : undefined,
    history: scope.history ? readPersistedShelf(owner).items : undefined,
    collections: scope.collections ? readCollections() : undefined,
    watchedChannels: scope.watchedChannels ? readWatchData().channels : undefined,
    bookmarks: scope.bookmarks ? readBookmarks() : undefined,
    customPrompts: scope.customPrompts ? readCustomPrompts() : undefined,
    downloadArchive: scope.downloadArchive ? readDownloadArchive(owner) : undefined,
  }, scope);
}

export function backupSections(backup: WorkspaceBackup, scope: BackupScope): string[] {
  const labels = {
    history: "History", watchedChannels: "Channels", collections: "Lists", bookmarks: "Notes",
    customPrompts: "Prompts", preferences: "Shared preferences", downloadArchive: "Archive",
  };
  return backup.included.filter((key) => scope[key]).map((key) => {
    const value = backup[key];
    const count = Array.isArray(value) ? value.length :
      key === "downloadArchive" ? Object.keys(backup.downloadArchive!.entries).length : null;
    return labels[key] + (count === null ? "" : ` (${count})`);
  });
}

function restoreTargets(backup: WorkspaceBackup, storage: Storage) {
  const { owner } = workspaceScope();
  const stored: Record<BackupKey, string> = {
    preferences: PREFERENCES_KEY,
    history: shelfStorageKey(owner),
    collections: workspaceKey("collections"),
    bookmarks: workspaceKey("bookmarks"),
    customPrompts: workspaceKey("prompts"),
    watchedChannels: workspaceKey("watch"),
    downloadArchive: downloadArchiveStorageKey(owner),
  };
  return backup.included.map((key) => ({ key, name: stored[key], before: storage.getItem(stored[key]) }));
}

/** Stage every selected write before publishing to React. Roll back earlier
 * writes if localStorage rejects a later section, including quota failures. */
export function writeBackupSections(backup: WorkspaceBackup, storage: Storage, targets = restoreTargets(backup, storage)) {
  const { owner } = workspaceScope();
  const written: { name: string; before: string | null; after: string }[] = [];
  let conflict = false;
  try {
    for (const { key, name, before } of targets) {
      const value = key === "history"
        ? { ...readPersistedShelf(owner), items: backup.history }
        : key === "watchedChannels"
          ? { version: WATCH_VERSION, state: { ...readWatchData(), channels: backup.watchedChannels } }
          : backup[key];
      const after = JSON.stringify(value);
      if (storage.getItem(name) !== before) {
        conflict = true;
        throw new Error("Workspace changed.");
      }
      storage.setItem(name, after);
      written.push({ name, before, after });
    }
  } catch {
    for (const { name, before, after } of written.reverse()) {
      // Never undo a newer write from another tab.
      if (storage.getItem(name) !== after) continue;
      if (before === null) storage.removeItem(name);
      else storage.setItem(name, before);
    }
    if (conflict) throw new Error("Workspace changed in another tab. Review your selection and try again.");
    throw new Error("Could not save the backup. Check browser storage space and permissions.");
  }
}

export async function restoreWorkspace(backup: WorkspaceBackup, scope: BackupScope) {
  const session = workspaceScope();
  const selected = createWorkspaceBackup(backup, scope);
  const apply = () => {
    if (session !== workspaceScope() || session.owner !== useHistoryStore.getState().ownerId)
      throw new Error("Account changed. Open the backup again.");
    // Do not silently substitute the in-memory fallback in private browsing.
    const storage = typeof window === "undefined" ? browserStorage() : window.localStorage;
    const targets = restoreTargets(selected, storage);
    const undo = snapshotWorkspace({
      ...scope,
      ...Object.fromEntries(keys.filter((key) => !selected.included.includes(key)).map((key) => [key, false])),
    });
    writeBackupSections(selected, storage, targets);
    if (selected.preferences) usePreferencesStore.setState(selected.preferences);
    if (selected.history) useHistoryStore.getState().adoptOwner(session.owner);
    if (selected.collections) useCollectionsStore.setState({ collections: selected.collections });
    if (selected.watchedChannels) void useWatchStore.persist.rehydrate();
    if (selected.bookmarks) useBookmarksStore.setState({ items: selected.bookmarks });
    if (selected.customPrompts) useCustomPromptsStore.setState({ prompts: selected.customPrompts });
    return undo;
  };
  const restore = () => selected.history ? withHistoryLock(session.owner, apply) : apply();
  return selected.downloadArchive ? withDownloadArchiveLock(session.owner, restore) : restore();
}

export type StorageBucket = {
  category: string;
  keys: number;
  bytes: number;
};

// Match the key namespace before its optional owner suffix. Owner names
// can themselves contain words like "history" or "bookmarks".
const storageCategories = new Map([
  [PERSONAL_KEYS.bookmarks, "Bookmarks & Notes"],
  [PERSONAL_KEYS.collections, "Collections & Favorites"],
  [PERSONAL_KEYS.prompts, "Custom Prompts"],
  [PERSONAL_KEYS.searches, "Recent Searches"],
  [PERSONAL_KEYS.snapshots, "Bulk Queue & Snapshots"],
  [PERSONAL_KEYS.watch, "Channel Watch"],
  [PREFERENCES_KEY, "Preferences"],
  ["velo-history", "Download History"],
  ["velo-download-archive", "Duplicate Archive"],
  ["velo-bulk-queue", "Bulk Queue & Snapshots"],
]);

function storageCategory(key: string) {
  for (const [prefix, label] of storageCategories) {
    if (key === prefix || key.startsWith(`${prefix}:`)) return label;
  }
  return key.startsWith("velo-") ? "Other Workspace Data" : null;
}

/** Inspect browser localStorage usage across Velo workspace namespaces. */
export function inspectVeloStorageBreakdown(storage?: Pick<Storage, "length" | "key" | "getItem"> | null): {
  totalBytes: number;
  buckets: StorageBucket[];
} {
  const store = storage ?? (typeof window !== "undefined" ? browserStorage() : null);
  if (!store) return { totalBytes: 0, buckets: [] };
  const map = new Map<string, StorageBucket>();
  let totalBytes = 0;

  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key) continue;
    const cat = storageCategory(key);
    if (!cat) continue;
    const val = store.getItem(key) ?? "";
    const bytes = (key.length + val.length) * 2;
    totalBytes += bytes;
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
