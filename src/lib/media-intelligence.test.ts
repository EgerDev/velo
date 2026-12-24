import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analyzeEngagement,
  analyzeStreamDiagnostics,
  buildMediaInfoReport,
  buildPresetStorageMatrix,
  classifyAspectRatio,
  estimateDownloadEta,
  estimateFormatBytes,
  extractDescriptionLinks,
  extractHashtags,
  tokenizeDescriptionLine,
} from "./media-intelligence.ts";
import type { VideoFormat } from "./youtube-types.ts";

test("extractDescriptionLinks deduplicates and strips trailing punctuation", () => {
  const desc = "Check https://example.com/guide, and https://example.com/guide. Also https://github.com/velo/app)";
  const links = extractDescriptionLinks(desc);
  assert.equal(links.length, 2);
  assert.equal(links[0].url, "https://example.com/guide");
  assert.equal(links[1].host, "github.com");
});

test("extractHashtags deduplicates case-insensitively", () => {
  assert.deepEqual(extractHashtags("Learn #TypeScript and #typescript plus #YouTube_Dev!"), ["#TypeScript", "#YouTube_Dev"]);
});

test("tokenizeDescriptionLine parses timestamps, urls, and hashtags while filtering out-of-range times", () => {
  const tokens = tokenizeDescriptionLine("01:30 Demo at https://velo.app #demo 99:00", 300);
  assert.deepEqual(
    tokens.map((t) => t.kind),
    ["timestamp", "text", "url", "text", "hashtag", "text"],
  );
  assert.equal(tokens[0].kind === "timestamp" ? tokens[0].seconds : null, 90);
});

test("classifyAspectRatio identifies 16:9, 9:16 vertical, 21:9 ultrawide, and 1:1", () => {
  assert.deepEqual(classifyAspectRatio(1920, 1080), { label: "16:9", isVertical: false, isUltrawide: false });
  assert.deepEqual(classifyAspectRatio(1080, 1920), { label: "9:16", isVertical: true, isUltrawide: false });
  assert.deepEqual(classifyAspectRatio(2560, 1080), { label: "21:9", isVertical: false, isUltrawide: true });
  assert.deepEqual(classifyAspectRatio(1080, 1080), { label: "1:1", isVertical: false, isUltrawide: false });
});

test("analyzeStreamDiagnostics detects HDR, 60fps, codecs, and MB/min", () => {
  const formats: VideoFormat[] = [
    {
      itag: 337,
      qualityLabel: "2160p60 HDR",
      mime: 'video/webm; codecs="vp9.2"',
      ext: "webm",
      codec: "VP9",
      width: 3840,
      height: 2160,
      fps: 60,
      bitrate: 16_000_000,
      size: 120 * 1024 * 1024,
      hasVideo: true,
      hasAudio: false,
      language: null,
      isOriginal: false,
      isDubbed: false,
      isAutoDubbed: false,
      isDescriptive: false,
      isSecondary: false,
      kind: "video",
    },
  ];
  const diag = analyzeStreamDiagnostics(
    formats,
    {
      id: "uhd",
      kind: "av",
      title: "4K",
      hint: "",
      ext: "webm",
      codec: "VP9",
      size: 120 * 1024 * 1024,
      height: 2160,
      itag: 337,
      hasAudio: true,
    },
    120,
  );
  assert.equal(diag.isHdr, true);
  assert.equal(diag.isHighFps, true);
  assert.equal(diag.maxFps, 60);
  assert.equal(diag.aspectRatio, "16:9");
  assert.equal(diag.estimatedMbPerMin, 60);
});

test("analyzeEngagement computes like ratio, published date, and relative age", () => {
  const summary = analyzeEngagement(
    {
      title: "Demo #velo",
      description: "Read https://velo.app #video",
      viewCount: 10000,
      likeCount: 450,
      publishedAt: "2026-01-01T00:00:00.000Z",
    },
    Date.parse("2026-01-11T00:00:00.000Z"),
  );
  assert.equal(summary.likeRatioPercent, 4.5);
  assert.equal(summary.publishedLabel, "2026-01-01");
  assert.equal(summary.ageLabel, "10d ago");
  assert.deepEqual(summary.hashtags, ["#velo", "#video"]);
});

test("estimateDownloadEta and estimateFormatBytes give realistic values", () => {
  assert.equal(estimateDownloadEta(50_000_000, 100), "~5s");
  assert.equal(estimateDownloadEta(0, 100), null);
  assert.equal(estimateFormatBytes({ size: null, bitrate: 8_000_000 }, 10), 10_000_000);
});

test("buildPresetStorageMatrix and buildMediaInfoReport compute storage budgets and stream dossiers", () => {
  const presets = [
    {
      id: "fullhd",
      itag: 137,
      kind: "av" as const,
      title: "1080p",
      hint: "",
      ext: "mp4",
      codec: "H.264",
      size: 60 * 1024 * 1024,
      height: 1080,
      hasAudio: true,
    },
    {
      id: "audio",
      itag: 140,
      kind: "audio" as const,
      title: "Audio",
      hint: "",
      ext: "m4a",
      codec: "AAC",
      size: 6 * 1024 * 1024,
      height: null,
      hasAudio: true,
    },
  ];
  const matrix = buildPresetStorageMatrix(presets, 120);
  assert.equal(matrix[0].mbPerMin, 30);
  assert.equal(matrix[0].savingsPercentVsLargest, 0);
  assert.equal(matrix[1].savingsPercentVsLargest, 90);

  const report = buildMediaInfoReport(
    {
      id: "dQw4w9WgXcQ",
      title: "Demo Video",
      author: "Creator",
      authorUrl: null,
      duration: 120,
      viewCount: 100,
      likeCount: 10,
      publishedAt: "2026-01-01T00:00:00Z",
      thumbnail: "",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      isLive: false,
      isUpcoming: false,
      description: null,
      formats: [],
      presets,
      captions: [],
    },
    "text",
  );
  assert.ok(report.includes("Complete name"));
  assert.ok(report.includes("dQw4w9WgXcQ"));
});
