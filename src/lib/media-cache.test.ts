import assert from "node:assert/strict";
import { test } from "node:test";
import { mediaCacheScope } from "./media-cache-owner.ts";
import { blobIsMedia, cacheBudget, cacheKey, isUsableCachedBlob, pickEvictions, planRecentSave, putCachedMedia, setMediaCacheOwner } from "./media-cache.ts";

test("cache key is unique per account", () => {
  setMediaCacheOwner("guest");
  assert.equal(cacheKey("dQw4w9WgXcQ", 137), "guest:dQw4w9WgXcQ:137");
  setMediaCacheOwner("u:alice");
  assert.equal(cacheKey("dQw4w9WgXcQ", 137), "u:alice:dQw4w9WgXcQ:137");
  assert.notEqual(cacheKey("dQw4w9WgXcQ", 137, "u:alice"), cacheKey("dQw4w9WgXcQ", 137, "u:bob"));
  setMediaCacheOwner("guest");
});

test("cache budget never exceeds 40% of quota or 180MB", () => {
  const gb = 1024 ** 3;
  assert.ok(cacheBudget(gb, 0, true) <= 180 * 1024 * 1024);
  assert.equal(cacheBudget(10 * 1024 * 1024, 8 * 1024 * 1024, false), Math.min(10 * 1024 * 1024 * 0.2, (2 * 1024 * 1024) * 0.7));
  assert.equal(cacheBudget(0, 0, false), 180 * 1024 * 1024);
});

test("evict oldest until under item and byte caps", () => {
  const drop = pickEvictions(
    [
      { key: "a", savedAt: 1, size: 50 },
      { key: "b", savedAt: 2, size: 50 },
      { key: "c", savedAt: 3, size: 50 },
    ],
    40,
    3,
    150,
  );
  assert.deepEqual(drop, ["a"]);
});

test("a blob bigger than the cache does not evict existing items", () => {
  const drop = pickEvictions(
    [
      { key: "a", savedAt: 1, size: 50 },
      { key: "b", savedAt: 2, size: 50 },
      { key: "c", savedAt: 3, size: 50 },
      { key: "d", savedAt: 4, size: 50 },
    ],
    200,
    4,
    150,
  );
  assert.deepEqual(drop, []);
});

test("Recent save: cache hit skips YouTube, miss fetches", () => {
  assert.equal(planRecentSave(true).action, "local");
  assert.equal(planRecentSave(false).action, "fetch");
  assert.match(planRecentSave(false).label, /fetching from YouTube/);
});

test("corrupt or tiny blobs are cache misses", () => {
  assert.equal(isUsableCachedBlob(null), false);
  assert.equal(isUsableCachedBlob(new Blob(["x"], { type: "video/mp4" })), false);
  assert.equal(isUsableCachedBlob(new Blob(["<html></html>"], { type: "text/html" })), false);
  assert.equal(isUsableCachedBlob(new Blob([new Uint8Array(4096)], { type: "video/mp4" })), true);
});

test("an account switch during a cache write discards the pending copy", async (t) => {
  const writes: unknown[] = [];
  const db = {
    close() {},
    transaction() {
      const tx = {
        oncomplete: () => {},
        objectStore: () => ({
          getAll() {
            const req = { result: [], onsuccess: () => {} };
            queueMicrotask(() => req.onsuccess());
            return req;
          },
          put(record: unknown) { writes.push(record); },
        }),
      };
      setImmediate(() => tx.oncomplete());
      return tx;
    },
  };
  const fakeIndexedDb = {
    open() {
      const req = { result: db, onsuccess: () => {} };
      queueMicrotask(() => req.onsuccess());
      return req;
    },
  };
  let notifyEstimate!: () => void;
  const estimateStarted = new Promise<void>((resolve) => { notifyEstimate = resolve; });
  let finishEstimate!: (value: { usage: number; quota: number }) => void;
  const estimate = new Promise<{ usage: number; quota: number }>((resolve) => { finishEstimate = resolve; });
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDb });
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { estimate: () => { notifyEstimate(); return estimate; } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "indexedDB");
    Reflect.deleteProperty(navigator, "storage");
    setMediaCacheOwner("guest");
  });
  const bytes = new Uint8Array(4096);
  bytes.set([0, 0, 0, 24, 102, 116, 121, 112]); // MP4 ftyp header
  const blob = new Blob([bytes], { type: "video/mp4" });
  setMediaCacheOwner("u:alice");
  const scope = mediaCacheScope();
  const pending = putCachedMedia({ videoId: "video", itag: 18, filename: "clip.mp4", blob });
  await estimateStarted;
  setMediaCacheOwner("u:bob");
  assert.equal(scope.signal.aborted, true);
  finishEstimate({ usage: 0, quota: 1024 ** 3 });
  await pending;
  assert.deepEqual(writes, []);
});


test("postprocessed media uses a distinct browser cache key", () => {
  assert.equal(cacheKey("dQw4w9WgXcQ", 137, "guest"), "guest:dQw4w9WgXcQ:137");
  assert.notEqual(
    cacheKey("dQw4w9WgXcQ", 137, "guest", "meta"),
    cacheKey("dQw4w9WgXcQ", 137, "guest", "split"),
  );
  assert.notEqual(
    cacheKey("dQw4w9WgXcQ", 137, "guest", "meta"),
    cacheKey("dQw4w9WgXcQ", 137, "guest"),
  );
});

test("a chapter ZIP is accepted as a downloadable artifact rather than mistaken for a block page", async () => {
  const bytes = new Uint8Array(4096);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  assert.equal(await blobIsMedia(new Blob([bytes], { type: "application/zip" })), true);
});
