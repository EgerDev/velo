import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createBulkItems, DEFAULT_BULK_OPTIONS } from "./bulk-download.ts";
import { processBulkItem } from "./bulk-process.ts";
import { buildQueueDryRunPreview } from "./bulk-tools.ts";
import { startBulkQueue } from "./bulk-queue-run.ts";
import { recordDownloadArchiveEntry } from "./download-archive.ts";
import { setMediaCacheOwner } from "./media-cache-owner.ts";

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

test("the queue runner skips archived duplicates before claiming downloads", async () => {
  const owner = "u:archive-runner-test";
  const videoId = "arch0000002";
  setMediaCacheOwner(owner);
  try {
    await recordDownloadArchiveEntry(owner, {
      videoId,
      presetId: "1080p",
      title: "Done",
      filename: "done.mp4",
      downloadedAt: 1,
    });
    const item = createBulkItems([videoId], "1080p")[0];
    item.status = "ready";
    const itemsRef = { current: [item] };
    const mutate = (fn: (prev: typeof itemsRef.current) => typeof itemsRef.current) => {
      itemsRef.current = fn(itemsRef.current);
    };
    let processed = 0;
    await startBulkQueue({
      isProcessing: false,
      setIsProcessing: () => undefined,
      setIsPaused: () => undefined,
      isProcessingRef: { current: false },
      isPausedRef: { current: false },
      abortControllerRef: { current: null },
      runRef: { current: 0 },
      itemsRef,
      queueOptions: { ...DEFAULT_BULK_OPTIONS, maxConcurrency: 1, staggerDelayMs: 0 },
      mutate,
      processItem: async (processedItem) => {
        processed += 1;
        mutate((prev) => prev.map((entry) => entry.id === processedItem.id ? { ...entry, status: "completed", progress: 100 } : entry));
      },
      processTranscriptItems: async () => undefined,
    });
    assert.equal(processed, 0);
    assert.equal(itemsRef.current[0]?.status, "skipped");
    assert.equal(itemsRef.current[0]?.skipReason, "archive");
  } finally {
    setMediaCacheOwner("guest");
  }
});

test("bulk components restore and persist queue snapshots per owner", () => {
  const component = source("../components/bulk-downloader.tsx");
  assert.match(component, /readPersistedBulkQueue/);
  assert.match(component, /writePersistedBulkQueue/);
  assert.match(component, /useHistoryStore/);
});

test("bulk preflight matches the filename passed for a resolved media stream", async () => {
  const [item] = createBulkItems(["media000001"], "audio");
  item.title = "Café Expo";
  item.channelId = "UC" + "a".repeat(22);
  item.collectionIndex = 7;
  item.resolvedPreset = {
    id: "audio", itag: 251, title: "Opus", kind: "audio", hint: "", ext: "webm",
    codec: "Opus", hasAudio: true, height: null, size: null,
  };
  const outputTemplate = "{index} {channel_id} {title}.{ext}";
  const [preview] = buildQueueDryRunPreview([item], outputTemplate, "ascii-slug");
  assert.equal(preview.estimatedName, false);
  assert.equal(preview.resolvedFilename, `07-${item.channelId}-Cafe-Expo.webm`);
  let requested = "";
  await processBulkItem({
    item,
    outputTemplate,
    sanitizationMode: "ascii-slug",
    mutate: () => {},
    downloadDeps: {
      downloadViaBuilder: async ({ filename }) => {
        requested = filename;
        throw new DOMException("Do not save", "AbortError");
      },
    },
  });
  assert.equal(requested, preview.resolvedFilename);
});

test("bulk preflight and the save picker agree on the merged container", async () => {
  const cases = [
    { itag: 299, codec: "H.264", ext: "mp4", audioItag: 139, expected: "mp4" },
    { itag: 299, codec: "H.264", ext: "mp4", audioItag: 251, expected: "mkv" },
    { itag: 248, codec: "VP9", ext: "webm", audioItag: 251, expected: "mkv" },
  ];
  for (const { expected, audioItag, ...stream } of cases) {
    const [item] = createBulkItems(["media000002"], "1080p");
    item.title = "Expo";
    item.resolvedPreset = {
      ...stream, audioItag, id: "fullhd", title: "Full HD", kind: "av", hint: "", hasAudio: true,
      height: 1080, size: null, streamType: "dash-mux",
      formatTrack: { language: "en", ids: { [audioItag]: `${audioItag}-0` } },
    };
    let requested = "";
    await processBulkItem({
      item, outputTemplate: "{title}.{ext}", mutate: () => {},
      downloadDeps: {
        downloadViaBuilder: async ({ filename }) => {
          requested = filename;
          throw new DOMException("Do not save", "AbortError");
        },
      },
    });
    assert.equal(requested, `Expo.${expected}`);
    assert.equal(buildQueueDryRunPreview([item], "{title}.{ext}")[0].resolvedFilename, requested);
  }
});

