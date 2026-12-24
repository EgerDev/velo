import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analyzeResultList,
  exportResultsAs,
  extractResultChannels,
  filterAndSortResults,
  isLikelyShortHit,
  matchesDurationBucket,
  summarizeResults,
} from "./result-filter.ts";
import type { SearchHit } from "./youtube-types.ts";

const SAMPLE: SearchHit[] = [
  { id: "aaaaaaaaaaa", title: "Zebra Short #shorts", author: "Alpha", thumbnail: "", duration: 45, views: "1.2K", published: "2 days ago" },
  { id: "bbbbbbbbbbb", title: "Middle Guide", author: "Beta", thumbnail: "", duration: 600, views: "10K", published: "1 week ago" },
  { id: "ccccccccccc", title: "Alpha Lecture", author: "Alpha", thumbnail: "", duration: 3600, views: "50K", published: "1 month ago" },
];

test("matchesDurationBucket segments short (<3m), medium (3-20m), and long (>20m)", () => {
  assert.equal(matchesDurationBucket(45, "short"), true);
  assert.equal(matchesDurationBucket(180, "short"), false);
  assert.equal(matchesDurationBucket(180, "medium"), true);
  assert.equal(matchesDurationBucket(1200, "medium"), true);
  assert.equal(matchesDurationBucket(1201, "long"), true);
  assert.equal(matchesDurationBucket(null, "short"), false);
  assert.equal(matchesDurationBucket(null, "all"), true);
});

test("filterAndSortResults filters by query/duration/channel/hideShorts and sorts without mutating input", () => {
  const byTitle = filterAndSortResults(SAMPLE, { query: "", duration: "all", sort: "title" });
  assert.deepEqual(byTitle.map((i) => i.id), ["ccccccccccc", "bbbbbbbbbbb", "aaaaaaaaaaa"]);

  const longest = filterAndSortResults(SAMPLE, { query: "", duration: "all", sort: "longest" });
  assert.deepEqual(longest.map((i) => i.id), ["ccccccccccc", "bbbbbbbbbbb", "aaaaaaaaaaa"]);

  const filtered = filterAndSortResults(SAMPLE, { query: "beta", duration: "medium", sort: "default" });
  assert.deepEqual(filtered.map((i) => i.id), ["bbbbbbbbbbb"]);

  const noShorts = filterAndSortResults(SAMPLE, { query: "", duration: "all", sort: "default", hideShorts: true });
  assert.deepEqual(noShorts.map((i) => i.id), ["bbbbbbbbbbb", "ccccccccccc"]);

  const alphaOnly = filterAndSortResults(SAMPLE, { query: "", duration: "all", sort: "default", channel: "Alpha" });
  assert.deepEqual(alphaOnly.map((i) => i.id), ["aaaaaaaaaaa", "ccccccccccc"]);
});

test("summarizeResults sums known durations accurately", () => {
  assert.deepEqual(summarizeResults(SAMPLE), { count: 3, totalDurationSec: 4245, knownDurations: 3 });
});

test("analyzeResultList computes shorts, average, shortest/longest, and top channels", () => {
  assert.equal(isLikelyShortHit(SAMPLE[0]), true);
  assert.equal(isLikelyShortHit(SAMPLE[1]), false);
  const stats = analyzeResultList(SAMPLE);
  assert.equal(stats.shortsCount, 1);
  assert.equal(stats.avgDurationSec, 1415);
  assert.equal(stats.shortest?.id, "aaaaaaaaaaa");
  assert.equal(stats.longest?.id, "ccccccccccc");
  assert.deepEqual(extractResultChannels(SAMPLE), [
    { author: "Alpha", count: 2 },
    { author: "Beta", count: 1 },
  ]);
});

test("exportResultsAs renders m3u8, csv, markdown, and urls cleanly", () => {
  const m3u = exportResultsAs(SAMPLE, "m3u8", "My List");
  assert.match(m3u.content, /^#EXTM3U/);
  assert.match(m3u.content, /#PLAYLIST:My List/);
  assert.match(m3u.content, /#EXTINF:600,Beta - Middle Guide/);

  const csv = exportResultsAs(SAMPLE, "csv");
  assert.match(csv.content, /^id,title,channel,duration_sec/);
  assert.match(csv.content, /bbbbbbbbbbb,Middle Guide,Beta,600/);

  const md = exportResultsAs(SAMPLE, "markdown", "Study");
  assert.match(md.content, /^# Study/);
  assert.match(md.content, /\[Middle Guide\]\(https:\/\/www\.youtube\.com\/watch\?v=bbbbbbbbbbb\)/);

  const urls = exportResultsAs(SAMPLE, "urls");
  assert.equal(urls.content.trim().split("\n").length, 3);
});
