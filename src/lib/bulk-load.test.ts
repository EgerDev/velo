import assert from "node:assert/strict";
import { test } from "node:test";
import { createBulkItems } from "./bulk-download.ts";
import { expandCollections, resolveBulkMetadata, submitBulkLinks } from "./bulk-load.ts";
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
  }) as unknown as typeof resolveBulkVideos;
  let current = items;
  await resolveBulkMetadata(items, (fn) => {
    current = fn(current);
  }, false, fakeResolve);
  assert.deepEqual(chunks, [50, 50, 20]);
  assert.equal(current.length, 120);
  assert.ok(current.every((item) => item.status === "ready"));
  assert.ok(current.every((item) => item.error === "offline fixture"));
});

test("metadata resolution fills archived duplicate rows without resurrecting them", async () => {
  const [item] = createBulkItems(["jNQXAC9IVRw"], "1080p");
  item.status = "skipped";
  item.skipReason = "archive";
  let current = [item];
  const fakeResolve: typeof resolveBulkVideos = ((input: { data: { ids: string[] } }) =>
    Promise.resolve(input.data.ids.map((id) => ({
      id,
      ok: true,
      video: {
        id,
        title: "Me at the zoo",
        author: "jawed",
        authorUrl: "https://www.youtube.com/channel/UC" + "a".repeat(22),
        duration: 19,
        viewCount: null,
        likeCount: null,
        publishedAt: null,
        thumbnail: "",
        url: `https://www.youtube.com/watch?v=${id}`,
        isLive: false,
        isUpcoming: false,
        description: null,
        formats: [],
        presets: [{ id: "1080p", itag: 137, audioItag: 140, ext: "mp4", kind: "av", size: 1024 }],
        captions: [],
      },
    })))) as unknown as typeof resolveBulkVideos;
  await resolveBulkMetadata([item], (fn) => {
    current = fn(current);
  }, false, fakeResolve);
  assert.equal(current[0]?.status, "skipped");
  assert.equal(current[0]?.channelId, "UC" + "a".repeat(22));
  assert.equal(current[0]?.skipReason, "archive");
  assert.equal(current[0]?.title, "Me at the zoo");
});

test("collection expansion limits requests, preserves order and drops stale responses", async () => {
  let active = 0;
  let peak = 0;
  let calls = 0;
  const ordered: string[] = [];
  const requests = Array.from({ length: 10 }, (_, i) => ({
    run: async () => {
      peak = Math.max(peak, ++active);
      calls++;
      if (i % 2 === 0) await Promise.resolve();
      active--;
      if (i === 1) throw new Error("unavailable");
      return i;
    },
  }));
  await expandCollections(requests, () => calls >= 9, (result, i) => {
    ordered.push(result.status === "fulfilled" ? String(result.value) : "error" + i);
  });
  assert.ok(peak <= 3 && peak > 1);
  assert.equal(calls, 9);
  assert.deepEqual(ordered, ["0", "error1", "2", "3", "4", "5"]);
});

test("a held submission cannot start a second collection group or clear a new paste", async () => {
  let text = "playlist A";
  const pending = { current: false };
  const waits: boolean[] = [];
  const started: string[] = [];
  let finish!: () => void;
  const held = new Promise<void>((resolve) => { finish = resolve; });
  const submit = () => submitBulkLinks(
    pending, text,
    (update) => { text = update(text); },
    (loading) => { waits.push(loading); },
    async (clear) => {
      started.push(text);
      await held;
      clear();
    },
  );
  const first = submit();
  await submit();
  text = "playlist B";
  await submit();
  finish();
  await first;
  assert.equal(text, "playlist B");
  assert.deepEqual(started, ["playlist A"]);
  await submit();
  assert.deepEqual(started, ["playlist A", "playlist B"]);
  assert.equal(text, "");
  assert.deepEqual(waits, [true, false, true, false]);
});

test("a rejected collection submission releases its busy state for retry", async () => {
  const pending = { current: false };
  const waits: boolean[] = [];
  await assert.rejects(submitBulkLinks(pending, "A", () => assert.fail("draft cleared"),
    (loading) => waits.push(loading), async () => { throw new Error("offline"); }), /offline/);
  assert.equal(pending.current, false);
  assert.deepEqual(waits, [true, false]);
});
