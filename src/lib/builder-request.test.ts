import assert from "node:assert/strict";
import { test } from "node:test";
import { builderRequestSchema } from "./builder-request.ts";

test("builder requests accept explicit archival postprocess options", () => {
  const parsed = builderRequestSchema.safeParse({
    id: "jNQXAC9IVRw",
    itag: 137,
    postprocess: {
      embedMetadata: true,
      embedChapters: true,
      embedThumbnail: true,
      embedSubtitles: true,
      subtitleLang: "pt-BR",
      subtitleAuto: false,
      removeSponsorblock: true,
      splitChapters: true,
    },
  });
  assert.equal(parsed.success, true);
  if (parsed.success) assert.equal(parsed.data.postprocess?.subtitleLang, "pt-BR");
});

test("builder requests reject malformed postprocess switches and oversized language input", () => {
  assert.equal(builderRequestSchema.safeParse({
    id: "jNQXAC9IVRw",
    itag: 137,
    postprocess: { embedMetadata: "yes" },
  }).success, false);
  assert.equal(builderRequestSchema.safeParse({
    id: "jNQXAC9IVRw",
    itag: 137,
    postprocess: { embedSubtitles: true, subtitleLang: "x".repeat(41) },
  }).success, false);
});


test("builder requests accept a validated audio track selection", () => {
  const result = builderRequestSchema.safeParse({
    id: "jNQXAC9IVRw",
    itag: 137,
    audioTrack: { language: "fr", ids: { 140: "140-12", 251: "251-4" } },
  });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.audioTrack?.ids[140], "140-12");
    assert.equal(result.data.audioTrack?.language, "fr");
  }
});

test("builder requests reject malformed audio track shapes", () => {
  for (const audioTrack of [
    { language: "fr", ids: { 140: "140-12/137+best" } },
    { language: "fr".repeat(30), ids: { 140: "140-12" } },
    { language: "fr", ids: {} },
    { ids: { 140: "x".repeat(40) } },
    "140-12",
  ]) {
    const result = builderRequestSchema.safeParse({ id: "jNQXAC9IVRw", itag: 137, audioTrack });
    assert.equal(result.success, false, JSON.stringify(audioTrack));
  }
});
