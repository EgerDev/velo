import assert from "node:assert/strict";
import { test } from "node:test";
import {
  autoSliceClips,
  buildClipBatchYtdlpCommand,
  buildFfmpegRecipe,
  chapterSpanRange,
  chaptersToQueuedClips,
  clampClipRange,
  computeCleanIntervals,
  duplicateQueuedClip,
  exportClipBatchScript,
  moveQueuedClip,
  nudgeClipEdge,
  parseClipCutListJson,
  quickClipPreset,
} from "./clip-studio.ts";

test("clampClipRange and nudgeClipEdge keep start < end inside duration", () => {
  assert.deepEqual(clampClipRange(-5, 999, 120), { start: 0, end: 120 });
  assert.deepEqual(clampClipRange(119, 119, 120), { start: 119, end: 120 });
  assert.deepEqual(nudgeClipEdge({ start: 10, end: 30 }, "start", 5, 120), { start: 15, end: 30 });
  assert.deepEqual(nudgeClipEdge({ start: 10, end: 30 }, "end", -5, 120), { start: 10, end: 25 });
});

test("quickClipPreset computes first, middle, last 60s, and full ranges", () => {
  assert.deepEqual(quickClipPreset("first60", 300), { start: 0, end: 60 });
  assert.deepEqual(quickClipPreset("middle60", 300), { start: 120, end: 180 });
  assert.deepEqual(quickClipPreset("last60", 300), { start: 240, end: 300 });
  assert.deepEqual(quickClipPreset("full", 300), { start: 0, end: 300 });
});

test("chapterSpanRange merges multiple consecutive chapters", () => {
  const chapters = [
    { index: 0, start: 0, end: 40, startFormatted: "0:00", title: "Intro" },
    { index: 1, start: 40, end: 120, startFormatted: "0:40", title: "Main" },
    { index: 2, start: 120, end: 200, startFormatted: "2:00", title: "Outro" },
  ];
  assert.deepEqual(chapterSpanRange(chapters, 0, 1, 200), { start: 0, end: 120 });
  assert.deepEqual(chapterSpanRange(chapters, 2, 1, 200), { start: 40, end: 200 });
});

test("computeCleanIntervals merges overlapping SponsorBlock segments and returns clean ranges", () => {
  const res = computeCleanIntervals(
    200,
    [
      { uuid: "1", category: "sponsor", start: 20, end: 50, label: "Sponsor" },
      { uuid: "2", category: "selfpromo", start: 45, end: 70, label: "Self-promo" },
      { uuid: "3", category: "outro", start: 180, end: 200, label: "Outro" },
    ],
    new Set(["sponsor", "selfpromo"]),
  );
  assert.equal(res.matchedSegments, 2);
  assert.equal(res.removedSeconds, 50);
  assert.equal(res.removedPercent, 25);
  assert.deepEqual(res.keepRanges, [
    { start: 0, end: 20 },
    { start: 70, end: 200 },
  ]);
});

test("buildClipBatchYtdlpCommand emits multiple --download-sections flags", () => {
  const cmd = buildClipBatchYtdlpCommand("https://www.youtube.com/watch?v=dQw4w9WgXcQ", [
    { start: 10, end: 30 },
    { start: 90, end: 120 },
  ]);
  assert.ok(cmd.includes('--download-sections "*0:10-0:30"'));
  assert.ok(cmd.includes('--download-sections "*1:30-2:00"'));
});

