import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bulkMediaChoice,
  calculateQueueStats,
  createBulkItems,
  exportYtdlpBatchScript,
  resolveBulkPreset,
  withBulkPreset,
  type BulkItem,
} from "./bulk-download.ts";
import { archivedHistoryArtifact, downloadCacheVariant } from "./archive-postprocess.ts";
import { resolveBulkMetadata } from "./bulk-load.ts";
import { processBulkItem } from "./bulk-process.ts";
import { mediaCacheScope } from "./media-cache-owner.ts";
import { startBulkQueue } from "./bulk-queue-run.ts";
import {
  applySmartQueueRule,
  BUILTIN_SMART_QUEUE_RULES,
  exportPowerShellBatchScript,
} from "./bulk-tools.ts";
import { buildPresets, type VideoFormat } from "./youtube.ts";
import { setMediaCacheOwner, mediaCacheOwner } from "./media-cache-owner.ts";
import type { resolveBulkVideos } from "./resolve-video.ts";

function format(itag: number, kind: VideoFormat["kind"], height: number | null): VideoFormat {
  return {
    itag,
    height,
    kind,
    hasAudio: kind !== "video",
    hasVideo: kind !== "audio",
    qualityLabel: String(height),
    fps: 30,
    size: itag * 100,
    bitrate: 128,
    ext: kind === "audio" ? "m4a" : "mp4",
    mime: kind === "audio" ? "audio/mp4" : "video/mp4",
    codec: kind === "audio" ? "AAC" : "H.264",
    language: null,
    isOriginal: true,
    isDubbed: false,
    isAutoDubbed: false,
    isDescriptive: false,
    isSecondary: false,
  };
}

const presets = buildPresets([
  format(18, "av", 360),
  format(22, "av", 720),
  format(137, "video", 1080),
  format(140, "audio", null),
]);

