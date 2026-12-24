import { toast } from "./lazy-toast.ts";
import { mediaCacheScope, type MediaCacheScope } from "./media-cache-owner.ts";
import type { MutableRefObject } from "react";
import type { BulkItem, BulkQueueOptions } from "./bulk-download.ts";
import { applyDownloadArchiveSkips } from "./bulk-archive.ts";
import { readDownloadArchive } from "./download-archive.ts";

export async function startBulkQueue(opts: {
  isProcessing: boolean;
  setIsProcessing: (v: boolean) => void;
  setIsPaused: (v: boolean) => void;
  isProcessingRef: MutableRefObject<boolean>;
  isPausedRef: MutableRefObject<boolean>;
  abortControllerRef: MutableRefObject<AbortController | null>;
  runRef: MutableRefObject<number>;
  itemsRef: MutableRefObject<BulkItem[]>;
  queueOptions: BulkQueueOptions;
  mutate: (fn: (prev: BulkItem[]) => BulkItem[]) => void;
  processItem: (item: BulkItem, scope: MediaCacheScope) => Promise<void>;
  processTranscriptItems: (items: BulkItem[], scope: MediaCacheScope) => Promise<void>;
}) {
  if (opts.isProcessing) return;
  opts.setIsProcessing(true);
  opts.setIsPaused(false);
  opts.isProcessingRef.current = true;
  opts.isPausedRef.current = false;
  opts.abortControllerRef.current = new AbortController();
  const run = ++opts.runRef.current;
  const scope = mediaCacheScope();
  toast.info(`Starting batch download queue (Concurrency: ${opts.queueOptions.maxConcurrency})...`);
  const archived = applyDownloadArchiveSkips(opts.itemsRef.current, readDownloadArchive(scope.owner));
  if (archived.newlySkipped) {
    opts.mutate((prev) => {
      const byId = new Map(archived.items.map((item) => [item.id, item]));
      return prev.map((item) => byId.get(item.id) ?? item);
    });
    toast.info(
      `Skipped ${archived.newlySkipped} item(s) already downloaded in this browser. Use Redownload to save them again.`,
    );
  }
  const transcriptItems = opts.itemsRef.current.filter(
    (item) =>
      item.preset === "transcript" &&
      item.selected !== false &&
      (item.status === "ready" ||
        item.status === "pending" ||
        (item.status === "failed" && item.retryCount < opts.queueOptions.maxRetries)),
  );
  const transcriptRun = transcriptItems.length
    ? opts.processTranscriptItems(transcriptItems, scope)
    : Promise.resolve();
  const runWorker = async () => {
    while (scope === mediaCacheScope() && opts.runRef.current === run && opts.isProcessingRef.current && !opts.isPausedRef.current) {
      const current = opts.itemsRef.current;
      const downloadingCount = current.filter((i) => i.status === "downloading").length;
      const nextItem =
        downloadingCount < opts.queueOptions.maxConcurrency
          ? (current.find(
              (i) =>
                i.preset !== "transcript" &&
                i.selected !== false &&
                (i.status === "ready" ||
                  i.status === "pending" ||
                  (i.status === "failed" && i.retryCount < opts.queueOptions.maxRetries)),
            ) ?? null)
          : null;
      if (!nextItem) {
        const activeCount = opts.itemsRef.current.filter(
          (i) => i.status === "downloading" || i.status === "resolving",
        ).length;
        if (activeCount === 0) break;
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      const claimedId = nextItem.id;
      opts.mutate((prev) =>
        prev.map((item) => (item.id === claimedId ? { ...item, status: "downloading", progress: 5 } : item)),
      );
      await opts.processItem(nextItem, scope);
      await new Promise((r) => setTimeout(r, opts.queueOptions.staggerDelayMs));
    }
  };
  const workers = Array.from({ length: opts.queueOptions.maxConcurrency }, async (_, i) => {
    if (i > 0) await new Promise((r) => setTimeout(r, opts.queueOptions.staggerDelayMs * i));
    return runWorker();
  });
  await Promise.all([...workers, transcriptRun]);
  if (opts.runRef.current !== run || !opts.isProcessingRef.current) return;
  opts.setIsProcessing(false);
  if (scope !== mediaCacheScope()) return;
  toast.success("Batch download queue completed!");
}
