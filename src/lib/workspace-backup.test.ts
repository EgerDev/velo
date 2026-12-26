import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeArchivePostprocess } from "./archive-postprocess.ts";
import { browserStorage } from "./browser-storage.ts";
import { useBookmarksStore } from "./bookmarks-store.ts";
import { isolateBrowserSession, useHistoryStore } from "./history-store.ts";
import { useWatchStore } from "./watch-store.ts";
import { workspaceKey } from "./workspace-owner.ts";
import { createEmptyDownloadArchive } from "./download-archive.ts";
import { DEFAULT_PREFERENCES } from "./preferences-store.ts";
import {
  createWorkspaceBackup,
  FULL_BACKUP_SCOPE,
  restoreWorkspace,
  snapshotWorkspace,
  writeBackupSections,
  inspectVeloStorageBreakdown,
  parseWorkspaceBackup,
  serializeWorkspaceBackup,
} from "./workspace-backup.ts";

test("workspace backup serializes and restores cleanly", () => {
  const backup = createWorkspaceBackup({
    preferences: DEFAULT_PREFERENCES,
    history: [
      {
        id: "jNQXAC9IVRw",
        title: "Me at the zoo",
        author: "jawed",
        thumbnail: "",
        duration: 19,
        url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
        lastItag: 18,
        lastPreset: "SD",
        lastExt: "mp4",
        downloadedAt: 1000,
        clip: { start: 1.5, end: 7.75 },
        audioTrack: { language: "de", ids: { 140: "140-7" } },
        exact: true,
        audioItag: 140,
        postprocess: normalizeArchivePostprocess({ embedMetadata: true }),
        note: "Test",
        tags: ["zoo"],
      },
    ],
    collections: [{ id: "favorites", name: "Favorites", items: [], createdAt: 0 }],
    watchedChannels: [{ channelId: "UC_x5XG1OV2P6uZZ5FSM9Ttw", title: "Google", lastSeenMs: 1, addedAt: 1, tags: ["tech"], muted: true, pinned: true, note: "Explore" }],
    bookmarks: [{ id: "b1", videoId: "jNQXAC9IVRw", videoTitle: "Me at the zoo", timestampSec: 5, note: "Elephants", createdAt: 1 }],
    customPrompts: [{ id: "p1", name: "Quiz", description: "5 Qs", body: "Quiz on {title}" }],
    downloadArchive: createEmptyDownloadArchive(),
  });

  const json = serializeWorkspaceBackup(backup);
  const res = parseWorkspaceBackup(json);
  assert.equal(res.error, null);
  assert.ok(res.backup);
  assert.deepEqual(res.backup, backup);
  const invalidClip = JSON.parse(json);
  invalidClip.history[0].clip = { start: 1, end: 1.5 };
  assert.ok(parseWorkspaceBackup(JSON.stringify(invalidClip)).error);
});

test("parseWorkspaceBackup rejects invalid JSON or wrong schema", () => {
  assert.ok(parseWorkspaceBackup("nope").error);
  assert.ok(parseWorkspaceBackup('{"app":"other","version":1}').error);
});

test("inspectVeloStorageBreakdown summarizes velo-* keys by category", () => {
  const entries = new Map<string, string>([
    ["velo-history:guest", "x".repeat(500)],
    ["velo-bookmarks:v1", "y".repeat(200)],
    ["other-app-key", "ignored"],
  ]);
  const keys = [...entries.keys()];
  const mockStorage = {
    length: keys.length,
    key: (i: number) => keys[i] ?? null,
    getItem: (k: string) => entries.get(k) ?? null,
  };
  const breakdown = inspectVeloStorageBreakdown(mockStorage);
  assert.equal(breakdown.buckets.length, 2);
  assert.equal(breakdown.buckets[0].category, "Download History");
  assert.ok(breakdown.totalBytes > 1400);
});

