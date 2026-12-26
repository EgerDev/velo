import assert from "node:assert/strict";
import { parseWebVttIntoCues } from "./transcript.ts";
import { test } from "node:test";
import {
  bookmarksToClipRanges,
  exportBookmarksAs,
  exportBookmarksMarkdown,
  parseTimestampBookmarkLines,
  sanitizeBookmarks,
  type VideoBookmark,
} from "./bookmarks-store.ts";

test("sanitizeBookmarks filters corrupt entries, preserves valid tags, and clamps notes", () => {
  const clean = sanitizeBookmarks([
    { id: "1", videoId: "dQw4w9WgXcQ", videoTitle: "Test", timestampSec: 42.8, note: "Chorus", tag: "quote", createdAt: 100 },
    { id: "2", videoId: "dQw4w9WgXcQ", videoTitle: "Test", timestampSec: 10, note: "Bad tag", tag: "unknown", createdAt: 101 },
    { id: "bad", videoId: 123, timestampSec: -5 },
  ]);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].timestampSec, 42);
  assert.equal(clean[0].tag, "quote");
  assert.equal(clean[1].tag, undefined);
});

test("exportBookmarksMarkdown and exportBookmarksAs emit chronological Markdown, Chapters, SRT, CSV, and JSON", () => {
  const sample: VideoBookmark[] = [
    { id: "2", videoId: "dQw4w9WgXcQ", videoTitle: "My Video", timestampSec: 125, note: "Second", tag: "clip", createdAt: 2 },
    { id: "1", videoId: "dQw4w9WgXcQ", videoTitle: "My Video", timestampSec: 15, note: "First", tag: "quote", createdAt: 1 },
  ];
  const md = exportBookmarksMarkdown("My Video", "dQw4w9WgXcQ", sample);
  assert.ok(md.includes("- [0:15](https://youtu.be/dQw4w9WgXcQ?t=15) [quote] First"));
  assert.ok(md.includes("- [2:05](https://youtu.be/dQw4w9WgXcQ?t=125) [clip] Second"));
  assert.ok(md.indexOf("0:15") < md.indexOf("2:05"));

  const chapters = exportBookmarksAs("My Video", "dQw4w9WgXcQ", sample, "chapters");
  assert.equal(chapters.content, "0:15 First\n2:05 Second\n");

  const srt = exportBookmarksAs("My Video", "dQw4w9WgXcQ", sample, "srt");
  assert.ok(srt.content.includes("00:00:15,000 --> 00:00:25,000\nFirst"));

  const csv = exportBookmarksAs("My Video", "dQw4w9WgXcQ", sample, "csv");
  assert.match(csv.content, /^video_id,video_title,timestamp_sec,clock,tag,note,url/);
  assert.ok(csv.content.includes("dQw4w9WgXcQ,My Video,15,0:15,quote,First"));
});

test("parseTimestampBookmarkLines parses plain timestamps, Markdown links, and seconds", () => {
  const parsed = parseTimestampBookmarkLines(
    [
      "0:00 Intro",
      "- [1:30](https://youtu.be/dQw4w9WgXcQ?t=90) Key quote",
      "215s Outro",
      "99:00 Out of bounds",
    ].join("\n"),
    300,
  );
  assert.deepEqual(parsed, [
    { timestampSec: 0, note: "Intro" },
    { timestampSec: 90, note: "Key quote" },
    { timestampSec: 215, note: "Outro" },
  ]);
});

test("bookmarksToClipRanges turns consecutive bookmarks into bounded clip segments", () => {
  const ranges = bookmarksToClipRanges(
    [
      { id: "1", videoId: "dQw4w9WgXcQ", videoTitle: "V", timestampSec: 30, note: "Part A", createdAt: 1 },
      { id: "2", videoId: "dQw4w9WgXcQ", videoTitle: "V", timestampSec: 80, note: "Part B", createdAt: 2 },
    ],
    100,
  );
  assert.deepEqual(ranges, [
    { start: 30, end: 80, label: "Part A" },
    { start: 80, end: 100, label: "Part B" },
  ]);
});

test("bookmark subtitles use the transcript encoder and keep cue payloads intact", () => {
  const items = [
    { id: "1", videoId: "v", videoTitle: "V", timestampSec: 1, note: "A & B < C --> D\r\n\r\nend", createdAt: 1 },
    { id: "2", videoId: "v", videoTitle: "V", timestampSec: 4, note: "<b>literal</b>", createdAt: 2 },
  ];
  const vtt = exportBookmarksAs("V", "v", items, "vtt");
  assert.equal(vtt.mime, "text/vtt;charset=utf-8");
  assert.match(vtt.content, /A &amp; B &lt; C → D end/);
  assert.deepEqual(parseWebVttIntoCues(vtt.content).map(({ start, end, text }) => [start, end, text]), [
    [1, 4, "A & B < C → D end"], [4, 9, "<b>literal</b>"],
  ]);
  const srt = exportBookmarksAs("V", "v", items, "srt");
  assert.match(srt.content, /A & B < C → D end/);
  assert.equal(srt.content.split("-->").length - 1, 2);
});
