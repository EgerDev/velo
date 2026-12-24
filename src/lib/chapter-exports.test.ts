import assert from "node:assert/strict";
import { test } from "node:test";
import type { Chapter } from "./chapters.ts";
import {
  chaptersToAudacityLabels,
  chaptersToFfmetadata,
  chaptersToPodloveJson,
  chaptersToResolveCsv,
  chaptersToYouTubeComment,
  exportChaptersAs,
} from "./chapter-exports.ts";

const SAMPLE: Chapter[] = [
  { index: 0, start: 0, end: 65, title: "Intro = Welcome", startFormatted: "0:00" },
  { index: 1, start: 65, end: 185, title: 'Deep Dive, "Part 1"', startFormatted: "1:05" },
];

test("chapter export suite emits valid comment, audacity, ffmetadata, podlove, and resolve CSV", () => {
  assert.equal(chaptersToYouTubeComment(SAMPLE), '0:00 Intro = Welcome\n1:05 Deep Dive, "Part 1"');

  const audacity = chaptersToAudacityLabels(SAMPLE);
  assert.ok(audacity.includes("0.000000\t65.000000\tIntro = Welcome"));

  const ff = chaptersToFfmetadata(SAMPLE, { title: "Demo;Video", author: "Host" });
  assert.ok(ff.startsWith(";FFMETADATA1\n"));
  assert.ok(ff.includes("title=Demo\\;Video"));
  assert.ok(ff.includes("START=65000\nEND=185000"));
  assert.ok(ff.includes("title=Intro \\= Welcome"));

  const pod = JSON.parse(chaptersToPodloveJson(SAMPLE)) as { chapters: Array<{ start: string; title: string }> };
  assert.equal(pod.chapters.length, 2);
  assert.equal(pod.chapters[1].start, "1:05");

  const csv = chaptersToResolveCsv(SAMPLE);
  assert.ok(csv.includes("00:01:05:00"));
  assert.ok(csv.includes('"Deep Dive, ""Part 1"""'));

  const bundle = exportChaptersAs(SAMPLE, "ffmetadata", { videoId: "dQw4w9WgXcQ" });
  assert.equal(bundle.filename, "dQw4w9WgXcQ-ffmetadata.txt");
});
