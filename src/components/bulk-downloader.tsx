import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/lazy-toast";
import {
  calculateQueueStats,
  createBulkItems,
  DEFAULT_BULK_OPTIONS,
  exportBatchJson,
  exportUrlList,
  exportYtdlpBatchScript,
  extractYoutubeLinks,
  type BulkItem,
  type BulkQualityPreset,
  type BulkQueueOptions,
} from "@/lib/bulk-download";
import { BulkView } from "@/components/bulk-view";
import { processBulkItem } from "@/lib/bulk-process";
import { processBulkTranscriptItems } from "@/lib/transcript-batch";
import { startBulkQueue } from "@/lib/bulk-queue-run";
import { loadBulkLinks, resolveBulkMetadata } from "@/lib/bulk-load";
import { cookiesForDownload } from "@/lib/cookie-store";
import { PLAYLIST_DEFAULT_LIMIT } from "@/lib/playlist-pagination";
import { useHistoryStore } from "@/lib/history-store";
import { readPersistedBulkQueue, writePersistedBulkQueue } from "@/lib/bulk-persistence";
import { DEFAULT_OUTPUT_TEMPLATE } from "@/lib/output-template";
import { applyDownloadArchiveSkips } from "@/lib/bulk-archive";
import { readDownloadArchive } from "@/lib/download-archive";
import { planBulkSelectionToggle } from "@/lib/bulk-selection";
import {
  buildShareableBatchLink,
  dedupeBulkItems,
  exportM3u8Playlist,
  exportPowerShellBatchScript,
  exportQueueCsv,
  fallbackBulkPreset,
  moveBulkItem,
  parseRangeExpression,
} from "@/lib/bulk-tools";
import { downloadTextFile } from "@/lib/download-file";
import { formatTabProgressTitle, playCompletionChime } from "@/lib/completion-feedback";
import { usePreferencesStore } from "@/lib/preferences-store";

type BulkDownloaderProps = {
  onSelectSingleVideo?: (url: string) => void;
  initialIds?: string[];
  /** Lets downloads send the vault cookies — guests always fetch anonymously. */
  signedIn?: boolean;
  /** False while auth is still resolving; deep links must not seed the transient guest owner. */
  accountScopeReady?: boolean;
  expectedOwnerId?: string;
};

const SAMPLE_BATCH = [
  "https://www.youtube.com/watch?v=jNQXAC9IVRw",
  "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
  "https://www.youtube.com/shorts/5Eqb_-j3FDA",
];