test("buildFfmpegRecipe returns valid commands for every recipe kind", () => {
  const gif = buildFfmpegRecipe("gif-preview", { inputFile: "demo.mp4", start: 10, end: 40 });
  assert.ok(gif.command.includes("palettegen"));
  assert.ok(gif.command.includes("-t 15"));

  const vertical = buildFfmpegRecipe("vertical-short", { inputFile: "demo.mp4", start: 5, end: 25 });
  assert.ok(vertical.command.includes("1080:1920"));

  const social = buildFfmpegRecipe("social-mp4", {
    inputFile: "demo.mp4",
    start: 0,
    end: 30,
    aspect: "1:1",
    burnSubtitles: true,
    subtitleFile: "en.srt",
  });
  assert.ok(social.command.includes("scale=1080:1080"));
  assert.ok(social.command.includes("subtitles='en.srt'"));

  const webp = buildFfmpegRecipe("webp-animated", { inputFile: "demo.mp4", start: 0, end: 10, gifFps: 15, gifWidth: 480 });
  assert.ok(webp.command.includes("libwebp"));
  assert.ok(webp.command.includes("fps=15,scale=480"));

  const boom = buildFfmpegRecipe("boomerang", { inputFile: "demo.mp4", start: 0, end: 6 });
  assert.ok(boom.command.includes("reverse"));
});

test("chaptersToQueuedClips, autoSliceClips, and exportClipBatchScript produce valid outputs", () => {
  const chapters = [
    { index: 0, start: 0, end: 40, startFormatted: "0:00", title: "Intro" },
    { index: 1, start: 40, end: 120, startFormatted: "0:40", title: "Demo" },
  ];
  const fromCh = chaptersToQueuedClips(chapters, 120);
  assert.equal(fromCh.length, 2);
  assert.equal(fromCh[1].label, "02 Demo");

  const slices = autoSliceClips(0, 125, 60);
  assert.equal(slices.length, 3);
  assert.equal(slices[2].end, 125);

  const sh = exportClipBatchScript("https://youtu.be/dQw4w9WgXcQ", fromCh, "bash");
  assert.ok(sh.content.startsWith("#!/usr/bin/env bash"));
  assert.ok(sh.content.includes("01_Intro.%(ext)s"));

  const ps1 = exportClipBatchScript("https://youtu.be/dQw4w9WgXcQ", fromCh, "powershell");
  assert.ok(ps1.content.includes("ErrorActionPreference"));

  const json = JSON.parse(exportClipBatchScript("https://youtu.be/dQw4w9WgXcQ", fromCh, "json").content);
  assert.equal(json.totalClips, 2);
  assert.equal(json.totalDurationSec, 120);

  const reimported = parseClipCutListJson(JSON.stringify(json), 120);
  assert.equal(reimported.length, 2);
  assert.equal(reimported[0].label, "01 Intro");

  const swapped = moveQueuedClip(reimported, 0, 1);
  assert.equal(swapped[0].label, "02 Demo");

  const duped = duplicateQueuedClip(swapped, swapped[0].id);
  assert.equal(duped.length, 3);
  assert.ok(duped[1].label.includes("(copy)"));
});

test("buildFfmpegRecipe supports crop anchors, hardware encoders, CRF/FPS, audio polish, and NLE proxies", () => {
  const hw = buildFfmpegRecipe("social-mp4", {
    inputFile: "in.mp4",
    start: 10,
    end: 40,
    aspect: "9:16",
    cropAnchor: "left",
    hwEncoder: "videotoolbox",
    crf: 18,
    fpsCap: 30,
    burnTimecode: true,
    audioFadeSec: 1,
    loudnorm: true,
  });
  assert.ok(hw.command.includes("h264_videotoolbox"));
  assert.ok(hw.command.includes("crop=ih*9/16:ih:0:(ih-oh)/2"));
  assert.ok(hw.command.includes("fps=30"));
  assert.ok(hw.command.includes("drawtext="));
  assert.ok(hw.command.includes("afade=t=in:st=0:d=1"));
  assert.ok(hw.command.includes("loudnorm=I=-14"));

  const prores = buildFfmpegRecipe("prores-422", { inputFile: "in.mp4", start: 0, end: 20 });
  assert.ok(prores.command.includes("prores_ks -profile:v 2"));

  const dnx = buildFfmpegRecipe("dnxhr-sq", { inputFile: "in.mp4", start: 0, end: 20 });
  assert.ok(dnx.command.includes("dnxhr_sq"));

  const mkv = buildFfmpegRecipe("lossless-mkv", { inputFile: "in.mp4", start: 0, end: 20 });
  assert.ok(mkv.command.includes(".mkv"));
});
