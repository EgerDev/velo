import { toast } from "./lazy-toast.ts";
import { mediaCacheScope, type MediaCacheScope } from "./media-cache-owner.ts";
import type { MutableRefObject } from "react";
import { waitForQueueDelay, type BulkItem, type BulkQueueOptions } from "./bulk-download.ts";
import { applyDownloadArchiveSkips } from "./bulk-archive.ts";
import { readDownloadArchive } from "./download-archive.ts";

type Mutate = (fn: (prev: BulkItem[]) => BulkItem[]) => void;

type RunContext = {
  signal: AbortSignal;
  drainSignal: AbortSignal;
  mutate: Mutate;
};

export async function startBulkQueue(opts: {
  isProcessing: boolean;
  setIsProcessing: (v: boolean) => void;
  setIsPaused: (v: boolean) => void;
  isProcessingRef: MutableRefObject<boolean>;
  isPausedRef: MutableRefObject<boolean>;
  abortControllerRef: MutableRefObject<AbortController | null>;
  drainControllerRef?: MutableRefObject<AbortController | null>;
  runRef: MutableRefObject<number>;
  itemsRef: MutableRefObject<BulkItem[]>;
  queueOptions: BulkQueueOptions;
  mutate: Mutate;
  processItem: (item: BulkItem, scope: MediaCacheScope, context: RunContext) => Promise<void | "stop-retry">;
  processTranscriptItems: (items: BulkItem[], scope: MediaCacheScope, context: RunContext) => Promise<void>;
}) {
  if (opts.isProcessing || opts.isProcessingRef.current) return;
  const selected = opts.itemsRef.current.filter((item) =>
    item.selected !== false && item.status !== "completed" && item.status !== "skipped",
  );
  if (!selected.length) return;
  const ids = new Set(selected.map((item) => item.id));
  const scope = mediaCacheScope();
  const archived = applyDownloadArchiveSkips(selected, readDownloadArchive(scope.owner));
  if (archived.newlySkipped) {
    const byId = new Map(archived.items.map((item) => [item.id, item]));
    opts.mutate((prev) => prev.map((item) => byId.get(item.id) ?? item));
    toast.info(
      `Skipped ${archived.newlySkipped} item(s) already downloaded in this browser. Use Redownload to save them again.`,
    );
  }

  opts.setIsProcessing(true);
  opts.setIsPaused(false);
  opts.isProcessingRef.current = true;
  opts.isPausedRef.current = false;
  const abort = new AbortController();
  const drain = new AbortController();
  opts.abortControllerRef.current = abort;
  if (opts.drainControllerRef) opts.drainControllerRef.current = drain;
  const run = ++opts.runRef.current;
  const signal = AbortSignal.any([scope.signal, abort.signal]);
  const stopWaiting = AbortSignal.any([signal, drain.signal]);
  const current = () => opts.runRef.current === run && scope === mediaCacheScope();
  const canStart = () => current() && opts.isProcessingRef.current && !opts.isPausedRef.current && !stopWaiting.aborted;
  const context: RunContext = {
    signal,
    drainSignal: drain.signal,
    mutate: (fn) => {
      // Preserve final save outcomes on pause, including an in-flight file
      // close. A clear, unmount, replacement run or account switch invalidates it.
      if (current()) opts.mutate(fn);
    },
  };

  const { maxConcurrency, maxRetries, retryBaseDelayMs, staggerDelayMs } = opts.queueOptions;
  const remaining = new Set(archived.items.filter((item) => item.status !== "skipped").map((item) => item.id));
  let nextStart = 0;
  // Reserve work synchronously before awaiting a worker. The ZIP batch uses
  // one worker slot. Only selected metadata can keep a run waiting.
  const worker = async () => {
    while (remaining.size && canStart()) {
      const delay = nextStart - Date.now();
      if (delay > 0) {
        await waitForQueueDelay(delay, stopWaiting);
        continue;
      }
      const pending = opts.itemsRef.current.filter((row) => remaining.has(row.id));
      if (!pending.length) return;
      const transcripts = pending.filter((row) => row.preset === "transcript");
      const batchReady = transcripts.length > 0 && transcripts.every((row) => row.status !== "resolving");
      const media = pending.find((row) => row.preset !== "transcript" && row.status !== "resolving");
      if (!batchReady && !media) {
        await waitForQueueDelay(75, stopWaiting);
        continue;
      }
      const claimed = batchReady ? transcripts : [media!];
      for (const item of claimed) remaining.delete(item.id);
      nextStart = Date.now() + staggerDelayMs;
      try {
        if (batchReady) {
          await opts.processTranscriptItems(claimed, scope, context);
          continue;
        }
        const [item] = claimed;
        for (let attempt = 0; canStart(); attempt++) {
          context.mutate((prev) => prev.map((row) => row.id === item.id
            ? { ...row, status: "downloading", progress: 5, error: null }
            : row));
          const outcome = await opts.processItem(item, scope, context);
          const row = opts.itemsRef.current.find((entry) => entry.id === item.id);
          if (outcome === "stop-retry" || row?.status !== "failed" || attempt >= maxRetries || !canStart()) break;
          await waitForQueueDelay(retryBaseDelayMs * (attempt + 1), stopWaiting);
        }
      } catch (error) {
        const failed = new Set(claimed.map((item) => item.id));
        context.mutate((prev) => prev.map((row) => failed.has(row.id) && row.status !== "completed" && row.status !== "skipped"
          ? { ...row, status: "failed", progress: 0, error: error instanceof Error ? error.message : "Batch failed." }
          : row));
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: maxConcurrency }, worker));
  } finally {
    if (current()) {
      opts.isProcessingRef.current = false;
      opts.setIsProcessing(false);
      opts.mutate((prev) => prev.map((row) => ids.has(row.id) && row.status === "downloading"
        ? { ...row, status: "ready", progress: 0 }
        : row));
    }
  }
  if (!current() || signal.aborted) return;
  const results = opts.itemsRef.current.filter((row) => ids.has(row.id));
  const completed = results.filter((row) => row.status === "completed").length;
  const failed = results.filter((row) => row.status === "failed").length;
  const skipped = results.filter((row) => row.status === "skipped").length;
  const pending = ids.size - completed - failed - skipped;
  const summary = `${completed} finished, ${failed} failed, ${skipped} skipped, ${pending} remaining.`;
  if (failed) toast.warning(summary);
  else if (!completed || pending || opts.isPausedRef.current) toast.info(summary);
  else toast.success(summary);
  return { completed, failed, skipped, pending };
}