export function BulkDownloader({
  onSelectSingleVideo,
  initialIds,
  signedIn,
  accountScopeReady = true,
  expectedOwnerId,
}: BulkDownloaderProps) {
  const ownerId = useHistoryStore((state) => state.ownerId);
  const [inputText, setInputText] = useState("");
  const [items, setItems] = useState<BulkItem[]>([]);
  // Bumped per startQueue so a paused run's workers can't outlive it.
  const runRef = useRef(0);
  const [globalPreset, setGlobalPreset] = useState<BulkQualityPreset>("1080p");
  const [expandPlaylists, setExpandPlaylists] = useState(true);
  const [playlistLimit, setPlaylistLimit] = useState(PLAYLIST_DEFAULT_LIMIT);
  const [outputTemplate, setOutputTemplate] = useState(DEFAULT_OUTPUT_TEMPLATE);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [drainingAfterCurrent, setDrainingAfterCurrent] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [queueOptions, setQueueOptions] = useState<BulkQueueOptions>(DEFAULT_BULK_OPTIONS);

  // The queue's source of truth. Workers read it synchronously and every write
  // goes through `mutate`, which mirrors it into state. Reading state back out
  // of a setItems updater doesn't work: React defers the updater whenever an
  // update is already queued on this component (a progress tick, or the
  // setIsProcessing right before worker 0 starts), so the pick came back null.
  const itemsRef = useRef<BulkItem[]>([]);
  const ownerRef = useRef(ownerId);
  const snapshotRef = useRef({
    globalPreset: "1080p" as BulkQualityPreset,
    expandPlaylists: true,
    playlistLimit: PLAYLIST_DEFAULT_LIMIT,
    outputTemplate: DEFAULT_OUTPUT_TEMPLATE,
    queueOptions: DEFAULT_BULK_OPTIONS,
  });
  snapshotRef.current = { globalPreset, expandPlaylists, playlistLimit, outputTemplate, queueOptions };
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const writeQueueNow = useCallback(() => {
    writePersistedBulkQueue(ownerRef.current, {
      version: 1,
      updatedAt: Date.now(),
      items: itemsRef.current,
      ...snapshotRef.current,
    });
  }, []);

  const flushQueuePersist = useCallback(() => {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = null;
    writeQueueNow();
  }, [writeQueueNow]);

  const scheduleQueuePersist = useCallback(() => {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    // Progress ticks can arrive many times per second across a large queue;
    // coalesce them while still making structural state durable almost immediately.
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null;
      writeQueueNow();
    }, 200);
  }, [writeQueueNow]);

  const mutate = useCallback((fn: (prev: BulkItem[]) => BulkItem[]) => {
    itemsRef.current = fn(itemsRef.current);
    setItems(itemsRef.current);
    scheduleQueuePersist();
  }, [scheduleQueuePersist]);

  const abortControllerRef = useRef<AbortController | null>(null);
  const isPausedRef = useRef(isPaused);
  isPausedRef.current = isPaused;

  const isProcessingRef = useRef(isProcessing);
  isProcessingRef.current = isProcessing;

  const extracted = useMemo(() => extractYoutubeLinks(inputText), [inputText]);
  const stats = useMemo(() => calculateQueueStats(items), [items]);

  // Live browser tab-title progress & gentle Web Audio chime on batch completion
  const baseTitleRef = useRef<string | null>(null);
  const wasProcessingRef = useRef(false);
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (baseTitleRef.current === null) baseTitleRef.current = document.title;
    document.title = formatTabProgressTitle({
      baseTitle: baseTitleRef.current,
      active: isProcessing,
      percent: stats.totalProgress,
      completed: stats.completed,
      total: stats.total,
    });
    if (wasProcessingRef.current && !isProcessing && stats.isAllDone && stats.completed > 0) {
      if (usePreferencesStore.getState().completionSound) {
        playCompletionChime(stats.failed > 0 ? "error" : "success");
      }
    }
    wasProcessingRef.current = isProcessing;
  }, [isProcessing, stats.totalProgress, stats.completed, stats.total, stats.isAllDone, stats.failed]);

  useEffect(() => {
    return () => {
      if (typeof document !== "undefined" && baseTitleRef.current) {
        document.title = baseTitleRef.current;
      }
    };
  }, []);

  const resolveMetadataForItems = async (itemsToResolve: BulkItem[]) => {
    await resolveBulkMetadata(itemsToResolve, mutate, signedIn);
  };

  const handleLoadLinks = async () => {
    await loadBulkLinks({
      inputText,
      items,
      globalPreset,
      expandPlaylists,
      playlistLimit,
      signedIn,
      extracted,
      mutate,
      setInputText,
    });
  };

  // Restore the owner's queue before deep-link seeding. On an account switch,
  // flush the outgoing owner's pending write first so one person's queue never
  // lands in the next person's storage slot.
  useEffect(() => {
    if (ownerRef.current !== ownerId) flushQueuePersist();
    ownerRef.current = ownerId;
    const restored = readPersistedBulkQueue(ownerId);
    setGlobalPreset(restored?.globalPreset ?? "1080p");
    setExpandPlaylists(restored?.expandPlaylists ?? true);
    setPlaylistLimit(restored?.playlistLimit ?? PLAYLIST_DEFAULT_LIMIT);
    setOutputTemplate(restored?.outputTemplate ?? DEFAULT_OUTPUT_TEMPLATE);
    setQueueOptions(restored?.queueOptions ?? DEFAULT_BULK_OPTIONS);
    mutate(() => restored?.items ?? []);
  }, [ownerId, mutate, flushQueuePersist]);

  useEffect(() => {
    scheduleQueuePersist();
  }, [globalPreset, expandPlaylists, playlistLimit, outputTemplate, queueOptions, scheduleQueuePersist]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.addEventListener("beforeunload", flushQueuePersist);
    return () => window.removeEventListener("beforeunload", flushQueuePersist);
  }, [flushQueuePersist]);

  const seededRef = useRef(false);
  const resolveMetadataRef = useRef(resolveMetadataForItems);
  resolveMetadataRef.current = resolveMetadataForItems;
  useEffect(() => {
    const ownerReady = accountScopeReady && (!expectedOwnerId || expectedOwnerId === ownerId);
    if (seededRef.current || !initialIds?.length || !ownerReady) return;
    seededRef.current = true;
    const existing = new Set(itemsRef.current.map((item) => item.id));
    const missing = initialIds.filter((id) => !existing.has(id));
    if (!missing.length) return;
    const created = createBulkItems(missing, globalPreset);
    const archived = applyDownloadArchiveSkips(created, readDownloadArchive(ownerId));
    const seeded = archived.items;
    mutate((prev) => [...prev, ...seeded]);
    if (archived.newlySkipped) {
      toast.info(`${archived.newlySkipped} linked item(s) were already downloaded in this browser and are marked skipped.`);
    }
    void resolveMetadataRef.current(seeded);
  }, [initialIds, globalPreset, mutate, accountScopeReady, expectedOwnerId, ownerId]);

  // Home unmounts this tab on a mode switch; the workers close over refs that
  // outlive the component, so end the run or they keep saving files with no UI.
  useEffect(
    () => () => {
      runRef.current++;
      isProcessingRef.current = false;
      abortControllerRef.current?.abort();
      flushQueuePersist();
    },
    [flushQueuePersist],
  );

  const startQueue = async () => {
    setDrainingAfterCurrent(false);
    await startBulkQueue({
      isProcessing,
      setIsProcessing,
      setIsPaused,
      isProcessingRef,
      isPausedRef,
      abortControllerRef,
      runRef,
      itemsRef,
      queueOptions,
      mutate,
      processItem: (item, scope) => processBulkItem({
        item,
        scope,
        signedIn,
        signal: abortControllerRef.current?.signal,
        outputTemplate,
        mutate,
      }),
      processTranscriptItems: (transcriptItems, scope) => processBulkTranscriptItems({
        items: transcriptItems,
        scope,
        signal: abortControllerRef.current?.signal,
        mutate,
        cookies: cookiesForDownload(signedIn),
        outputTemplate,
        maxRetries: queueOptions.maxRetries,
        retryBaseDelayMs: queueOptions.retryBaseDelayMs,
      }),
    });
  };

  const pauseQueue = () => {
    setIsPaused(true);
    setDrainingAfterCurrent(false);
    setIsProcessing(false);
    // Land the stop in the running workers now rather than a render later.
    isPausedRef.current = true;
    isProcessingRef.current = false;
    abortControllerRef.current?.abort();
    toast.info("Batch download queue paused.");
  };

  const pauseAfterCurrent = () => {
    setIsPaused(true);
    setDrainingAfterCurrent(true);
    // Do NOT abort active transfers — let in-flight download finish, then halt workers.
    isPausedRef.current = true;
    toast.info("Will pause gracefully after current file finishes.");
  };

  const retryFailedWithFallback = () => {
    let downgraded = 0;
    mutate((prev) =>
      prev.map((i) => {
        if (i.status !== "failed") return i;
        const nextPreset = fallbackBulkPreset(i.preset);
        if (nextPreset !== i.preset) downgraded += 1;
        return {
          ...i,
          preset: nextPreset,
          status: "ready",
          error: null,
          selectedItag: null,
          selectedAudioItag: null,
        };
      }),
    );
    toast.info(downgraded > 0 ? `Retrying failed items (${downgraded} stepped down a preset).` : "Retrying failed items.");
    void startQueue();
  };

  const dedupeQueue = () => {
    const res = dedupeBulkItems(itemsRef.current, { dropSkipped: false });
    if (res.removedCount === 0) {
      toast.info("No duplicate video IDs found in queue.");
      return;
    }
    mutate(() => res.items);
    toast.success(`Removed ${res.removedCount} duplicate queue item${res.removedCount === 1 ? "" : "s"}.`);
  };

  const renameItemFilename = (id: string, customFilename: string | null) => {
    mutate((prev) => prev.map((item) => (item.id === id ? { ...item, customFilename } : item)));
  };

  const loadSnapshotIds = (videoIds: string[], preset: BulkQualityPreset) => {
    const existing = new Set(itemsRef.current.map((i) => i.id));
    const missing = videoIds.filter((id) => !existing.has(id));
    if (!missing.length) {
      toast.info("All videos from that snapshot are already in the queue.");
      return;
    }
    const created = createBulkItems(missing, preset);
    mutate((prev) => [...prev, ...created]);
    toast.success(`Loaded ${created.length} video(s) from snapshot.`);
    void resolveMetadataRef.current(created);
  };

  const downloadPowerShell = () => {
    if (!items.length) return;
    downloadTextFile(exportPowerShellBatchScript(items), "velo-queue.ps1", "text/plain;charset=utf-8");
    setShowExportMenu(false);
    toast.success("Saved velo-queue.ps1");
  };

  const copyShareBatchLink = async () => {
    if (!items.length) return;
    const origin = typeof window !== "undefined" ? window.location.origin : "https://velo.app";
    await copyExport(buildShareableBatchLink(origin, items), "Shareable Velo batch link copied!");
  };

  const clearQueue = () => {
    if (isProcessing) {
      abortControllerRef.current?.abort();
    }
    mutate(() => []);
    setIsProcessing(false);
    setIsPaused(false);
    isProcessingRef.current = false;
    isPausedRef.current = false;
    toast.info("Queue cleared.");
  };

  const retryFailed = () => {
    mutate((prev) =>
      prev.map((i) => (i.status === "failed" ? { ...i, status: "ready", error: null } : i)),
    );
    void startQueue();
  };

  const removeItem = (id: string) => {
    mutate((prev) => prev.filter((i) => i.id !== id));
  };

  const redownloadItem = (id: string) => {
    mutate((prev) =>
      prev.map((item) =>
        item.id === id && item.skipReason === "archive"
          ? {
              ...item,
              status: "ready",
              progress: 0,
              error: null,
              skipReason: null,
              forceRedownload: true,
            }
          : item,
      ),
    );
    toast.info("Marked for redownload. Start the queue when ready.");
  };

  const lastSelectionIndexRef = useRef<number | null>(null);

  const selectAllItems = (selected: boolean) => {
    mutate((prev) => prev.map((item) => ({ ...item, selected })));
  };

  const toggleItemSelected = (id: string, index: number, shiftKey: boolean) => {
    const plan = planBulkSelectionToggle(itemsRef.current, id, index, shiftKey, lastSelectionIndexRef.current);
    if (!plan) return;
    const indexes = new Set(plan.indexes);
    mutate((prev) => prev.map((item, itemIndex) =>
      indexes.has(itemIndex) && item.status !== "downloading" ? { ...item, selected: plan.selected } : item,
    ));
    lastSelectionIndexRef.current = index;
  };

  const changeItemPreset = (id: string, preset: BulkQualityPreset) => {
    mutate((prev) =>
      prev.map((item) => {
        if (item.id !== id || item.preset === preset || item.status === "downloading" || item.status === "completed") {
          return item;
        }
        return {
          ...item,
          preset,
          status: item.status === "failed" || item.status === "skipped" ? "ready" : item.status,
          progress: 0,
          error: null,
          skipReason: null,
          forceRedownload: false,
          selectedItag: null,
          selectedAudioItag: null,
        };
      }),
    );
  };

  const pasteSampleBatch = () => {
    setInputText(SAMPLE_BATCH.join("\n"));
  };

  // A denied clipboard write (framed preview, Firefox/Safari without a fresh
  // gesture) rejects; without the catch it was an unhandled rejection and the
  // export menu stayed open with no feedback.
  const copyExport = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(done);
    } catch {
      toast.error("Couldn’t copy to clipboard.");
    } finally {
      setShowExportMenu(false);
    }
  };

  const copyScript = async () => {
    if (!items.length) return;
    await copyExport(exportYtdlpBatchScript(items), "yt-dlp batch shell script copied to clipboard!");
  };

  const copyUrlList = async () => {
    if (!items.length) return;
    await copyExport(exportUrlList(items), "Clean URL list copied to clipboard!");
  };

  const copyJson = async () => {
    if (!items.length) return;
    await copyExport(exportBatchJson(items), "Queue metadata JSON copied to clipboard!");
  };

  const downloadM3u8 = () => {
    if (!items.length) return;
    downloadTextFile(exportM3u8Playlist(items), "velo-queue.m3u8", "audio/x-mpegurl;charset=utf-8");
    setShowExportMenu(false);
    toast.success("Saved velo-queue.m3u8");
  };

  const downloadCsv = () => {
    if (!items.length) return;
    downloadTextFile(exportQueueCsv(items), "velo-queue.csv", "text/csv;charset=utf-8");
    setShowExportMenu(false);
    toast.success("Saved velo-queue.csv");
  };

  const clearCompleted = () => {
    mutate((prev) => prev.filter((i) => i.status !== "completed"));
    toast.info("Cleared completed items from queue.");
  };

  const removeFailed = () => {
    mutate((prev) => prev.filter((i) => i.status !== "failed"));
    toast.info("Removed failed items from queue.");
  };

  const invertSelection = () => {
    mutate((prev) =>
      prev.map((item) =>
        item.status === "downloading" ? item : { ...item, selected: item.selected === false },
      ),
    );
  };

  const selectRange = (expr: string) => {
    const indices = parseRangeExpression(expr, itemsRef.current.length);
    if (!indices.length) {
      toast.error("No items matched that range (try e.g. 1-5, 8, odd, even).");
      return;
    }
    const set = new Set(indices);
    mutate((prev) =>
      prev.map((item, idx) => (item.status === "downloading" ? item : { ...item, selected: set.has(idx) })),
    );
    toast.success(`Selected ${indices.length} item${indices.length === 1 ? "" : "s"}.`);
  };

  const applyPresetToSelected = (preset: BulkQualityPreset) => {
    mutate((prev) =>
      prev.map((item) => {
        if (item.selected === false || item.status === "downloading" || item.status === "completed") {
          return item;
        }
        return {
          ...item,
          preset,
          status: item.status === "failed" || item.status === "skipped" ? "ready" : item.status,
          progress: 0,
          error: null,
          skipReason: null,
          selectedItag: null,
          selectedAudioItag: null,
        };
      }),
    );
    toast.success(`Applied ${preset.toUpperCase()} preset to selected items.`);
  };

  const moveItem = (id: string, direction: "up" | "down") => {
    mutate((prev) => moveBulkItem(prev, id, direction));
  };

  const importFromFile = (file: File) => {
    void file.text().then((text) => {
      setInputText(text);
      toast.success(`Loaded ${file.name} into paste box — click "Add to Queue".`);
    });
  };

  return (
    <BulkView
      ownerId={ownerId}
      inputText={inputText}
      setInputText={setInputText}
      showOptions={showOptions}
      setShowOptions={setShowOptions}
      globalPreset={globalPreset}
      setGlobalPreset={setGlobalPreset}
      mutate={mutate}
      queueOptions={queueOptions}
      setQueueOptions={setQueueOptions}
      outputTemplate={outputTemplate}
      setOutputTemplate={setOutputTemplate}
      expandPlaylists={expandPlaylists}
      setExpandPlaylists={setExpandPlaylists}
      playlistLimit={playlistLimit}
      setPlaylistLimit={setPlaylistLimit}
      extracted={extracted}
      handleLoadLinks={() => void handleLoadLinks()}
      pasteSampleBatch={pasteSampleBatch}
      importFromFile={importFromFile}
      items={items}
      stats={stats}
      isProcessing={isProcessing}
      drainingAfterCurrent={drainingAfterCurrent}
      startQueue={() => void startQueue()}
      pauseQueue={pauseQueue}
      pauseAfterCurrent={pauseAfterCurrent}
      retryFailed={retryFailed}
      retryFailedWithFallback={retryFailedWithFallback}
      dedupeQueue={dedupeQueue}
      clearQueue={clearQueue}
      clearCompleted={clearCompleted}
      removeFailed={removeFailed}
      showExportMenu={showExportMenu}
      setShowExportMenu={setShowExportMenu}
      copyScript={() => void copyScript()}
      downloadPowerShell={downloadPowerShell}
      copyShareBatchLink={() => void copyShareBatchLink()}
      copyUrlList={() => void copyUrlList()}
      copyJson={() => void copyJson()}
      downloadM3u8={downloadM3u8}
      downloadCsv={downloadCsv}
      onSelectSingleVideo={onSelectSingleVideo}
      removeItem={removeItem}
      redownloadItem={redownloadItem}
      changeItemPreset={changeItemPreset}
      renameItemFilename={renameItemFilename}
      loadSnapshotIds={loadSnapshotIds}
      applyPresetToSelected={applyPresetToSelected}
      toggleItemSelected={toggleItemSelected}
      selectAllItems={selectAllItems}
      invertSelection={invertSelection}
      selectRange={selectRange}
      moveItem={moveItem}
    />
  );
}
