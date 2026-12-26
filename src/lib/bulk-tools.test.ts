import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveEntryForBulkItem } from "./bulk-archive.ts";
import { addDownloadArchiveEntry, createEmptyDownloadArchive } from "./download-archive.ts";
import { createBulkItems, exportBatchJson } from "./bulk-download.ts";
import {
  analyzeQueueBreakdown,
  applySmartQueueRule,
  buildQueueDryRunPreview,
  buildShareableBatchLink,
  BUILTIN_SMART_QUEUE_RULES,
  dedupeBulkItems,
  estimateQueueBacklog,
  exportM3u8Playlist,
  exportPowerShellBatchScript,
  exportQueueCsv,
  extractYoutubeLinksFromProse,
  fallbackBulkPreset,
  filterBulkItems,
  moveBulkItem,
  parseRangeExpression,
  reverseBulkItems,
  sortBulkItems,
} from "./bulk-tools.ts";

function sampleItems() {
  const items = createBulkItems(["jNQXAC9IVRw", "aqz-KE-bpKQ", "5Eqb_-j3FDA"], "1080p");
  items[0].title = "Zoo Visit";
  items[0].author = "Jawed";
  items[0].duration = 120;
  items[0].status = "completed";
  items[1].title = "Big Buck Bunny";
  items[1].author = "Blender";
  items[1].duration = 600;
  items[1].sizeFormatted = "150.0 MB";
  items[1].status = "ready";
  items[2].title = "Alpha Short";
  items[2].author = "Creator";
  items[2].duration = 45;
  items[2].status = "failed";
  return items;
}

test("filterBulkItems filters by status tab and search query", () => {
  const items = sampleItems();
  assert.equal(filterBulkItems(items, { status: "completed" }).length, 1);
  assert.equal(filterBulkItems(items, { status: "failed" }).length, 1);
  assert.equal(filterBulkItems(items, { query: "blender" }).length, 1);
});

test("sortBulkItems and moveBulkItem reorder non-destructively", () => {
  const items = sampleItems();
  const byTitle = sortBulkItems(items, "title");
  assert.equal(byTitle[0].title, "Alpha Short");

  const byDur = sortBulkItems(items, "duration-desc");
  assert.equal(byDur[0].id, "aqz-KE-bpKQ");

  const moved = moveBulkItem(items, "5Eqb_-j3FDA", "up");
  assert.equal(moved[1].id, "5Eqb_-j3FDA");
});

test("parseRangeExpression parses ranges, singles, odd, even, and clamps", () => {
  assert.deepEqual(parseRangeExpression("1-3, 5", 6), [0, 1, 2, 4]);
  assert.deepEqual(parseRangeExpression("odd", 5), [0, 2, 4]);
  assert.deepEqual(parseRangeExpression("even", 5), [1, 3]);
  assert.deepEqual(parseRangeExpression("99-120", 3), []);
});

test("estimateQueueBacklog sums remaining selected runtime and MB", () => {
  const items = sampleItems();
  const est = estimateQueueBacklog(items);
  assert.equal(est.selectedCount, 3);
  assert.equal(est.remainingCount, 2); // excludes completed item 0
  assert.equal(est.totalDurationSec, 645);
  assert.ok(est.estimatedMb > 150);
});

test("exportM3u8Playlist and exportQueueCsv produce valid structured exports", () => {
  const items = sampleItems();
  const m3u = exportM3u8Playlist(items);
  assert.ok(m3u.startsWith("#EXTM3U"));
  assert.ok(m3u.includes("#EXTINF:600,Blender - Big Buck Bunny"));

  const csv = exportQueueCsv(items);
  assert.ok(csv.startsWith("index,id,title,author,duration_sec,preset,status,selected,url\n"));
  assert.ok(csv.includes("Big Buck Bunny"));
});

