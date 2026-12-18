import assert from "node:assert/strict";
import { test } from "node:test";
import { createBulkItems } from "./bulk-download.ts";
import { resolveBulkMetadata } from "./bulk-load.ts";
import type { resolveBulkVideos } from "./resolve-video.ts";

function videoIds(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `video${String(index).padStart(6, "0")}`);
}

test("bulk metadata resolution chunks large collections into server-sized requests", async () => {
  const ids = videoIds(120);
  const items = createBulkItems(ids, "1080p");
  const chunks: number[] = [];
  const fakeResolve: typeof resolveBulkVideos = ((input: { data: { ids: string[] } }) => {
    chunks.push(input.data.ids.length);
    return Promise.resolve(input.data.ids.map((id) => ({ id, ok: false, error: "offline fixture" })));
  }) as typeof resolveBulkVideos;
  let current = items;
  await resolveBulkMetadata(items, (fn) => {
    current = fn(current);
  }, false, fakeResolve);
  assert.deepEqual(chunks, [50, 50, 20]);
  assert.equal(current.length, 120);
  assert.ok(current.every((item) => item.status === "ready"));
  assert.ok(current.every((item) => item.error === "offline fixture"));
});
