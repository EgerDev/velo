import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildQueueDryRunPreview } from "./bulk-tools.ts";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import {
  buildTranscriptZip,
  buildTranscriptZipEntries,
  planTranscriptBatchSave,
  processBulkTranscriptItems,
  processTranscriptBulkItem,
  selectTranscriptTrack,
  transcriptZipFilename,
  type TranscriptZipBuild,
} from "./transcript-batch.ts";
import { createBulkItems } from "./bulk-download.ts";
import { startBulkQueue } from "./bulk-queue-run.ts";
import type { CaptionTrack, ResolvedVideo } from "./youtube.ts";
import type { TranscriptCue } from "./transcript.ts";

const cues: TranscriptCue[] = [
  { id: 1, start: 0, end: 1.5, startFormatted: "00:00", endFormatted: "00:01", text: "Hello there" },
  { id: 2, start: 1.5, end: 3, startFormatted: "00:01", endFormatted: "00:03", text: "second line" },
];

const source = {
  languageCode: "es",
  languageName: "Spanish",
  kind: "manual" as const,
  vssId: ".es",
  translatedTo: null,
  totalWords: 4,
  readingMinutes: 1,
};

function manifestFrom(entries: Record<string, Uint8Array>) {
  return JSON.parse(strFromU8(entries["manifest.json"])) as Record<string, unknown>;
}

describe("buildTranscriptZipEntries", () => {
  it("writes txt, srt, vtt, json, and manifest.json entries", () => {
    const entries = buildTranscriptZipEntries("A video", "jNQXAC9IVRw", cues, source);
    assert.deepEqual(
      Object.keys(entries).sort(),
      ["manifest.json", "transcript.json", "transcript.srt", "transcript.txt", "transcript.vtt"],
    );
    assert.match(strFromU8(entries["transcript.txt"]), /\[00:00\] Hello there/);
    assert.match(strFromU8(entries["transcript.srt"]), /00:00:00,000 --> 00:00:01,500/);
    assert.match(strFromU8(entries["transcript.vtt"]), /^WEBVTT/);
    assert.equal(JSON.parse(strFromU8(entries["transcript.json"]))[0].text, "Hello there");

    const manifest = manifestFrom(entries);
    assert.equal(manifest.videoId, "jNQXAC9IVRw");
    assert.equal(manifest.title, "A video");
    assert.equal(manifest.languageCode, "es");
    assert.equal(manifest.vssId, ".es");
    assert.equal(manifest.kind, "manual");
    assert.equal(manifest.cueCount, 2);
  });

  it("rejects empty captions with a clear export error", () => {
    assert.throws(
      () => buildTranscriptZipEntries("A video", "jNQXAC9IVRw", [], source),
      /No transcript cues available to export/,
    );
  });
});