test("advanced filters, dedupe, fallback preset, dry-run preview, PowerShell & batch link work", () => {
  const items = sampleItems();
  assert.equal(filterBulkItems(items, { hideShorts: true }).length, 2);
  assert.equal(filterBulkItems(items, { minDurationSec: 300 }).length, 1);
  assert.equal(filterBulkItems(items, { titleRegex: "^Big\\s+Buck" }).length, 1);

  const duped = [...items, { ...items[0] }];
  const deduped = dedupeBulkItems(duped);
  assert.equal(deduped.removedCount, 1);
  assert.equal(deduped.items.length, 3);

  assert.equal(fallbackBulkPreset("4k"), "1080p");
  assert.equal(fallbackBulkPreset("1080p"), "720p");
  assert.equal(fallbackBulkPreset("720p"), "360p");

  items[1].customFilename = "My Custom Bunny";
  const preview = buildQueueDryRunPreview(items);
  assert.equal(preview[1].resolvedFilename, "My Custom Bunny.mp4");
  assert.equal(preview[0].willSkip, true);

  const ps1 = exportPowerShellBatchScript(items);
  assert.ok(ps1.includes("$ErrorActionPreference"));
  assert.ok(ps1.includes("yt-dlp"));

  const link = buildShareableBatchLink("https://velo.example", items);
  assert.ok(link.includes("tab=bulk&batch="));
  assert.ok(link.includes("aqz-KE-bpKQ"));
});

test("Smart Queue Auto-Rules, failure breakdown, messy prose link extractor, and reverseBulkItems work", () => {
  const items = sampleItems();
  items[0].status = "pending";
  items[0].duration = 30;
  items[1].status = "pending";
  items[1].duration = 2400;
  items[2].title = "Lofi Mix Official Audio";
  items[2].status = "failed";
  items[2].error = "HTTP 429 too many requests";

  const skipShorts = applySmartQueueRule(items, BUILTIN_SMART_QUEUE_RULES[1]);
  assert.equal(skipShorts.affectedCount, 2);
  assert.equal(skipShorts.items[0].selected, false);
  assert.equal(skipShorts.items[2].selected, false);

  const longAudio = applySmartQueueRule(skipShorts.items, BUILTIN_SMART_QUEUE_RULES[0]);
  assert.equal(longAudio.affectedCount, 1);
  assert.equal(longAudio.items[1].preset, "audio");

  const breakdown = analyzeQueueBreakdown(longAudio.items);
  assert.equal(breakdown.rateLimit, 1);
  assert.equal(breakdown.byPreset.audio, 1);

  const links = extractYoutubeLinksFromProse(
    "Check [clip](https://youtu.be/jNQXAC9IVRw?t=5) and https://www.youtube.com/shorts/5Eqb_-j3FDA!",
  );
  assert.deepEqual(links, [
    "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    "https://www.youtube.com/watch?v=5Eqb_-j3FDA",
  ]);

  const rev = reverseBulkItems(items);
  assert.equal(rev[0].id, items[items.length - 1].id);
});

test("preview follows archive exclusions and force-redownload overrides", () => {
  const items = sampleItems();
  const archive = addDownloadArchiveEntry(createEmptyDownloadArchive(), archiveEntryForBulkItem(items[1], null, null));
  assert.equal(buildQueueDryRunPreview(items, undefined, undefined, archive)[1].reason, "In download archive");
  items[1].forceRedownload = true;
  const row = buildQueueDryRunPreview(items, undefined, undefined, archive)[1];
  assert.equal(row.willSkip, false);
  assert.equal(row.estimatedName, true);
});

test("a long queue has a bounded link and the full manifest includes every row", () => {
  const items = createBulkItems(Array.from({ length: 41 }, (_, i) => String(i).padStart(11, "0")), "1080p");
  const url = new URL(buildShareableBatchLink("https://velo.example", items));
  assert.equal(url.searchParams.get("batch")!.split(",").length, 40);
  assert.equal(JSON.parse(exportBatchJson(items)).length, 41);
});

test("empty filename tokens and leading extension tokens still yield a usable stem and suffix", () => {
  for (const preset of ["1080p", "audio", "transcript"] as const) {
    const [item] = createBulkItems(["video000001"], preset);
    item.title = "Café";
    const ext = preset === "1080p" ? "mp4" : preset === "audio" ? "m4a" : "zip";
    const preview = (template: string) => buildQueueDryRunPreview([item], template)[0].resolvedFilename;
    assert.equal(preview("{channel_id}.{ext}"), `${item.id}.${ext}`);
    assert.equal(preview("{channel_id}"), `${item.id}.${ext}`);
    assert.equal(preview("{ext} - {title}"), `${ext} - Café.${ext}`);
    item.title = "x".repeat(200);
    const clipped = preview("{ext} - {title}");
    assert.ok(clipped.length <= 160 && clipped.endsWith("." + ext));
  }
});
