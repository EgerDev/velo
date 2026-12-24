import { strToU8, zipSync } from "fflate";
import {
  cuesToJson,
  cuesToSrt,
  cuesToTimestampedText,
  cuesToVtt,
  type TranscriptCue,
  type TranscriptData,
} from "./transcript.ts";
import type { CaptionTrack, ResolvedVideo } from "./youtube.ts";
import { bulkAbortStatus, type BulkItem } from "./bulk-download.ts";
import { beginBuilderSave, discardPendingSave, writePendingSave, type PendingSave } from "./builder-save.ts";
import { isBuilderPreview } from "./builder-env.ts";
import { mediaCacheScope, type MediaCacheScope } from "./media-cache-owner.ts";
import { isUserAbort } from "./download-error.ts";
import { withCookies } from "./metadata-payload.ts";
import { archiveEntryForBulkItem } from "./bulk-archive.ts";
import { recordDownloadArchiveEntry } from "./download-archive.ts";
import { DEFAULT_OUTPUT_TEMPLATE, renderOutputTemplate } from "./output-template.ts";

export type TranscriptZipSource = {
  languageCode: string;
  languageName: string;
  kind: "manual" | "asr";
  vssId: string;
  translatedTo?: { code: string; name: string } | null;
  totalWords?: number;
  readingMinutes?: number;
};

export type TranscriptZipBuild = {
  videoId: string;
  title: string;
  filename: string;
  bytes: Uint8Array<ArrayBuffer>;
  source: TranscriptZipSource;
  cueCount: number;
};

export type TranscriptBatchSavePlan =
  | { kind: "individual"; files: TranscriptZipBuild[] }
  | { kind: "outer"; filename: string; bytes: Uint8Array<ArrayBuffer>; files: TranscriptZipBuild[] };

export const LEGACY_TRANSCRIPT_OUTPUT_TEMPLATE = "{title}-{id}-transcripts.{ext}";

export function transcriptZipFilename(
  title: string,
  videoId: string,
  outputTemplate = LEGACY_TRANSCRIPT_OUTPUT_TEMPLATE,
  context: { author?: string | null; collectionTitle?: string | null; collectionIndex?: number | null } = {},
): string {
  const numberedLegacy = typeof context.collectionIndex === "number" && context.collectionIndex > 0
    ? "{index} - {title}-{id}-transcripts.{ext}"
    : LEGACY_TRANSCRIPT_OUTPUT_TEMPLATE;
  const template = outputTemplate === DEFAULT_OUTPUT_TEMPLATE ? numberedLegacy : outputTemplate;
  return renderOutputTemplate(template, {
    title,
    id: videoId,
    author: context.author ?? null,
    ext: "zip",
    preset: "transcript",
    playlist: context.collectionTitle ?? null,
    index: context.collectionIndex ?? null,
  });
}

export function transcriptBatchZipFilename(date = new Date()): string {
  const stamp = date.toISOString().slice(0, 10);
  return `velo-transcripts-${stamp}.zip`;
}

export function buildTranscriptZipEntries(
  title: string,
  videoId: string,
  cues: TranscriptCue[],
  source: TranscriptZipSource,
): Record<string, Uint8Array> {
  if (!cues.length) throw new Error("No transcript cues available to export.");
  const manifest = {
    formatVersion: 1,
    generator: "Velo",
    videoId,
    title,
    languageCode: source.languageCode,
    languageName: source.languageName,
    kind: source.kind,
    vssId: source.vssId,
    translatedTo: source.translatedTo ?? null,
    totalWords: source.totalWords ?? cues.reduce((sum, cue) => sum + cue.text.split(/\s+/).filter(Boolean).length, 0),
    readingMinutes: source.readingMinutes ?? null,
    cueCount: cues.length,
  };
  return {
    "transcript.txt": strToU8(cuesToTimestampedText(cues)),
    "transcript.srt": strToU8(cuesToSrt(cues)),
    "transcript.vtt": strToU8(cuesToVtt(cues)),
    "transcript.json": strToU8(cuesToJson(cues)),
    "manifest.json": strToU8(JSON.stringify(manifest, null, 2)),
  };
}

