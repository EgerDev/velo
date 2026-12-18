import assert from "node:assert/strict";
import test from "node:test";
import { archiveOptionAvailability } from "./archive-postprocess.ts";

test("archival option availability enables subtitle and chapter switches only when the source can satisfy them", () => {
  assert.deepEqual(archiveOptionAvailability({ captionCount: 1, hasChapters: true, isAudio: false }), {
    embedSubtitles: true,
    embedChapters: true,
    splitChapters: true,
    message: null,
  });
});

test("archival option availability disables impossible subtitle and chapter choices honestly", () => {
  assert.deepEqual(archiveOptionAvailability({ captionCount: 0, hasChapters: false, isAudio: true }), {
    embedSubtitles: false,
    embedChapters: false,
    splitChapters: false,
    message: "No captions or chapters are available for this video.",
  });
  assert.equal(archiveOptionAvailability({ captionCount: 1, hasChapters: true, isAudio: true }).embedSubtitles, false);
  assert.equal(archiveOptionAvailability({ captionCount: 1, hasChapters: true, isAudio: true }).embedChapters, true);
});