describe("transcript zip naming", () => {
  it("removes unsafe path characters and disambiguates duplicate titles by video id", () => {
    const first = transcriptZipFilename('A/B:C*D? "E" <F>', "jNQXAC9IVRw");
    const second = transcriptZipFilename('A/B:C*D? "E" <F>', "aqz-KE-bpKQ");
    assert.notEqual(first, second);
    assert.doesNotMatch(first, /[/\\?%*:|"<>]/);
    assert.match(first, /jNQXAC9IVRw-transcripts\.zip$/);
    assert.match(second, /aqz-KE-bpKQ-transcripts\.zip$/);
  });
});

describe("transcript track selection", () => {
  it("prefers a manual English track, then any manual track, before auto captions", () => {
    const tracks: CaptionTrack[] = [
      { languageCode: "en", languageName: "English auto", kind: "asr", vssId: "a.en" },
      { languageCode: "es", languageName: "Spanish", kind: "manual", vssId: ".es" },
      { languageCode: "en", languageName: "English", kind: "manual", vssId: ".en" },
    ];
    assert.equal(selectTranscriptTrack(tracks)?.vssId, ".en");
    assert.equal(selectTranscriptTrack(tracks.slice(0, 2))?.vssId, ".es");
    assert.equal(selectTranscriptTrack([tracks[0]])?.vssId, "a.en");
  });
});

function videoWithCaptions(captions: CaptionTrack[]): ResolvedVideo {
  return {
    id: "jNQXAC9IVRw",
    title: "Me at the zoo",
    author: "jawed",
    authorUrl: null,
    duration: 19,
    viewCount: null,
    likeCount: null,
    publishedAt: null,
    thumbnail: "",
    url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    isLive: false,
    isUpcoming: false,
    description: null,
    formats: [],
    presets: [],
    captions,
  };
}

function transcriptData() {
  return {
    videoId: "jNQXAC9IVRw",
    languageCode: "es",
    languageName: "Spanish",
    kind: "manual" as const,
    vssId: ".es",
    vtt: "WEBVTT",
    cues,
    totalWords: 4,
    readingMinutes: 1,
  };
}

describe("processTranscriptBulkItem", () => {
  it("preserves the selected caption language and vss id in the server transcript fetch", async () => {
    const [item] = createBulkItems(["jNQXAC9IVRw"], "transcript");
    let fetched: unknown = null;
    const build = await processTranscriptBulkItem({
      item,
      resolveVideo: async () =>
        videoWithCaptions([
          { languageCode: "en", languageName: "English auto", kind: "asr", vssId: "a.en" },
          { languageCode: "es", languageName: "Spanish", kind: "manual", vssId: ".es" },
        ]),
      fetchTranscript: async (input) => {
        fetched = input.data;
        return transcriptData();
      },
    });

    assert.deepEqual(fetched, { id: "jNQXAC9IVRw", languageCode: "es", vssId: ".es" });
    assert.equal(build.videoId, "jNQXAC9IVRw");
    assert.match(build.filename, /transcripts\.zip$/);
    assert.ok(buildTranscriptZip("Me at the zoo", "jNQXAC9IVRw", cues, source).bytes.length > 0);
  });

  it("saves exactly the previewed ZIP name for templates, defaults and overrides", async () => {
    const [item] = createBulkItems(["jNQXAC9IVRw"], "transcript");
    item.title = "Café Expo";
    item.collectionIndex = 1;
    item.channelId = "UC" + "a".repeat(22);
    for (const [template, custom, expected] of [
      ["{title}.{ext}", "", "01-Cafe-Expo-jNQXAC9IVRw-transcripts.zip"],
      ["{channel_id} {title}.{ext}", "", item.channelId + "-Cafe-Expo.zip"],
      ["{channel_id} {title}.{ext}", "Café special.srt", "Cafe-special.zip"],
    ]) {
      item.customFilename = custom;
      const preview = buildQueueDryRunPreview([item], template, "ascii-slug");
      const build = await processTranscriptBulkItem({
        item, outputTemplate: template, sanitizationMode: "ascii-slug",
        resolveVideo: async () => videoWithCaptions([
          { languageCode: "es", languageName: "Spanish", kind: "manual", vssId: ".es" },
        ]),
        fetchTranscript: async () => transcriptData(),
      });
      assert.equal(preview[0].resolvedFilename, expected);
      assert.equal(build.filename, expected);
    }
  });

  it("keeps the id-bearing transcript zip name when the media default template is unchanged", async () => {
    const [item] = createBulkItems(["jNQXAC9IVRw"], "transcript");
    const build = await processTranscriptBulkItem({
      item,
      outputTemplate: "{title}.{ext}",
      resolveVideo: async () =>
        videoWithCaptions([
          { languageCode: "es", languageName: "Spanish", kind: "manual", vssId: ".es" },
        ]),
      fetchTranscript: async () => transcriptData(),
    });
    assert.match(build.filename, /jNQXAC9IVRw-transcripts\.zip$/);
  });

  it("numbers collection transcript zips even before the user customizes the template", async () => {
    const [item] = createBulkItems(["jNQXAC9IVRw"], "transcript");
    item.collectionIndex = 7;
    const build = await processTranscriptBulkItem({
      item,
      outputTemplate: "{title}.{ext}",
      resolveVideo: async () =>
        videoWithCaptions([
          { languageCode: "es", languageName: "Spanish", kind: "manual", vssId: ".es" },
        ]),
      fetchTranscript: async () => transcriptData(),
    });
    assert.match(build.filename, /^07 - .+jNQXAC9IVRw-transcripts\.zip$/);
  });

  it("applies output filename templates with collection numbering to transcript zips", async () => {
    const [item] = createBulkItems(["jNQXAC9IVRw"], "transcript");
    item.collectionTitle = "Favorites";
    item.collectionIndex = 7;
    item.author = "jawed";
    const build = await processTranscriptBulkItem({
      item,
      outputTemplate: "{playlist} - {index} - {title} ({author}).{ext}",
      resolveVideo: async () =>
        videoWithCaptions([
          { languageCode: "es", languageName: "Spanish", kind: "manual", vssId: ".es" },
        ]),
      fetchTranscript: async () => transcriptData(),
    });
    assert.equal(build.filename, "Favorites - 07 - Me at the zoo (jawed).zip");
  });
});

function zipBuild(videoId: string, title: string): TranscriptZipBuild {
  const built = buildTranscriptZip(title, videoId, cues, { ...source, languageCode: "en", vssId: ".en" });
  return { ...built, title, videoId };
}

describe("planTranscriptBatchSave", () => {
  it("uses one direct zip for a single transcript item", () => {
    const one = zipBuild("jNQXAC9IVRw", "One");
    const plan = planTranscriptBatchSave([one], 1024 * 1024);
    assert.equal(plan.kind, "individual");
    if (plan.kind !== "individual") return;
    assert.deepEqual(plan.files.map((file) => file.videoId), ["jNQXAC9IVRw"]);
  });

  it("collects several per-video zips and a manifest in an outer zip when memory-safe", () => {
    const first = zipBuild("jNQXAC9IVRw", "Duplicate title");
    const second = zipBuild("aqz-KE-bpKQ", "Duplicate title");
    const plan = planTranscriptBatchSave([first, second], 1024 * 1024);
    assert.equal(plan.kind, "outer");
    if (plan.kind !== "outer") return;
    const entries = unzipSync(plan.bytes);
    assert.ok(entries[first.filename]);
    assert.ok(entries[second.filename]);
    assert.ok(entries["manifest.json"]);
    const manifest = JSON.parse(strFromU8(entries["manifest.json"])) as { items: unknown[] };
    assert.equal(manifest.items.length, 2);
  });

  it("deduplicates identical template-rendered zip names instead of overwriting outer zip entries", () => {
    const first = { ...zipBuild("jNQXAC9IVRw", "Same"), filename: "Same.zip" };
    const second = { ...zipBuild("aqz-KE-bpKQ", "Same"), filename: "Same.zip" };
    const plan = planTranscriptBatchSave([first, second], 1024 * 1024);
    assert.equal(plan.kind, "outer");
    if (plan.kind !== "outer") return;
    assert.notEqual(plan.files[0]?.filename, plan.files[1]?.filename);
    const entries = unzipSync(plan.bytes);
    assert.ok(entries[plan.files[0].filename]);
    assert.ok(entries[plan.files[1].filename]);
  });

  it("falls back to individual per-video zips when the aggregate is too large", () => {
    const first = zipBuild("jNQXAC9IVRw", "One");
    const second = zipBuild("aqz-KE-bpKQ", "Two");
    const total = first.bytes.length + second.bytes.length;
    const plan = planTranscriptBatchSave([first, second], total - 1);
    assert.equal(plan.kind, "individual");
  });
});

describe("processBulkTranscriptItems", () => {
  function readyTranscriptItems() {
    const items = createBulkItems(["jNQXAC9IVRw", "aqz-KE-bpKQ"], "transcript");
    for (const item of items) item.status = "ready";
    return items;
  }

  it("saves several successful transcripts as one outer zip and marks their rows complete", async () => {
    const initial = readyTranscriptItems();
    const itemsRef = { current: initial };
    const saved: { filename: string; blob: Blob }[] = [];

    await processBulkTranscriptItems({
      items: initial,
      memoryLimitBytes: 1024 * 1024,
      maxRetries: 0,
      retryBaseDelayMs: 0,
      mutate: (fn) => {
        itemsRef.current = fn(itemsRef.current);
      },
      processTranscript: async ({ item }) => zipBuild(item.id, `Video ${item.id}`),
      saveArchive: async ({ blob, filename }) => {
        saved.push({ blob, filename });
      },
    });

    assert.equal(saved.length, 1);
    assert.match(saved[0].filename, /^velo-transcripts-\d{4}-\d{2}-\d{2}\.zip$/);
    assert.equal(itemsRef.current.every((item) => item.status === "completed"), true);
    assert.equal(itemsRef.current.every((item) => item.progress === 100), true);
    assert.equal(itemsRef.current.every((item) => item.filename === saved[0].filename), true);
  });

  it("saves per-video zips sequentially when the outer zip is not memory-safe", async () => {
    const initial = readyTranscriptItems();
    const itemsRef = { current: initial };
    const saved: string[] = [];

    await processBulkTranscriptItems({
      items: initial,
      memoryLimitBytes: 1,
      maxRetries: 0,
      retryBaseDelayMs: 0,
      mutate: (fn) => {
        itemsRef.current = fn(itemsRef.current);
      },
      processTranscript: async ({ item }) => zipBuild(item.id, `Video ${item.id}`),
      saveArchive: async ({ filename }) => {
        saved.push(filename);
      },
    });

    assert.equal(saved.length, 2);
    assert.ok(saved.every((filename) => filename.endsWith("-transcripts.zip")));
    assert.deepEqual(itemsRef.current.map((item) => item.status), ["completed", "completed"]);
    assert.deepEqual(itemsRef.current.map((item) => item.filename), saved);
  });

  it("surfaces one transcript failure while still saving the successful rows", async () => {
    const initial = readyTranscriptItems();
    const itemsRef = { current: initial };
    const saved: string[] = [];

    await processBulkTranscriptItems({
      items: initial,
      memoryLimitBytes: 1024 * 1024,
      maxRetries: 0,
      retryBaseDelayMs: 0,
      mutate: (fn) => {
        itemsRef.current = fn(itemsRef.current);
      },
      processTranscript: async ({ item }) => {
        if (item.id === "jNQXAC9IVRw") throw new Error("No captions or transcripts are available for this video.");
        return zipBuild(item.id, `Video ${item.id}`);
      },
      saveArchive: async ({ filename }) => {
        saved.push(filename);
      },
    });

    assert.equal(saved.length, 1);
    assert.equal(itemsRef.current[0].status, "failed");
    assert.match(itemsRef.current[0].error ?? "", /No captions/);
    assert.equal(itemsRef.current[1].status, "completed");
  });
});

describe("bulk queue integration", () => {
  it("routes caption-only items to the transcript batch processor instead of skipping them", async () => {
    const [item] = createBulkItems(["jNQXAC9IVRw"], "transcript");
    item.status = "ready";
    item.forceRedownload = true;
    const itemsRef = { current: [item] };
    const processingRef = { current: false };
    const pausedRef = { current: false };
    const abortRef = { current: null as AbortController | null };
    const runRef = { current: 0 };
    const transcriptBatches: string[][] = [];
    let mediaItems = 0;

    await startBulkQueue({
      isProcessing: false,
      setIsProcessing: (value) => {
        processingRef.current = value;
      },
      setIsPaused: (value) => {
        pausedRef.current = value;
      },
      isProcessingRef: processingRef,
      isPausedRef: pausedRef,
      abortControllerRef: abortRef,
      runRef,
      itemsRef,
      queueOptions: { maxConcurrency: 1, staggerDelayMs: 0, maxRetries: 0, retryBaseDelayMs: 0 },
      mutate: (fn) => {
        itemsRef.current = fn(itemsRef.current);
      },
      processItem: async () => {
        mediaItems += 1;
      },
      processTranscriptItems: async (items) => {
        transcriptBatches.push(items.map((batchItem) => batchItem.id));
      },
    });

    assert.deepEqual(transcriptBatches, [["jNQXAC9IVRw"]]);
    assert.equal(mediaItems, 0);
  });
});

describe("bulk transcript production wiring", () => {
  it("uses the transcript coordinator in the bulk queue and presents the preset as ZIP output", () => {
    const downloader = readFileSync(new URL("../components/bulk-downloader.tsx", import.meta.url), "utf8");
    const settings = readFileSync(new URL("../components/bulk-settings.tsx", import.meta.url), "utf8");
    const process = readFileSync(new URL("./bulk-process.ts", import.meta.url), "utf8");
    assert.match(downloader, /processBulkTranscriptItems/);
    assert.match(downloader, /processTranscriptItems:/);
    assert.match(process, /item\.preset === "transcript"/);
    assert.match(settings, /Subtitles Only \(ZIP\)/);
    assert.doesNotMatch(settings, /Subtitles Only \(export script\)/);
  });
});

describe("multi-transcript interruption", () => {
  function fixture() {
    const items = createBulkItems(["t0000000001", "t0000000002", "t0000000003"], "transcript");
    for (const item of items) item.status = "ready";
    const state = { items };
    const mutate = (fn: (prev: typeof items) => typeof items) => { state.items = fn(state.items); };
    return { state, items, mutate };
  }

  it("flushes individual archives immediately on crossing the limit and keeps names unique", async () => {
    const { items, state, mutate } = fixture();
    const events: string[] = [];
    await processBulkTranscriptItems({
      items, mutate, memoryLimitBytes: 8,
      processTranscript: async ({ item }) => {
        events.push("build");
        return { ...zipBuild(item.id, "Title"), bytes: new Uint8Array(6), filename: "Title.zip" };
      },
      saveArchive: async ({ filename }) => { events.push(filename); },
    });
    assert.deepEqual(events, ["build", "build", "Title.zip", "Title-2.zip", "build", "Title-3.zip"]);
    assert.ok(state.items.every((row) => row.status === "completed"));
  });

  it("releases all unsaved builds when aborted during the second transcript", async () => {
    const { items, state, mutate } = fixture();
    const controller = new AbortController();
    const built: string[] = [];
    await processBulkTranscriptItems({
      items, signal: controller.signal, mutate,
      processTranscript: async ({ item }) => {
        built.push(item.id);
        if (built.length === 2) controller.abort();
        return zipBuild(item.id, "Title");
      },
      saveArchive: async () => assert.fail("nothing should be written"),
    });
    assert.equal(built.length, 2);
    assert.ok(state.items.every((row) => row.status === "ready" && !row.progress));
  });

  it("drains just the current transcript and leaves remaining rows resumable", async () => {
    const { items, state, mutate } = fixture();
    const drain = new AbortController();
    let writes = 0;
    let builds = 0;
    await processBulkTranscriptItems({
      items, drainSignal: drain.signal, mutate,
      processTranscript: async ({ item }) => {
        builds++;
        drain.abort();
        return zipBuild(item.id, "Title");
      },
      saveArchive: async () => { writes++; },
    });
    assert.equal(builds, 1);
    assert.equal(writes, 1);
    assert.deepEqual(state.items.map((row) => row.status), ["completed", "ready", "ready"]);
  });

  it("cancels retry delays without another attempt", { timeout: 1200 }, async () => {
    const { items, state, mutate } = fixture();
    const controller = new AbortController();
    let attempts = 0;
    await processBulkTranscriptItems({
      items, signal: controller.signal, mutate, maxRetries: 2, retryBaseDelayMs: 5000,
      processTranscript: async () => {
        attempts++;
        setTimeout(() => controller.abort(), 10);
        throw new Error("offline");
      },
      saveArchive: async () => assert.fail("nothing should be written"),
    });
    assert.equal(attempts, 1);
    assert.ok(state.items.every((row) => row.status === "ready"));
  });

  it("drains only the current individual save, leaving later builds ready", async () => {
    const { items, state, mutate } = fixture();
    const drain = new AbortController();
    let writes = 0;
    await processBulkTranscriptItems({
      items, drainSignal: drain.signal, mutate, memoryLimitBytes: 1,
      processTranscript: async ({ item }) => zipBuild(item.id, "Title"),
      saveArchive: async () => { writes++; drain.abort(); },
    });
    assert.equal(writes, 1);
    assert.deepEqual(state.items.map((row) => row.status), ["completed", "ready", "ready"]);
  });

  it("dismissed transcript pickers leave unsaved rows resumable", async () => {
    const { items, state, mutate } = fixture();
    let writes = 0;
    await processBulkTranscriptItems({
      items, mutate,
      processTranscript: async ({ item }) => zipBuild(item.id, "Title"),
      saveArchive: async ({ pending }) => {
        writes++;
        pending!.pickerCancelled = () => true;
        throw new DOMException("aborted", "AbortError");
      },
    });
    assert.equal(writes, 1);
    assert.ok(state.items.every((row) => row.status === "ready" && row.progress === 0));
  });

  it("retains committed files and resets only the remainder after a later save is interrupted", async () => {
    const { items, state, mutate } = fixture();
    const controller = new AbortController();
    let writes = 0;
    await processBulkTranscriptItems({
      items, signal: controller.signal, mutate, memoryLimitBytes: 1,
      processTranscript: async ({ item }) => zipBuild(item.id, "Title"),
      saveArchive: async () => {
        if (++writes === 2) {
          controller.abort();
          controller.signal.throwIfAborted();
        }
      },
    });
    assert.equal(writes, 2);
    assert.deepEqual(state.items.map((row) => row.status), ["completed", "ready", "ready"]);
  });
});