export function buildTranscriptZip(
  title: string,
  videoId: string,
  cues: TranscriptCue[],
  source: TranscriptZipSource,
  outputTemplate?: string,
  context: { author?: string | null; collectionTitle?: string | null; collectionIndex?: number | null } = {},
): TranscriptZipBuild {
  const entries = buildTranscriptZipEntries(title, videoId, cues, source);
  return {
    videoId,
    title,
    filename: transcriptZipFilename(title, videoId, outputTemplate, context),
    bytes: zipSync(entries, { mtime: new Date(2000, 0, 1) }),
    source,
    cueCount: cues.length,
  };
}

export function selectTranscriptTrack(captions: CaptionTrack[]): CaptionTrack | null {
  if (!captions.length) return null;
  return (
    captions.find((track) => track.languageCode === "en" && track.kind === "manual") ??
    captions.find((track) => track.kind === "manual") ??
    captions.find((track) => track.languageCode === "en") ??
    captions[0]
  );
}

export async function processTranscriptBulkItem(opts: {
  item: BulkItem;
  signal?: AbortSignal;
  cookies?: string;
  outputTemplate?: string;
  resolveVideo?: (input: { data: { url: string; cookies?: string } }) => Promise<ResolvedVideo>;
  fetchTranscript?: (input: {
    data: { id: string; languageCode?: string; vssId?: string; tlang?: string; cookies?: string };
  }) => Promise<TranscriptData & { translatedTo?: { code: string; name: string } | null }>;
  onProgress?: (percent: number) => void;
}): Promise<TranscriptZipBuild> {
  const report = (percent: number) => opts.onProgress?.(percent);
  report(10);
  const resolveVideo =
    opts.resolveVideo ?? (await import("@/lib/resolve-video")).resolveVideo;
  const fetchTranscript =
    opts.fetchTranscript ?? (await import("@/lib/resolve-video")).fetchTranscript;
  opts.signal?.throwIfAborted();
  const resolved = await resolveVideo({ data: withCookies(opts.cookies, { url: opts.item.url }) });
  report(42);
  const track = selectTranscriptTrack(resolved.captions);
  if (!track) throw new Error("No captions or transcripts are available for this video.");
  opts.signal?.throwIfAborted();
  const transcript = await fetchTranscript({
    data: withCookies(opts.cookies, {
      id: opts.item.id,
      languageCode: track.languageCode,
      vssId: track.vssId,
    }),
  });
  report(86);
  if (!transcript.cues.length) throw new Error("No transcript cues available to export.");
  opts.signal?.throwIfAborted();
  const build = buildTranscriptZip(
    resolved.title || opts.item.title || opts.item.id,
    opts.item.id,
    transcript.cues,
    {
      languageCode: transcript.languageCode,
      languageName: transcript.languageName,
      kind: transcript.kind,
      vssId: transcript.vssId,
      translatedTo: transcript.translatedTo ?? null,
      totalWords: transcript.totalWords,
      readingMinutes: transcript.readingMinutes,
    },
    opts.outputTemplate,
    {
      author: resolved.author ?? opts.item.author,
      collectionTitle: opts.item.collectionTitle,
      collectionIndex: opts.item.collectionIndex,
    },
  );
  report(92);
  return build;
}

export function transcriptBatchMemoryLimit(deviceMemoryGb?: number): number {
  const memory =
    deviceMemoryGb ??
    (typeof navigator !== "undefined"
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
      : undefined) ??
    4;
  return Math.max(8 * 1024 * 1024, Math.min(64 * 1024 * 1024, Math.floor(memory * 4 * 1024 * 1024)));
}

export function shouldUseOuterTranscriptZip(totalBytes: number, memoryLimitBytes = transcriptBatchMemoryLimit()): boolean {
  return totalBytes > 0 && totalBytes <= memoryLimitBytes;
}

function dedupeTranscriptZipFiles(files: TranscriptZipBuild[]): TranscriptZipBuild[] {
  const used = new Set<string>();
  return files.map((file) => {
    let filename = file.filename;
    if (used.has(filename.toLowerCase())) {
      const base = filename.toLowerCase().endsWith(".zip") ? filename.slice(0, -4) : filename;
      const extension = filename.toLowerCase().endsWith(".zip") ? ".zip" : "";
      let index = 2;
      do {
        filename = `${base}-${index}${extension}`;
        index += 1;
      } while (used.has(filename.toLowerCase()));
    }
    used.add(filename.toLowerCase());
    return filename === file.filename ? file : { ...file, filename };
  });
}

