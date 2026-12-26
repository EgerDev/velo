import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { unzipSync, strFromU8 } from "fflate";
import { writeZipArchive } from "./zip-archive.server.ts";
import { muxOutputFilename, packageSplitChapters } from "./split-chapters.server.ts";

test("writeZipArchive streams a valid zip with the requested entry names and bytes", async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), "velo-zip-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const a = join(dir, "a.bin");
  const b = join(dir, "b.txt");
  const bytes = Buffer.alloc(128 * 1024, 7);
  await writeFile(a, bytes);
  await writeFile(b, "chapter notes");
  const dest = join(dir, "out.zip");

  await writeZipArchive(dest, [
    { path: a, name: "01 - Intro.mp4" },
    { path: b, name: "notes/02 - Body.txt" },
  ]);

  const entries = unzipSync(new Uint8Array(await readFile(dest)));
  assert.deepEqual(Object.keys(entries), ["01 - Intro.mp4", "notes/02 - Body.txt"]);
  assert.deepEqual(Buffer.from(entries["01 - Intro.mp4"]!), bytes);
  assert.equal(strFromU8(entries["notes/02 - Body.txt"]!), "chapter notes");
});

test("split chapters are packaged as chapter files only, in order, without the full original media", async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), "velo-split-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "media.mp4"), "original");
  await writeFile(join(dir, "chapter-02 - Demo - Body.mp4"), "body");
  await writeFile(join(dir, "chapter-01 - Demo - Intro.mp4"), "intro");

  const zipName = await packageSplitChapters({ dir });
  assert.equal(zipName, "media-chapters.zip");
  const entries = unzipSync(new Uint8Array(await readFile(join(dir, zipName))));
  assert.deepEqual(Object.keys(entries), ["01 - Demo - Intro.mp4", "02 - Demo - Body.mp4"]);
  assert.equal(strFromU8(entries["01 - Demo - Intro.mp4"]!), "intro");
  assert.equal(entries["media.mp4"], undefined);
});

test("split chapter packaging fails honestly when yt-dlp found no chapters", async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), "velo-split-empty-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "media.mp4"), "original");
  await assert.rejects(() => packageSplitChapters({ dir }), /no chapters/i);
});


test("mux output selects the chapter ZIP only when split chapters were requested", async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), "velo-mux-output-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "media.mp4"), "original");
  assert.equal(await muxOutputFilename(dir, "media.mp4", undefined), "media.mp4");
  await writeFile(join(dir, "chapter-01 - Demo - Intro.mp4"), "intro");
  assert.equal(
    await muxOutputFilename(dir, "media.mp4", {
      embedMetadata: false,
      embedChapters: false,
      embedThumbnail: false,
      embedSubtitles: false,
      subtitleLang: null,
      subtitleAuto: false,
      removeSponsorblock: false,
      splitChapters: true,
    }),
    "media-chapters.zip",
  );
});

test("stored ZIP entries carry the full CRC across chunk boundaries and reset for an empty file", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "velo-zip-crc-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "multi");
  const empty = join(dir, "empty");
  const dest = join(dir, "out.zip");
  await writeFile(path, Buffer.alloc(1024 * 1024 + 19, 7));
  await writeFile(empty, "");
  await writeZipArchive(dest, [{ path, name: "multi" }, { path: empty, name: "empty" }]);
  // unzipSync checks the bytes but doesn't verify the central directory's CRC.
  const zip = await readFile(dest);
  let offset = zip.readUInt32LE(zip.length - 6);
  for (const crc of [0x43730f56, 0]) {
    assert.equal(zip.readUInt32LE(offset), 0x02014b50);
    assert.equal(zip.readUInt32LE(offset + 16), crc);
    offset += 46 + zip.readUInt16LE(offset + 28) + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
  }
});

test("ZIP output errors are caught without an unhandled rejection in strict Node", {
  skip: process.platform !== "linux",
}, async (t) => {
  const { execFileSync } = await import("node:child_process");
  const dir = await mkdtemp(join(tmpdir(), "velo-zip-full-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "source");
  await writeFile(path, Buffer.alloc(516_000));
  const module = new URL("./zip-archive.server.ts", import.meta.url).href;
  const code = `
    import { writeZipArchive } from ${JSON.stringify(module)};
    import assert from "node:assert/strict";
    await assert.rejects(
      writeZipArchive("/dev/full", [{ path: ${JSON.stringify(path)}, name: "chapter.mp4" }]),
      { code: "ENOSPC" },
    );
  `;
  execFileSync(process.execPath, ["--unhandled-rejections=strict", "--input-type=module", "-e", code]);
});

test("a missing chapter rejects the archive and removes its partial output", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "velo-zip-partial-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "source");
  const dest = join(dir, "partial.zip");
  await writeFile(path, Buffer.alloc(8192));
  await assert.rejects(writeZipArchive(dest, [
    { path, name: "one.mp4" },
    { path: join(dir, "missing"), name: "two.mp4" },
  ]), { code: "ENOENT" });
  await assert.rejects(readFile(dest), { code: "ENOENT" });
});

test("the mux job signal interrupts ZIP writes and removes the partial archive", async (t) => {
  const { stat, truncate } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "velo-zip-abort-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "chapter-01 - Fixture.mp4");
  const output = join(dir, "media-chapters.zip");
  await writeFile(input, "");
  await truncate(input, 32 * 1024 * 1024);
  const job = new AbortController();
  const result = muxOutputFilename(dir, "media.mp4", { splitChapters: true }, job.signal);
  const rejected = assert.rejects(result, { name: "AbortError" });
  // Wait on the actual first write instead of racing a fixed timeout.
  for (let i = 0; i < 5000; i++) {
    if ((await stat(output).catch(() => null))?.size) break;
  }
  const size = (await stat(output)).size;
  job.abort();
  await rejected;
  assert.ok(size > 0 && size < 32 * 1024 * 1024);
  await assert.rejects(stat(output), { code: "ENOENT" });
});

test("a local ZIP write failure stays terminal across the HTTP boundary", async (t) => {
  const { mkdir } = await import("node:fs/promises");
  const { DownloadError, errorFromResponse, shouldEscalateSave } = await import("./download-error.ts");
  const dir = await mkdtemp(join(tmpdir(), "velo-zip-error-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "chapter-01 - Fixture.mp4"), "chapter");
  await mkdir(join(dir, "media-chapters.zip"));
  const error = await muxOutputFilename(dir, "media.mp4", { splitChapters: true }).catch((e: unknown) => e);
  assert.ok(error instanceof DownloadError);
  assert.equal(error.code, "archive");
  const response = Response.json({ code: error.code, error: error.message }, { status: 500 });
  assert.equal(shouldEscalateSave(await errorFromResponse(response)), false);
});
