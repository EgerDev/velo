import assert from "node:assert/strict";
import { test } from "node:test";
import { createBulkItems, DEFAULT_BULK_OPTIONS } from "./bulk-download.ts";
import {
  parseBulkQueueSnapshot,
  readPersistedBulkQueue,
  serializeBulkQueueSnapshot,
  writePersistedBulkQueue,
} from "./bulk-persistence.ts";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() { return map.size; },
  };
}

test("queue snapshots round-trip settings and item metadata", () => {
  const [item] = createBulkItems(["jNQXAC9IVRw"], "720p");
  item.title = "Me at the zoo";
  item.author = "jawed";
  item.channelId = "UC" + "a".repeat(22);
  item.collectionTitle = "Favorites";
  item.collectionIndex = 3;
  const snapshot = {
    version: 1 as const,
    updatedAt: 123,
    items: [item],
    globalPreset: "720p" as const,
    expandPlaylists: false,
    playlistLimit: 200,
    outputTemplate: "{index} - {title}.{ext}",
    queueOptions: { ...DEFAULT_BULK_OPTIONS, maxConcurrency: 3, sanitizationMode: "ascii-slug" as const },
  };
  const restored = parseBulkQueueSnapshot(serializeBulkQueueSnapshot(snapshot));
  assert.equal(restored?.items.length, 1);
  assert.equal(restored?.items[0]?.title, "Me at the zoo");
  assert.equal(restored?.items[0]?.collectionTitle, "Favorites");
  assert.equal(restored?.items[0]?.collectionIndex, 3);
  assert.equal(restored?.globalPreset, "720p");
  assert.equal(restored?.expandPlaylists, false);
  assert.equal(restored?.playlistLimit, 200);
  assert.equal(restored?.outputTemplate, "{index} - {title}.{ext}");
  assert.equal(restored?.queueOptions.maxConcurrency, 3);
  assert.equal(restored?.queueOptions.sanitizationMode, "ascii-slug");
  assert.equal(restored?.items[0].channelId, item.channelId);
});

test("interrupted active items restore as ready instead of pretending partial files resume", () => {
  const downloading = createBulkItems(["jNQXAC9IVRw"], "1080p")[0];
  downloading.status = "downloading";
  downloading.progress = 73;
  downloading.downloadUrl = "blob:stale";
  const resolving = createBulkItems(["aqz-KE-bpKQ"], "audio")[0];
  resolving.status = "resolving";
  resolving.progress = 42;
  const completed = createBulkItems(["5Eqb_-j3FDA"], "360p")[0];
  completed.status = "completed";
  completed.progress = 100;
  const snapshot = {
    version: 1 as const,
    updatedAt: 1,
    items: [downloading, resolving, completed],
    globalPreset: "1080p" as const,
    expandPlaylists: true,
    playlistLimit: 100,
    outputTemplate: "{title}.{ext}",
    queueOptions: DEFAULT_BULK_OPTIONS,
  };
  const restored = parseBulkQueueSnapshot(serializeBulkQueueSnapshot(snapshot));
  assert.equal(restored?.items[0]?.status, "ready");
  assert.equal(restored?.items[0]?.progress, 0);
  assert.equal(restored?.items[0]?.downloadUrl, null);
  assert.equal(restored?.items[1]?.status, "ready");
  assert.equal(restored?.items[1]?.progress, 0);
  assert.equal(restored?.items[2]?.status, "completed");
  assert.equal(restored?.items[2]?.progress, 100);
});

test("malformed snapshots and malformed items are discarded safely", () => {
  assert.equal(parseBulkQueueSnapshot("not json"), null);
  assert.equal(parseBulkQueueSnapshot('{"version":99}'), null);
  const restored = parseBulkQueueSnapshot(JSON.stringify({
    version: 1,
    updatedAt: 1,
    items: [
      { id: "bad", preset: "1080p" },
      { id: "jNQXAC9IVRw", preset: "1080p", status: "downloading", progress: 20 },
    ],
  }));
  assert.equal(restored?.items.length, 1);
  assert.equal(restored?.items[0]?.id, "jNQXAC9IVRw");
  assert.equal(restored?.items[0]?.status, "ready");
});

test("queue storage is isolated per owner", () => {
  const storage = memoryStorage();
  const item = createBulkItems(["jNQXAC9IVRw"], "1080p")[0];
  writePersistedBulkQueue("u:alice", {
    version: 1,
    updatedAt: 1,
    items: [item],
    globalPreset: "1080p",
    expandPlaylists: true,
    playlistLimit: 100,
    outputTemplate: "{title}.{ext}",
    queueOptions: DEFAULT_BULK_OPTIONS,
  }, storage);
  assert.equal(readPersistedBulkQueue("u:alice", storage)?.items.length, 1);
  assert.equal(readPersistedBulkQueue("u:bob", storage), null);
  assert.equal(readPersistedBulkQueue("guest", storage), null);
});

test("queue recovery preserves custom names and rows beyond the former 1,000 item cutoff", () => {
  const storage = memoryStorage();
  for (const count of [999, 1000, 1001]) {
    const items = createBulkItems(Array.from({ length: count }, (_, i) => String(i).padStart(11, "0")));
    items[0].customFilename = "Chapter 1 – Café";
    items[0].selectedItag = 137; // older saves can have a stale selection
    items[count - 1].preset = "audio";
    const snapshot = {
      version: 1 as const, updatedAt: 1, items, globalPreset: "1080p" as const,
      expandPlaylists: true, playlistLimit: 500, outputTemplate: "{title}.{ext}", queueOptions: DEFAULT_BULK_OPTIONS,
    };
    assert.equal(writePersistedBulkQueue("guest", snapshot, storage), true);
    const restored = readPersistedBulkQueue("guest", storage);
    assert.deepEqual(restored?.items.map((row) => row.id), items.map((row) => row.id));
    assert.equal(restored?.items[0].customFilename, "Chapter 1 – Café");
    assert.equal(restored?.items[0].selectedItag, null);
    assert.equal(restored?.items.at(-1)?.preset, "audio");
    const full = { ...storage, setItem: () => { throw new Error("quota exceeded"); } };
    assert.equal(writePersistedBulkQueue("guest", { ...snapshot, items: [] }, full), false);
    assert.equal(readPersistedBulkQueue("guest", storage)?.items.length, count);
  }
});
