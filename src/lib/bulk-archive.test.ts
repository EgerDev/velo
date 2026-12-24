import assert from "node:assert/strict";
import { test } from "node:test";
import { createBulkItems } from "./bulk-download.ts";
import {
  archiveEntryForBulkItem,
  applyDownloadArchiveSkips,
} from "./bulk-archive.ts";
import {
  addDownloadArchiveEntry,
  createEmptyDownloadArchive,
} from "./download-archive.ts";

const VIDEO_ID = "arch0000001";

test("bulk archive entries use the logical videoId:presetId key and keep file metadata", () => {
  const item = createBulkItems([VIDEO_ID], "720p")[0];
  const entry = archiveEntryForBulkItem(item, "A title", "01 - A title.mp4", 123);
  assert.equal(entry.videoId, VIDEO_ID);
  assert.equal(entry.presetId, "720p");
  assert.equal(entry.title, "A title");
  assert.equal(entry.filename, "01 - A title.mp4");
  assert.equal(entry.downloadedAt, 123);
});

test("archive application skips duplicate pending work but never overrides explicit redownload or finished state", () => {
  const archive = addDownloadArchiveEntry(createEmptyDownloadArchive(), {
    videoId: VIDEO_ID,
    presetId: "1080p",
    title: "Done",
    filename: "done.mp4",
    downloadedAt: 1,
  });
  const pending = createBulkItems([VIDEO_ID], "1080p")[0];
  const forced = { ...createBulkItems([VIDEO_ID], "1080p")[0], forceRedownload: true };
  const completed = { ...createBulkItems([VIDEO_ID], "1080p")[0], status: "completed" as const };
  const otherPreset = createBulkItems([VIDEO_ID], "audio")[0];
  const result = applyDownloadArchiveSkips([pending, forced, completed, otherPreset], archive);
  assert.equal(result.items[0]?.status, "skipped");
  assert.equal(result.items[0]?.skipReason, "archive");
  assert.equal(result.items[1]?.status, "pending");
  assert.equal(result.items[2]?.status, "completed");
  assert.equal(result.items[3]?.status, "pending");
  assert.equal(result.newlySkipped, 1);
});
