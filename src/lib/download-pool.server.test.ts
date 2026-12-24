import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  MAX_YTDLP,
  acquireYtdlpSlot,
  ensureMuxCacheDir,
  isQueueError,
  mediaFileResponse,
  moveFile,
  muxCacheGet,
  muxCachePut,
  queueError,
  wipeMuxCache,
  ytdlpSlotSnapshot,
} from "./download-pool.server.ts";

test("mux cache directory failure is reported and not swallowed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "velo-mux-fail-"));
  const blocker = join(dir, "not-a-directory");
  await writeFile(blocker, "x");
  await assert.rejects(() => ensureMuxCacheDir(join(blocker, "child")));
  await rm(dir, { recursive: true, force: true });
});

test("queue error is classified", () => {
  assert.equal(isQueueError(queueError()), true);
  assert.equal(isQueueError(new Error("Lots of people are saving right now.")), true);
  assert.equal(isQueueError(new Error("network")), false);
});

test("yt-dlp slot caps inflight at MAX_YTDLP and queues the rest", async () => {
  const held: Array<() => void> = [];
  for (let i = 0; i < MAX_YTDLP; i++) {
    held.push(await acquireYtdlpSlot());
  }
  assert.equal(ytdlpSlotSnapshot().inflight, MAX_YTDLP);

  let granted = false;
  const waiter = acquireYtdlpSlot().then((release) => {
    granted = true;
    release();
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(granted, false);
  assert.equal(ytdlpSlotSnapshot().queued, 1);

  held.pop()?.();
  await waiter;
  assert.equal(granted, true);

  for (const release of held) release();
  assert.equal(ytdlpSlotSnapshot().inflight, 0);
  assert.equal(ytdlpSlotSnapshot().queued, 0);
});

/** ≥2048 bytes and an `ftyp` box at offset 4, so peekMedia accepts it. */
function fakeMedia(): Buffer {
  const buf = Buffer.alloc(4096);
  buf.writeUInt32BE(buf.length, 0);
  buf.write("ftypiso5", 4, "ascii");
  return buf;
}

test("a row already removed during muxCacheGet's awaits must not evict an unrelated entry", async (t: TestContext) => {
  const srcDir = await mkdtemp(join(tmpdir(), "velo-pool-test-"));
  t.after(async () => {
    await wipeMuxCache();
    await rm(srcDir, { recursive: true, force: true });
  });
  await wipeMuxCache();

  const write = async (name: string) => {
    const path = join(srcDir, name);
    await writeFile(path, fakeMedia());
    return path;
  };
  const hitB = await muxCachePut("vid-b", 137, await write("b.mp4"), "b.mp4");
  const hitC = await muxCachePut("vid-c", 137, await write("c.mp4"), "c.mp4");
  const hitA = await muxCachePut("vid-a", 137, await write("a.mp4"), "a.mp4");

  // Fixture sanity: all three resolve from the cache before the fault.
  assert.ok(await muxCacheGet("vid-b", 137));
  assert.ok(await muxCacheGet("vid-c", 137));
  assert.ok(await muxCacheGet("vid-a", 137));

  // Delete A's cached file so stat() inside muxCacheGet throws.
  await unlink(hitA.path);

  // Two overlapping gets for A: both find the SAME row synchronously, then
  // both suspend on stat(). The first catch legitimately drops the row; the
  // second catch then runs holding a row that is no longer in the index —
  // the old splice(indexOf(row)) became splice(-1, 1) there, deleting the
  // last healthy entry (C) from the index while orphaning its file on disk.
  const [r1, r2] = await Promise.all([muxCacheGet("vid-a", 137), muxCacheGet("vid-a", 137)]);
  assert.equal(r1, null);
  assert.equal(r2, null);

  // The unrelated entries are still in the index (length and content
  // unchanged by the stale drop: only A's row went away)...
  assert.ok(await muxCacheGet("vid-b", 137), "entry B was dropped by a stale splice");
  assert.ok(await muxCacheGet("vid-c", 137), "entry C was dropped by a stale splice");
  // ...and no unrelated file was unlinked.
  assert.ok((await stat(hitB.path)).size > 0);
  assert.ok((await stat(hitC.path)).size > 0);
  // A itself is fully gone: no index row, no file left behind.
  assert.equal(await muxCacheGet("vid-a", 137), null);
  await assert.rejects(stat(hitA.path));
});

test("caching a mux moves the file instead of duplicating it", async (t: TestContext) => {
  const srcDir = await mkdtemp(join(tmpdir(), "velo-pool-move-"));
  t.after(async () => {
    await wipeMuxCache();
    await rm(srcDir, { recursive: true, force: true });
  });
  await wipeMuxCache();
  const src = join(srcDir, "media.mp4");
  await writeFile(src, fakeMedia());
  const { ino } = await stat(src);

  const hit = await muxCachePut("vid-move", 137, src, "media.mp4");

  assert.equal((await stat(hit.path)).ino, ino, "same inode: no bytes were rewritten");
  await assert.rejects(stat(src));
});

test("a cache on another filesystem falls back to a copy", async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), "velo-pool-exdev-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "src.mp4");
  const dest = join(dir, "dest.mp4");
  await writeFile(src, fakeMedia());

  await moveFile(src, dest, async () => {
    throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
  });
  assert.deepEqual(await readFile(dest), fakeMedia());
  await assert.rejects(stat(src));

  await assert.rejects(
    moveFile(dest, src, async () => {
      throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
    }),
    /no space left/,
  );
});