export function planTranscriptBatchSave(
  inputFiles: TranscriptZipBuild[],
  memoryLimitBytes = transcriptBatchMemoryLimit(),
): TranscriptBatchSavePlan {
  const files = dedupeTranscriptZipFiles(inputFiles);
  if (files.length <= 1) return { kind: "individual", files };
  const totalBytes = files.reduce((sum, file) => sum + file.bytes.length, 0);
  if (!shouldUseOuterTranscriptZip(totalBytes, memoryLimitBytes)) return { kind: "individual", files };
  const entries: Record<string, Uint8Array> = Object.fromEntries(files.map((file) => [file.filename, file.bytes]));
  entries["manifest.json"] = strToU8(JSON.stringify({
    formatVersion: 1,
    generator: "Velo",
    kind: "transcript-batch",
    itemCount: files.length,
    items: files.map((file) => ({
      videoId: file.videoId,
      title: file.title,
      filename: file.filename,
      languageCode: file.source.languageCode,
      languageName: file.source.languageName,
      kind: file.source.kind,
      vssId: file.source.vssId,
      cueCount: file.cueCount,
      bytes: file.bytes.length,
    })),
  }, null, 2));
  return {
    kind: "outer",
    filename: transcriptBatchZipFilename(),
    bytes: zipSync(entries, { mtime: new Date(2000, 0, 1) }),
    files,
  };
}

export async function saveTranscriptZip(
  blob: Blob,
  filename: string,
  opts: {
    pending?: PendingSave;
    signal?: AbortSignal;
  } = {},
): Promise<"picker" | "download" | "tab"> {
  if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");
  const written = await writePendingSave(opts.pending, blob);
  if (written === "saved") return "picker";
  if (written === "failed") {
    throw new Error("Couldn’t write to the location you picked. Check free space and try again.");
  }
  if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");
  if (typeof document === "undefined") throw new Error("Saving files is only available in a browser.");

  const href = URL.createObjectURL(blob);
  const framed = typeof window !== "undefined" && window.parent !== window;
  const preview = framed || isBuilderPreview();
  try {
    const link = document.createElement("a");
    link.href = href;
    link.download = filename;
    link.rel = "noopener";
    link.referrerPolicy = "no-referrer";
    if (!preview) link.target = "_blank";
    document.body.appendChild(link);
    link.click();
    link.remove();
    if (preview) {
      try {
        window.open(href, "_blank", "noopener,noreferrer");
      } catch {
        /* popup blocked — download attr already ran */
      }
      return "tab";
    }
    return "download";
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
  }
}

function transcriptError(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "Transcript export failed.";
}

function mutateBulkItem(
  mutate: (fn: (prev: BulkItem[]) => BulkItem[]) => void,
  id: string,
  patch: (item: BulkItem) => BulkItem,
) {
  mutate((prev) => prev.map((item) => (item.id === id ? patch(item) : item)));
}

function interrupted(scope: MediaCacheScope, signal?: AbortSignal): boolean {
  return signal?.aborted === true || scope !== mediaCacheScope();
}

