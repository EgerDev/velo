import assert from "node:assert/strict";
import { test } from "node:test";
import { downloadCacheVariant } from "./download-variant.ts";
import { defaultArchivePostprocessOptions } from "./archive-postprocess.ts";

test("track and postprocess variants compose into one cache-safe token", () => {
  const variant = downloadCacheVariant({
    audioTrack: { language: "fr", ids: { 140: "140-12", 251: "251-4" } },
    postprocess: { ...defaultArchivePostprocessOptions(), embedMetadata: true },
  });
  assert.ok(variant.includes("tr:140-12"));
  assert.ok(variant.includes("meta"));
  assert.notEqual(
    downloadCacheVariant({ audioTrack: { language: "de", ids: { 140: "140-5" } } }),
    downloadCacheVariant({ audioTrack: { language: "fr", ids: { 140: "140-12" } } }),
  );
  assert.equal(downloadCacheVariant({}), "");
  assert.equal(downloadCacheVariant({ postprocess: defaultArchivePostprocessOptions() }), "");
});
