// Run with Node 24 from the repository root. Synthetic data only.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEmptyDownloadArchive,
  importUrlsIntoArchive,
  importYtdlpArchiveText,
} from "../src/lib/download-archive.ts";
import * as transcripts from "../src/lib/transcript-tools.ts";
import { writeZipArchive } from "../src/lib/zip-archive.server.ts";
import { unzipSync } from "fflate";

const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
async function measure(name, run, check) {
  const times = [],
    cpu = [];
  for (let i = -1; i < 7; i++) {
    const usage = process.cpuUsage();
    const start = performance.now();
    const result = await run();
    const elapsed = performance.now() - start;
    const { user, system } = process.cpuUsage(usage);
    if (i >= 0) {
      times.push(elapsed);
      cpu.push((user + system) / 1000);
    }
    if (i === -1 || i === 6) await check(result);
  }
  console.log(name, JSON.stringify({ ms: median(times), cpuMs: median(cpu), samples: times }));
}

const ids = Array.from({ length: 2500 }, (_, i) => String(i).padStart(11, "0"));
const lines = ids.map((id) => "youtube " + id).join("\n");
const urls = ids
  .slice(0, 1000)
  .map((id) => "https://youtu.be/" + id)
  .join("\n");
const empty = createEmptyDownloadArchive();
const cue = (id) => ({
  id,
  start: id * 2,
  end: id * 2 + 1.9,
  startFormatted: String(id * 2),
  endFormatted: String(id * 2 + 1.9),
  text: `This is a short example sentence about CPU usage for sample ${id}.`,
});
const primary = Array.from({ length: 6000 }, (_, i) => cue(i));
const secondary = primary.map((c) => ({ ...c, start: c.start + 0.2, text: "Translation " + c.id }));
const chapters = primary
  .filter((c) => c.id % 50 === 0)
  .map((c) => ({ ...c, title: "Section " + c.id }));
const video = { id: ids[0], title: "Test", author: "Velo", url: "https://velo.test/" };
const selected = process.argv.slice(2);
if (!selected.length || selected.includes("archive")) {
  await measure(
    "yt-dlp",
    () => importYtdlpArchiveText(empty, lines),
    ({ archive, added }) => {
      assert.equal(added, ids.length);
      assert.deepEqual(
        Object.values(archive.entries).map((e) => e.videoId),
        ids.slice(-2000),
      );
    },
  );
  await measure(
    "urls",
    () => importUrlsIntoArchive(empty, urls),
    ({ archive, added }) => {
      assert.equal(added, 1000);
      assert.deepEqual(
        Object.values(archive.entries).map((e) => e.videoId),
        ids.slice(0, 1000),
      );
    },
  );
}
if (!selected.length || selected.includes("cues")) {
  const lint = transcripts.summarizeSubtitleLint ?? transcripts.lintSubtitles;
  await measure(
    "lint counts",
    () => lint(primary),
    (report) => {
      assert.equal(report.issueCount ?? report.issues.length, 12000);
      assert.equal(report.highCpsCount, 6000);
      assert.equal(report.longLineCount, 6000);
    },
  );
  await measure(
    "bilingual",
    () => transcripts.mergeBilingualCues(primary, secondary),
    (result) => {
      assert.deepEqual(
        result.map((c) => c.text),
        primary.map((c) => c.text + "\nTranslation " + c.id),
      );
    },
  );
  await measure(
    "markdown",
    () => transcripts.cuesToMarkdown(primary, video, chapters),
    (text) => {
      assert.equal(text.match(/^## /gm).length, 120);
      assert.deepEqual(
        text.match(/sample \d+\./g),
        primary.map((c) => "sample " + c.id + "."),
      );
    },
  );
}
if (!selected.length || selected.includes("zip")) {
  const dir = await mkdtemp(join(tmpdir(), "velo-bench-"));
  try {
    const path = join(dir, "input.bin"),
      dest = join(dir, "output.zip");
    const bytes = Buffer.alloc(8 * 1024 * 1024, 79);
    await writeFile(path, bytes);
    const entries = Array.from({ length: 8 }, (_, i) => ({ path, name: i + ".bin" }));
    await measure(
      "zip",
      () => writeZipArchive(dest, entries),
      async () => {
        const files = unzipSync(await readFile(dest));
        for (const entry of entries) assert.ok(bytes.equals(files[entry.name]));
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