export async function processBulkTranscriptItems(opts: {
  items: BulkItem[];
  signal?: AbortSignal;
  scope?: MediaCacheScope;
  cookies?: string;
  outputTemplate?: string;
  mutate: (fn: (prev: BulkItem[]) => BulkItem[]) => void;
  processTranscript?: (input: {
    item: BulkItem;
    signal?: AbortSignal;
    outputTemplate?: string;
    onProgress: (percent: number) => void;
  }) => Promise<TranscriptZipBuild>;
  saveArchive?: (input: {
    blob: Blob;
    filename: string;
    pending?: PendingSave;
    signal?: AbortSignal;
  }) => Promise<unknown>;
  memoryLimitBytes?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}): Promise<void> {
  const scope = opts.scope ?? mediaCacheScope();
  const maxRetries = opts.maxRetries ?? 2;
  const retryBaseDelayMs = opts.retryBaseDelayMs ?? 2500;
  const processTranscript =
    opts.processTranscript ??
    ((input: { item: BulkItem; signal?: AbortSignal; outputTemplate?: string; onProgress: (percent: number) => void }) =>
      processTranscriptBulkItem({ ...input, cookies: opts.cookies }));
  const saveArchive =
    opts.saveArchive ??
    (async (input: { blob: Blob; filename: string; pending?: PendingSave; signal?: AbortSignal }) => {
      await saveTranscriptZip(input.blob, input.filename, { pending: input.pending, signal: input.signal });
    });

  const builds: TranscriptZipBuild[] = [];
  for (const item of opts.items) {
    if (interrupted(scope, opts.signal)) {
      mutateBulkItem(opts.mutate, item.id, (current) => ({ ...current, status: "ready", progress: 0 }));
      return;
    }
    mutateBulkItem(opts.mutate, item.id, (current) => ({ ...current, status: "downloading", progress: 5, error: null }));
    let build: TranscriptZipBuild | null = null;
    let failures = 0;
    while (!build) {
      try {
        build = await processTranscript({
          item,
          signal: opts.signal,
          outputTemplate: opts.outputTemplate,
          onProgress: (percent) => {
            const clamped = Math.max(10, Math.min(88, Math.round(percent)));
            mutateBulkItem(opts.mutate, item.id, (current) =>
              current.status === "downloading" ? { ...current, progress: clamped } : current,
            );
          },
        });
      } catch (err) {
        if (isUserAbort(err, opts.signal) || interrupted(scope, opts.signal)) {
          mutateBulkItem(opts.mutate, item.id, (current) => ({ ...current, status: "ready", progress: 0 }));
          return;
        }
        failures += 1;
        const message = transcriptError(err);
        const willRetry = failures <= maxRetries;
        mutateBulkItem(opts.mutate, item.id, (current) => ({
          ...current,
          status: willRetry ? "downloading" : "failed",
          progress: willRetry ? 5 : 0,
          error: message,
          retryCount: current.retryCount + 1,
        }));
        if (!willRetry) break;
        await new Promise((resolve) => setTimeout(resolve, retryBaseDelayMs * failures));
      }
    }
    if (build) {
      builds.push(build);
      mutateBulkItem(opts.mutate, item.id, (current) => ({ ...current, progress: 90 }));
    }
  }

  if (!builds.length || interrupted(scope, opts.signal)) return;
  const plan = planTranscriptBatchSave(builds, opts.memoryLimitBytes ?? transcriptBatchMemoryLimit());

  const failUnsaved = (ids: Set<string>, err: unknown, pending?: PendingSave) => {
    const skipped = isUserAbort(err, opts.signal);
    for (const id of ids) {
      mutateBulkItem(opts.mutate, id, (current) => ({
        ...current,
        status: skipped
          ? bulkAbortStatus({ pickerCancelled: pending?.pickerCancelled() === true, signal: opts.signal })
          : "failed",
        progress: 0,
        error: skipped ? null : transcriptError(err),
        retryCount: skipped ? current.retryCount : current.retryCount + 1,
      }));
    }
  };

  if (plan.kind === "outer") {
    const pending = beginBuilderSave(plan.filename, scope);
    try {
      await saveArchive({
        blob: new Blob([plan.bytes], { type: "application/zip" }),
        filename: plan.filename,
        pending,
        signal: opts.signal,
      });
      for (const file of plan.files) {
        recordDownloadArchiveEntry(
          scope.owner,
          archiveEntryForBulkItem({ id: file.videoId, preset: "transcript" }, file.title, plan.filename),
        );
        mutateBulkItem(opts.mutate, file.videoId, (current) => ({
          ...current,
          status: "completed",
          progress: 100,
          filename: plan.filename,
          error: null,
        }));
      }
    } catch (err) {
      void discardPendingSave(pending);
      failUnsaved(new Set(plan.files.map((file) => file.videoId)), err, pending);
    }
    return;
  }

  for (const file of plan.files) {
    if (interrupted(scope, opts.signal)) {
      mutateBulkItem(opts.mutate, file.videoId, (current) => ({ ...current, status: "ready", progress: 0 }));
      continue;
    }
    const pending = beginBuilderSave(file.filename, scope);
    try {
      await saveArchive({
        blob: new Blob([file.bytes], { type: "application/zip" }),
        filename: file.filename,
        pending,
        signal: opts.signal,
      });
      recordDownloadArchiveEntry(
        scope.owner,
        archiveEntryForBulkItem({ id: file.videoId, preset: "transcript" }, file.title, file.filename),
      );
      mutateBulkItem(opts.mutate, file.videoId, (current) => ({
        ...current,
        status: "completed",
        progress: 100,
        filename: file.filename,
        error: null,
      }));
    } catch (err) {
      void discardPendingSave(pending);
      failUnsaved(new Set([file.videoId]), err, pending);
      if (isUserAbort(err, opts.signal) && opts.signal?.aborted) return;
    }
  }
}
