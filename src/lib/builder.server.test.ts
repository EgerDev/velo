import assert from "node:assert/strict";
import { test } from "node:test";
import { builderAttemptPlan } from "./builder.server.ts";

test("builder tries innertube only for muxed 18 and 22", () => {
  assert.deepEqual(builderAttemptPlan(18), ["innertube", "ytdlp"]);
  assert.deepEqual(builderAttemptPlan(22), ["innertube", "ytdlp"]);
  assert.deepEqual(builderAttemptPlan(137), ["ytdlp"]);
  assert.deepEqual(builderAttemptPlan(96), ["ytdlp"]);
});

test("clip downloads skip innertube because it cannot cut a time range", () => {
  assert.deepEqual(builderAttemptPlan(18, { start: 15, end: 75 }), ["ytdlp"]);
  assert.deepEqual(builderAttemptPlan(22, { start: 15, end: 75 }), ["ytdlp"]);
});


test("archival postprocessing skips innertube because only yt-dlp can transform the file", () => {
  assert.deepEqual(
    builderAttemptPlan(18, undefined, {
      embedMetadata: true,
      embedChapters: false,
      embedThumbnail: false,
      embedSubtitles: false,
      subtitleLang: null,
      subtitleAuto: false,
      removeSponsorblock: false,
      splitChapters: false,
    }),
    ["ytdlp"],
  );
  assert.deepEqual(
    builderAttemptPlan(22, undefined, {
      embedMetadata: false,
      embedChapters: false,
      embedThumbnail: false,
      embedSubtitles: false,
      subtitleLang: null,
      subtitleAuto: false,
      removeSponsorblock: false,
      splitChapters: true,
    }),
    ["ytdlp"],
  );
});


test("an exact audio track skips innertube because it cannot select tracks", () => {
  assert.deepEqual(builderAttemptPlan(22, undefined, undefined, { language: "fr", ids: { 140: "140-12" } }), ["ytdlp"]);
  assert.deepEqual(builderAttemptPlan(18, undefined, undefined, { language: null, ids: { 140: "140-3" } }), ["ytdlp"]);
});
