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