test("mediaFileResponse tells the client the real container", async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), "velo-pool-mime-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cases: [string, string][] = [
    ["media.mkv", "video/x-matroska"],
    ["media.mp4", "video/mp4"],
    ["media.webm", "video/webm"],
    ["media.m4a", "audio/mp4"],
    ["media.mp3", "audio/mpeg"],
  ];
  for (const [filename, mime] of cases) {
    const path = join(dir, filename);
    await writeFile(path, fakeMedia());
    const res = mediaFileResponse(path, filename, "test", "anon", 4096);
    assert.equal(res.headers.get("Content-Type"), mime, filename);
    assert.equal(res.headers.get("Content-Disposition"), `attachment; filename="${filename}"`);
    await res.body?.cancel();
  }
});


test("mux cache entries are isolated by postprocess variant", async (t: TestContext) => {
  const srcDir = await mkdtemp(join(tmpdir(), "velo-pool-variant-"));
  t.after(async () => {
    await wipeMuxCache();
    await rm(srcDir, { recursive: true, force: true });
  });
  await wipeMuxCache();
  const src = join(srcDir, "media.mp4");
  await writeFile(src, fakeMedia());
  await muxCachePut("vid-post", 137, src, "media.mp4", "meta");
  assert.equal(await muxCacheGet("vid-post", 137), null);
  assert.equal(await muxCacheGet("vid-post", 137, "split"), null);
  assert.ok(await muxCacheGet("vid-post", 137, "meta"));
});

test("zip chapter bundles keep their zip mime and can be cached", async (t: TestContext) => {
  const srcDir = await mkdtemp(join(tmpdir(), "velo-pool-zip-"));
  t.after(async () => {
    await wipeMuxCache();
    await rm(srcDir, { recursive: true, force: true });
  });
  await wipeMuxCache();
  const zip = Buffer.alloc(4096);
  zip.write("PK\u0003\u0004", 0, "latin1");
  const src = join(srcDir, "media-chapters.zip");
  await writeFile(src, zip);
  const hit = await muxCachePut("vid-zip", 137, src, "media-chapters.zip", "split");
  assert.ok(await muxCacheGet("vid-zip", 137, "split"));
  const res = mediaFileResponse(hit.path, hit.filename, "test", "anon", hit.size);
  assert.equal(res.headers.get("Content-Type"), "application/zip");
  await res.body?.cancel();
});
