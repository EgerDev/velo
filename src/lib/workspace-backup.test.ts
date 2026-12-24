import assert from "node:assert/strict";
import { test } from "node:test";
import { createEmptyDownloadArchive } from "./download-archive.ts";
import { DEFAULT_PREFERENCES } from "./preferences-store.ts";
import {
  createWorkspaceBackup,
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
      },
    ],
    collections: [{ id: "favorites", name: "Favorites", items: [], createdAt: 0 }],
    watchedChannels: [{ channelId: "UC_x5XG1OV2P6uZZ5FSM9Ttw", title: "Google", lastSeenMs: 1, addedAt: 1, tags: ["tech"] }],
    bookmarks: [{ id: "b1", videoId: "jNQXAC9IVRw", videoTitle: "Me at the zoo", timestampSec: 5, note: "Elephants", createdAt: 1 }],
    customPrompts: [{ id: "p1", name: "Quiz", description: "5 Qs", body: "Quiz on {title}" }],
    downloadArchive: createEmptyDownloadArchive(),
  });

  const json = serializeWorkspaceBackup(backup);
  const res = parseWorkspaceBackup(json);
  assert.equal(res.error, null);
  assert.ok(res.backup);
  assert.equal(res.backup.history.length, 1);
  assert.equal(res.backup.watchedChannels[0].tags?.[0], "tech");
  assert.equal(res.backup.bookmarks[0].note, "Elephants");
  assert.equal(res.backup.customPrompts[0].name, "Quiz");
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