test("bulk presets resolve by actual stream height and kind, never upgrading or silently requesting a video for audio", async () => {
  const ids = ["a0000000001", "a0000000002", "a0000000003", "a0000000004"];
  const qualities = ["360p", "720p", "1080p", "audio"] as const;
  let rows = createBulkItems(ids).map((row, i) => withBulkPreset(row, qualities[i]));
  const fake = async () =>
    ids.map((id) => ({
      id,
      ok: true,
      video: { title: "Fixture", presets, duration: 3600 },
    }));
  await resolveBulkMetadata(
    rows,
    (fn) => {
      rows = fn(rows);
    },
    false,
    fake as unknown as typeof resolveBulkVideos,
  );
  assert.deepEqual(
    rows.map((row) => row.selectedItag),
    [18, 22, 137, 140],
  );
  assert.equal(rows[2].selectedAudioItag, 140);
  assert.equal(
    resolveBulkPreset(
      "360p",
      presets.filter((p) => p.itag !== 18),
    ),
    undefined,
  );
  assert.equal(
    resolveBulkPreset(
      "audio",
      presets.filter((p) => p.itag !== 140),
    ),
    undefined,
  );
  assert.equal(resolveBulkPreset("transcript", presets), undefined);

  const changed = applySmartQueueRule(rows, BUILTIN_SMART_QUEUE_RULES[0]).items[2];
  assert.equal(changed.preset, "audio");
  assert.equal(changed.selectedItag, null);
  assert.equal(changed.selectedAudioItag, null);
  assert.equal(changed.resolvedPreset, undefined);
  assert.equal(changed.filename, null);
  assert.equal(changed.sizeFormatted, null);
  assert.equal(withBulkPreset({ ...rows[2], status: "downloading" }, "audio").preset, "1080p");

  for (const script of [exportYtdlpBatchScript, exportPowerShellBatchScript]) {
    const text = script([rows[0]]);
    assert.match(text, /bestvideo\[height<=360\]\+bestaudio\/best\[height<=360\]"/);
  }
});

test("late metadata cannot mutate a replacement row after a clear, owner switch or unmount", async () => {
  const owner = mediaCacheOwner();
  try {
    for (const mode of ["clear", "owner", "unmount"]) {
      const original = createBulkItems(["a0000000001"]);
      let rows = original;
      const controller = new AbortController();
      const fake = async () => [{ id: original[0].id, ok: true, video: { title: "Old", presets } }];
      const request = resolveBulkMetadata(
        original,
        (fn) => {
          rows = fn(rows);
        },
        false,
        fake as unknown as typeof resolveBulkVideos,
        controller.signal,
      );
      assert.equal(rows[0].status, "resolving");
      if (mode === "clear") rows = createBulkItems(["a0000000001"]);
      if (mode === "owner") setMediaCacheOwner("u:another");
      if (mode === "unmount") controller.abort();
      const before = rows;
      await request;
      assert.equal(rows[0].title, null);
      assert.equal(rows[0], before[0]);
    }
  } finally {
    setMediaCacheOwner(owner);
  }
});

function queueOptions(items: BulkItem[]): Parameters<typeof startBulkQueue>[0] {
  const itemsRef: { current: BulkItem[] } = {
    current: items.map((item) => ({ ...item, forceRedownload: true })),
  };
  return {
    isProcessing: false,
    isProcessingRef: { current: false },
    isPausedRef: { current: false },
    runRef: { current: 0 },
    abortControllerRef: { current: null },
    drainControllerRef: { current: null },
    setIsProcessing: () => undefined,
    setIsPaused: () => undefined,
    itemsRef,
    queueOptions: { maxConcurrency: 2, maxRetries: 2, retryBaseDelayMs: 0, staggerDelayMs: 0 },
    mutate: (fn) => {
      itemsRef.current = fn(itemsRef.current);
    },
    processItem: async () => assert.fail("unexpected media claim"),
    processTranscriptItems: async () => assert.fail("unexpected transcript claim"),
  };
}

test(
  "queue waits for selected transcript metadata, excludes unselected rows and has no trailing stagger",
  { timeout: 1500 },
  async () => {
    const items = createBulkItems(["b0000000001", "b0000000002"], "transcript");
    items[0].status = "resolving";
    items[1].selected = false;
    items[1].status = "resolving";
    const opts = queueOptions(items);
    opts.queueOptions.staggerDelayMs = 5000;
    const received: string[] = [];
    opts.processTranscriptItems = async (batch) => {
      received.push(...batch.map((item) => item.id));
      opts.mutate((prev) =>
        prev.map((row) => (row.selected ? { ...row, status: "completed" } : row)),
      );
    };
    const run = startBulkQueue(opts);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(received, []);
    opts.mutate((prev) => prev.map((row) => (row.selected ? { ...row, status: "ready" } : row)));
    const result = await run;
    assert.deepEqual(received, ["b0000000001"]);
    assert.deepEqual(result, { completed: 1, failed: 0, skipped: 0, pending: 0 });
    const stats = calculateQueueStats(opts.itemsRef.current);
    assert.equal(stats.totalProgress, 100);
    assert.equal(stats.isAllDone, true);
    assert.equal(opts.isProcessingRef.current, false);
  },
);

test("two retries permit three attempts on media failures, but no retries after destination errors", async () => {
  for (const stop of [false, true]) {
    const opts = queueOptions(createBulkItems(["b0000000001"]));
    let attempts = 0;
    opts.processItem = async () => {
      attempts++;
      opts.mutate((prev) =>
        prev.map((item) => ({ ...item, status: "failed", retryCount: item.retryCount + 1 })),
      );
      if (stop) return "stop-retry" as const;
    };
    const result = await startBulkQueue(opts);
    assert.equal(attempts, stop ? 1 : 3);
    assert.deepEqual(result, { completed: 0, failed: 1, skipped: 0, pending: 0 });
  }
});

test("a new run is isolated from older callbacks and newly appended jobs", async () => {
  const opts = queueOptions(createBulkItems(["b0000000001"]));
  opts.processItem = async (_item, _scope, context) => {
    opts.runRef.current++;
    opts.abortControllerRef.current?.abort();
    opts.mutate(() => createBulkItems(["b0000000001", "b0000000002"]));
    context.mutate((prev) => prev.map((row) => ({ ...row, title: "Stale" })));
  };
  assert.equal(await startBulkQueue(opts), undefined);
  assert.ok(opts.itemsRef.current.every((row) => row.status === "pending" && row.title === null));
});

test("bulk History replays the same exact stream pair and track and addresses the writer's cache key", () => {
  const selected = resolveBulkPreset("1080p", presets)!;
  const track = { language: "fr", ids: { 140: "140-12" } };
  const { request, history } = bulkMediaChoice({ ...selected, formatTrack: track });
  assert.equal(request.preset.exact, true);
  assert.equal(history.exact, true);
  assert.equal(history.audioItag, 140);
  assert.deepEqual(history.audioTrack, track);
  const variant = downloadCacheVariant({
    exact: request.preset.exact,
    audioItag: request.preset.audioItag,
    audioTrack: request.audioTrack,
    ext: "mkv",
  });
  const artifact = archivedHistoryArtifact({ ...history, title: "Test", lastExt: "mkv" });
  assert.equal(artifact.cacheVariant, variant);
});

test("360p remains available when Quick selects another stream with a known size", () => {
  const formats = [{ ...format(18, "av", 360), size: null }, format(22, "av", 720)];
  const menu = buildPresets(formats);
  assert.ok(!menu.some((entry) => entry.itag === 18));
  assert.equal(resolveBulkPreset("360p", menu, formats)?.itag, 18);
});

test("bulk network failure waits for dismissal or an unwritable picker without a retry", async () => {
  for (const cancelled of [true, false]) {
    const [row] = createBulkItems(["p0000000001"]);
    row.title = "Test";
    row.resolvedPreset = resolveBulkPreset(row.preset, presets);
    const opts = queueOptions([row]);
    let attempts = 0;
    opts.processItem = async (item, scope, context) => {
      let finish!: (value: null) => void;
      const writable = new Promise<null>((resolve) => {
        finish = resolve;
      });
      const pending = {
        scope: mediaCacheScope(),
        writable,
        openFailed: false,
        pickerCancelled: () => cancelled,
      };
      return processBulkItem({
        item,
        scope,
        ...context,
        pending,
        downloadDeps: {
          downloadViaBuilder: async () => {
            attempts++;
            setTimeout(() => {
              pending.openFailed = !cancelled;
              finish(null);
            }, 10);
            throw new Error("offline");
          },
        },
      });
    };
    await startBulkQueue(opts);
    assert.equal(attempts, 1);
    assert.equal(opts.itemsRef.current[0].status, cancelled ? "skipped" : "failed");
    if (!cancelled) assert.match(opts.itemsRef.current[0].error ?? "", /writable destination/);
  }
});

test("bulk mux and audio-only choices pin the offered original audio ID over a prior dubbed track", () => {
  const formats = [
    format(299, "video", 1080),
    {
      ...format(140, "audio", null),
      formatId: "140-12-dashy",
      language: "fr",
      isDubbed: true,
      isOriginal: false,
    },
    { ...format(140, "audio", null), formatId: "140-23", language: "en-US" },
  ];
  const menu = buildPresets(formats);
  for (const quality of ["1080p", "audio"] as const) {
    const target = resolveBulkPreset(quality, menu, formats)!;
    assert.equal(target.itag, quality === "audio" ? 140 : 299);
    assert.deepEqual(target.formatTrack, { language: "en-US", ids: { 140: "140-23" } });
  }
});

test("a second queue start cannot claim work before React publishes the busy state", async () => {
  const opts = queueOptions(createBulkItems(["b0000000001"], "1080p"));
  opts.isProcessingRef.current = true;
  let started = 0;
  opts.setIsProcessing = () => {
    started++;
  };
  await startBulkQueue(opts);
  assert.equal(started, 0);
  assert.equal(opts.runRef.current, 0);
});

test("an alternate audio family cannot displace the original or pin a dub before enrichment", () => {
  const formats = [
    format(299, "video", 1080),
    {
      ...format(140, "audio", null),
      formatId: "140-12",
      language: "fr",
      isDubbed: true,
      isOriginal: false,
    },
    {
      ...format(251, "audio", null),
      formatId: "251-3-dashy",
      ext: "webm",
      codec: "Opus",
      language: "en-US",
    },
  ];
  const initial = formats.map((row) => ({ ...row, formatId: undefined }));
  for (const quality of ["1080p", "audio"] as const) {
    assert.equal(resolveBulkPreset(quality, buildPresets(initial), initial), undefined);
    const target = resolveBulkPreset(quality, buildPresets(formats), formats)!;
    assert.equal(target.itag, quality === "audio" ? 251 : 299);
    if (quality !== "audio") assert.equal(target.audioItag, 251);
    assert.equal(target.ext, quality === "audio" ? "webm" : "mkv");
    assert.deepEqual(target.formatTrack, { language: "en-US", ids: { 251: "251-3" } });
  }
});

test("skipped rows and unselected rows do not reduce progress for selected outputs", () => {
  const items = createBulkItems(["a0000000001", "a0000000002", "a0000000003"]);
  items[0].status = "completed";
  items[1].status = "skipped";
  items[2].selected = false;
  assert.equal(calculateQueueStats(items).selectedOutputs, 1);
  assert.equal(calculateQueueStats(items).totalProgress, 100);
  items[0].status = "skipped";
  assert.equal(calculateQueueStats(items).totalProgress, 0);
});

test("pause during native close retains completed media and transcript ZIPs and prevents duplicate saves", async () => {
  const { writePendingSave } = await import("./builder-save.ts");
  const { useHistoryStore } = await import("./history-store.ts");
  const { browserStorage } = await import("./browser-storage.ts");
  const { downloadArchiveStorageKey, readDownloadArchive } = await import("./download-archive.ts");
  const { processBulkTranscriptItems } = await import("./transcript-batch.ts");
  const storage = browserStorage();
  const key = downloadArchiveStorageKey(mediaCacheOwner());
  const previousArchive = storage.getItem(key);
  const record = useHistoryStore.getState().record;
  let historyRows = 0;
  useHistoryStore.setState({
    record: async () => {
      historyRows++;
      return true;
    },
  });
  try {
    for (const preset of ["1080p", "transcript"] as const) {
      const [row] = createBulkItems(["q0000000001"], preset);
      row.resolvedPreset = resolveBulkPreset(preset, presets);
      row.title = "Test";
      const opts = queueOptions([row]);
      let closes = 0;
      const writable = Promise.resolve({
        write: () => undefined,
        close: async () => {
          closes++;
          opts.isPausedRef.current = true;
          opts.abortControllerRef.current?.abort();
          await Promise.resolve();
          assert.equal(opts.isProcessingRef.current, true);
          assert.equal(opts.itemsRef.current[0].status, "downloading");
        },
      });
      opts.processItem = async (item, scope, context) =>
        processBulkItem({
          item,
          scope,
          ...context,
          pending: { scope, writable, pickerCancelled: () => false },
          downloadDeps: {
            downloadViaBuilder: async ({ pendingSave, signal }) => {
              assert.equal(
                await writePendingSave(pendingSave, new Blob(["media"]), signal),
                "saved",
              );
              return { itag: 137, audioItag: 140, ext: "mp4" };
            },
          },
        });
      opts.processTranscriptItems = async (items, scope, context) =>
        processBulkTranscriptItems({
          items,
          scope,
          ...context,
          processTranscript: async ({ item }) => ({
            videoId: item.id,
            title: "Test",
            filename: "Test.zip",
            bytes: new Uint8Array([1]),
            source: { languageCode: "en", languageName: "English", kind: "manual", vssId: ".en" },
            cueCount: 1,
          }),
          saveArchive: async ({ pending, blob, signal }) => {
            pending!.writable = writable;
            assert.equal(await writePendingSave(pending, blob, signal), "saved");
          },
        });
      await startBulkQueue(opts);
      assert.equal(opts.itemsRef.current[0].status, "completed");
      assert.equal(opts.isProcessingRef.current, false);
      assert.ok(readDownloadArchive(mediaCacheOwner()).entries[`${row.id}:${preset}`]);
      await startBulkQueue(opts);
      assert.equal(closes, 1);
    }
    assert.equal(historyRows, 1);
  } finally {
    useHistoryStore.setState({ record });
    if (previousArchive === null) storage.removeItem(key);
    else storage.setItem(key, previousArchive);
  }
});