test("successful bulk media and transcript saves record the download archive", () => {
  const process = source("./bulk-process.ts");
  const transcripts = source("./transcript-batch.ts");
  assert.match(process, /recordDownloadArchiveEntry/);
  assert.match(transcripts, /recordDownloadArchiveEntry/);
});

test("collection expansion retains playlist position metadata for filename numbering", () => {
  const load = source("./bulk-load.ts");
  assert.match(load, /collectionIndex/);
  assert.match(load, /collectionTitle/);
});

test("archived skipped rows expose an explicit redownload action", () => {
  const row = source("../components/bulk-queue-item.tsx");
  const component = source("../components/bulk-downloader.tsx");
  assert.match(row, /Redownload/);
  assert.match(component, /forceRedownload/);
});

test("bulk settings expose and validate the output filename template", () => {
  const settings = source("../components/bulk-settings.tsx");
  const view = source("../components/bulk-view.tsx");
  assert.match(settings, /outputTemplate/);
  assert.match(settings, /Filename template/);
  assert.match(settings, /validateOutputTemplate/);
  assert.match(settings, /\{index\}/);
  assert.match(view, /setOutputTemplate/);
});

test("bulk rows allow per-item preset overrides", () => {
  const row = source("../components/bulk-queue-item.tsx");
  const view = source("../components/bulk-view.tsx");
  assert.match(row, /onPresetChange/);
  assert.match(row, /BulkQualityPreset/);
  assert.match(view, /changeItemPreset/);
});

test("manifest imports pass through the same archive duplicate skip as pasted links", () => {
  const load = source("./bulk-load.ts");
  const importStart = load.indexOf("if (/^\\s*[[{]");
  const importBranch = load.slice(importStart, load.indexOf("if (!opts.extracted", importStart));
  assert.match(importBranch, /applyDownloadArchiveSkips/);
  assert.match(importBranch, /readDownloadArchive/);
});

test("filename rendering uses resolved metadata when queue rows were not pre-resolved", () => {
  const process = source("./bulk-process.ts");
  const renderStart = process.indexOf("const filename = bulkOutputName");
  const renderCall = process.slice(renderStart, process.indexOf("pendingSave = opts.pending", renderStart));
  assert.match(renderCall, /author,/);
  assert.doesNotMatch(renderCall, /author: item\.author/);
});

test("the rendered filename reaches every media save fallback, not only the file picker", () => {
  const process = source("./bulk-process.ts");
  const client = source("./download-client.ts");
  const callStart = process.indexOf("downloadPresetFile({");
  const call = process.slice(callStart, process.indexOf("onProgress:", callStart));
  assert.match(call, /filename/);
  assert.match(client, /opts\.filename/);
  assert.match(client, /filename: name/);
});

test("deep-link seeded queue items pass through archive duplicate skipping", () => {
  const component = source("../components/bulk-downloader.tsx");
  const seedStart = component.indexOf("const ownerReady = accountScopeReady");
  const seedBlock = component.slice(seedStart, component.indexOf("void resolveMetadataRef", seedStart));
  assert.match(seedBlock, /applyDownloadArchiveSkips/);
  assert.match(seedBlock, /readDownloadArchive/);
});

test("deep-link seeding waits for the resolved account owner so signed-in users do not lose batch links", () => {
  const component = source("../components/bulk-downloader.tsx");
  const modes = source("../components/home-modes.tsx");
  const route = source("../routes/index.tsx");
  assert.match(component, /accountScopeReady/);
  assert.match(component, /expectedOwnerId/);
  assert.match(modes, /accountScopeReady/);
  assert.match(modes, /expectedOwnerId/);
  assert.match(route, /accountOwnerId/);
});
