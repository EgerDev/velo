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