test("preview rejects missing, malformed, and incomplete sections before any changes", () => {
  const backup = createWorkspaceBackup({ bookmarks: [] });
  assert.ok(parseWorkspaceBackup('{"app":"velo","version":1}').error);
  for (const invalid of [
    { ...backup, bookmarks: [{}] },
    { ...backup, bookmarks: false },
    { ...backup, included: [] },
    { ...backup, included: ["history"] },
    { ...backup, included: ["history", "bookmarks"], history: [{ id: "a" }] },
  ]) assert.ok(parseWorkspaceBackup(JSON.stringify(invalid)).error);
  const legacy = {
    app: "velo", version: 1, exportedAt: backup.exportedAt, history: [], collections: [],
    customPrompts: [], bookmarks: [], downloadArchive: createEmptyDownloadArchive(), preferences: DEFAULT_PREFERENCES,
  };
  assert.deepEqual(parseWorkspaceBackup(JSON.stringify(legacy)).backup?.included, ["preferences"]);
});

test("selective restore preserves omitted sections, channel settings and allows undo", async (t) => {
  const prior = useHistoryStore.getState().ownerId;
  t.after(() => isolateBrowserSession(prior));
  isolateBrowserSession("u:restore");
  useBookmarksStore.getState().add({ videoId: "aaaaaaaaaaa", note: "keep", videoTitle: "Test", timestampSec: 2 });
  useWatchStore.getState().add({ channelId: "UC1", title: "My channel", note: "save", muted: true, pinned: true });
  useWatchStore.getState().setKeywordAlerts(["alerts"]);
  const previous = snapshotWorkspace(FULL_BACKUP_SCOPE);
  const partial = snapshotWorkspace({
    ...FULL_BACKUP_SCOPE, preferences: false, history: false, collections: false,
    bookmarks: false, customPrompts: false, downloadArchive: false,
  });
  assert.deepEqual(partial.included, ["watchedChannels"]);
  assert.equal(Object.hasOwn(partial, "preferences"), false);
  assert.equal(Object.hasOwn(partial, "bookmarks"), false);
  const undo = await restoreWorkspace({ ...partial, watchedChannels: [] }, FULL_BACKUP_SCOPE);
  assert.equal(useWatchStore.getState().channels.length, 0);
  assert.deepEqual(useWatchStore.getState().keywordAlerts, ["alerts"]);
  assert.deepEqual(useBookmarksStore.getState().items, previous.bookmarks);
  assert.deepEqual(undo.included, ["watchedChannels"]);
  await restoreWorkspace(undo, FULL_BACKUP_SCOPE);
  assert.deepEqual(useWatchStore.getState().channels, previous.watchedChannels);
});

test("quota failure on a later section rolls back the previous stored value", () => {
  const storage = browserStorage();
  const key = workspaceKey("bookmarks");
  const before = storage.getItem(key);
  const backup = createWorkspaceBackup({ bookmarks: [], customPrompts: [] });
  const failing = {
    getItem: storage.getItem.bind(storage),
    setItem(name: string, value: string) {
      if (name === workspaceKey("prompts")) throw new Error("quota");
      storage.setItem(name, value);
    },
    removeItem: storage.removeItem.bind(storage),
  };
  assert.throws(() => writeBackupSections(backup, failing as Storage), /storage/);
  assert.equal(storage.getItem(key), before);
});

test("restore detects changed storage before replacing it and preserves newer remote data on rollback", () => {
  const values = new Map<string, string>();
  const prompts = workspaceKey("prompts");
  const bookmarks = workspaceKey("bookmarks");
  const storage = {
    getItem: (name: string) => values.get(name) ?? null,
    setItem(name: string, value: string) {
      values.set(name, value);
      if (name === bookmarks) {
        values.set(prompts, "remote prompts");
        values.set(bookmarks, "remote bookmarks");
      }
    },
    removeItem: (name: string) => values.delete(name),
  };
  assert.throws(() => writeBackupSections(createWorkspaceBackup({ bookmarks: [], customPrompts: [] }), storage as unknown as Storage), /changed/);
  assert.equal(values.get(prompts), "remote prompts");
  assert.equal(values.get(bookmarks), "remote bookmarks");
});

test("storage estimates include both legacy and owner-scoped named snapshots", () => {
  const keys = ["velo.queue_snapshots.v1", "velo.queue_snapshots.v1:u:history", "velo.queue_snapshots.v10"];
  const result = inspectVeloStorageBreakdown({
    length: keys.length,
    key: (i) => keys[i],
    getItem: () => "x".repeat(5000),
  });
  const bytes = (10000 + keys[0].length + keys[1].length) * 2;
  assert.deepEqual(result, {
    totalBytes: bytes,
    buckets: [{ category: "Bulk Queue & Snapshots", keys: 2, bytes }],
  });
});
