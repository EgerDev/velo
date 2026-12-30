import { PublicQueue, type QueueState } from "./public-queue";
import { externalLink, splitMediaLinks } from "@/lib/public-media";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/lazy-toast";
import {
  calculateQueueStats,
  createBulkItems,
  withBulkPreset,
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
import { startBulkQueue } from "@/lib/bulk-queue-run";
import { loadBulkLinks, resolveBulkMetadata, submitBulkLinks } from "@/lib/bulk-load";
import { cookiesForDownload } from "@/lib/cookie-store";
import { PLAYLIST_DEFAULT_LIMIT } from "@/lib/playlist-pagination";
import { useHistoryStore } from "@/lib/history-store";
import { readPersistedBulkQueue, writePersistedBulkQueue } from "@/lib/bulk-persistence";
import { DEFAULT_OUTPUT_TEMPLATE } from "@/lib/output-template";
import { applyDownloadArchiveSkips } from "@/lib/bulk-archive";
import { readDownloadArchive } from "@/lib/download-archive";
import {
  buildShareableBatchLink,
  BATCH_LINK_LIMIT,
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
  publicQueue: QueueState;
  onSelectSingleVideo?: (url: string) => void;
  initialIds?: string[];
  enqueueId?: number;
  onEnqueued?: (id: number, accepted: number) => void;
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

export function BulkDownloader(props: BulkDownloaderProps) {
  const ownerId = useHistoryStore((state) => state.ownerId);
  return <OwnerQueue key={ownerId} ownerId={ownerId} {...props} />;
}

function OwnerQueue({
  ownerId,
  publicQueue,
  onSelectSingleVideo,
  initialIds,
  enqueueId = 0,
  onEnqueued,
  signedIn,
  accountScopeReady = true,
  expectedOwnerId,
}: BulkDownloaderProps & { ownerId: string }) {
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
  const metadataRef = useRef(new AbortController());
  const drainControllerRef = useRef<AbortController | null>(null);
  const [persistFailed, setPersistFailed] = useState(false);
  const [restoredOwner, setRestoredOwner] = useState(false);
  const previousSettingsRef = useRef("");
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
    const saved = writePersistedBulkQueue(ownerId, {
      version: 1,
      updatedAt: Date.now(),
      items: itemsRef.current,
      ...snapshotRef.current,
    });
    setPersistFailed(!saved);
  }, [ownerId]);

  const flushQueuePersist = useCallback(() => {
    // Loading a queue is not an edit. An idle tab must never write an older
    // snapshot over a queue that another tab has since changed.
    if (!persistTimerRef.current) return;
    clearTimeout(persistTimerRef.current);
    persistTimerRef.current = null;
    writeQueueNow();
  }, [writeQueueNow]);

  const scheduleQueuePersist = useCallback(() => {
    if (persistTimerRef.current) return;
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

  const isProcessingRef = useRef(isProcessing);

  const split = useMemo(() => splitMediaLinks(inputText), [inputText]);
  const extracted = useMemo(() => extractYoutubeLinks(split.youtube), [split.youtube]);
  const [publicLinks, setPublicLinks] = publicQueue;
  const addPublic = useCallback((links: string[]) => {
    const next = [...new Set([...publicLinks, ...links])];
    if (next.length > 50) {
      toast.info("Queue up to 50 external videos at a time.");
      return -1;
    }
    if (links.length) setPublicLinks(next);
    return next.length - publicLinks.length;
  }, [publicLinks, setPublicLinks]);
  const stats = useMemo(() => calculateQueueStats(items), [items]);

  // Live browser tab-title progress & gentle Web Audio chime on batch completion
  const baseTitleRef = useRef<string | null>(null);
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (baseTitleRef.current === null) baseTitleRef.current = document.title;
    document.title = formatTabProgressTitle({
      baseTitle: baseTitleRef.current,
      active: isProcessing,
      percent: stats.totalProgress,
      completed: stats.selectedCompleted,
      total: stats.selectedOutputs,
    });
  }, [isProcessing, stats.totalProgress, stats.selectedCompleted, stats.selectedOutputs]);

  useEffect(() => {
    return () => {
      if (typeof document !== "undefined" && baseTitleRef.current) {
        document.title = baseTitleRef.current;
      }
    };
  }, []);

  const resolveMetadataForItems = async (itemsToResolve: BulkItem[]) => {
    await resolveBulkMetadata(itemsToResolve, mutate, signedIn, undefined, metadataRef.current.signal);
  };

  const loadingRef = useRef(false);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const handleLoadLinks = () => {
    if (loadingRef.current) return;
    if (split.links.length && !/^\s*[[{]/.test(inputText)) {
      if (addPublic(split.links) < 0) return;
      if (!extracted.totalUnique && !extracted.playlistIds.length && !extracted.channelInputs.length) {
        setInputText("");
        return;
      }
    }
    return submitBulkLinks(
      loadingRef, inputText, setInputText, setLoadingLinks,
      (clearSubmitted) => loadBulkLinks({
        inputText,
        items,
        signal: metadataRef.current.signal,
        currentItems: () => itemsRef.current,
        globalPreset,
        expandPlaylists,
        playlistLimit,
        signedIn,
        extracted,
        mutate,
        clearSubmitted,
      }),
    );
  };

  // An owner change remounts this queue. The old instance keeps its own
  // storage key and cancels any outstanding collection or metadata requests.
  useEffect(() => {
    if (metadataRef.current.signal.aborted) metadataRef.current = new AbortController();
    const restored = readPersistedBulkQueue(ownerId);
    const settings = {
      globalPreset: restored?.globalPreset ?? "1080p",
      expandPlaylists: restored?.expandPlaylists ?? true,
      playlistLimit: restored?.playlistLimit ?? PLAYLIST_DEFAULT_LIMIT,
      outputTemplate: restored?.outputTemplate ?? DEFAULT_OUTPUT_TEMPLATE,
      queueOptions: restored?.queueOptions ?? DEFAULT_BULK_OPTIONS,
    };
    previousSettingsRef.current = JSON.stringify(settings);
    setGlobalPreset(settings.globalPreset);
    setExpandPlaylists(settings.expandPlaylists);
    setPlaylistLimit(settings.playlistLimit);
    setOutputTemplate(settings.outputTemplate);
    setQueueOptions(settings.queueOptions);
    itemsRef.current = restored?.items ?? [];
    setItems(itemsRef.current);
    setRestoredOwner(true);
  }, [ownerId]);

  useEffect(() => {
    if (!restoredOwner) return;
    const settings = JSON.stringify(snapshotRef.current);
    if (previousSettingsRef.current === settings) return;
    previousSettingsRef.current = settings;
    scheduleQueuePersist();
  }, [restoredOwner, globalPreset, expandPlaylists, playlistLimit, outputTemplate, queueOptions, scheduleQueuePersist]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.addEventListener("beforeunload", flushQueuePersist);
    return () => window.removeEventListener("beforeunload", flushQueuePersist);
  }, [flushQueuePersist]);

  const seededRef = useRef<number | null>(null);
  const resolveMetadataRef = useRef(resolveMetadataForItems);
  resolveMetadataRef.current = resolveMetadataForItems;
  useEffect(() => {
    const ownerReady = accountScopeReady && (!expectedOwnerId || expectedOwnerId === ownerId);
    if (!restoredOwner || seededRef.current === enqueueId || !initialIds?.length || !ownerReady) return;
    seededRef.current = enqueueId;
    const existing = new Set(itemsRef.current.map((item) => item.id));
    const added = Math.max(0, addPublic(initialIds.filter(id => externalLink(id))));
    const missing = [...new Set(initialIds)].filter((id) => !externalLink(id) && !existing.has(id));
    if (!missing.length) {
      onEnqueued?.(enqueueId, added);
      return;
    }
    const created = createBulkItems(missing, globalPreset);
    const archived = applyDownloadArchiveSkips(created, readDownloadArchive(ownerId));
    const seeded = archived.items;
    mutate((prev) => [...prev, ...seeded]);
    if (archived.newlySkipped) {
      toast.info(`${archived.newlySkipped} linked item(s) were already downloaded in this browser and are marked skipped.`);
    }
    onEnqueued?.(enqueueId, seeded.length + added);
    void resolveMetadataRef.current(seeded);
  }, [addPublic, restoredOwner, initialIds, enqueueId, onEnqueued, globalPreset, mutate, accountScopeReady, expectedOwnerId, ownerId]);

  // Home unmounts this tab on a mode switch; the workers close over refs that
  // outlive the component, so end the run or they keep saving files with no UI.
  useEffect(
    () => () => {
      metadataRef.current.abort();
      runRef.current++;
      isProcessingRef.current = false;
      abortControllerRef.current?.abort();
      flushQueuePersist();
    },
    [flushQueuePersist],
  );

  const startQueue = async () => {
    setDrainingAfterCurrent(false);
    const result = await startBulkQueue({
      isProcessing,
      setIsProcessing,
      setIsPaused,
      isProcessingRef,
      isPausedRef,
      abortControllerRef,
      drainControllerRef,
      runRef,
      itemsRef,
      queueOptions,
      mutate,
      processItem: (item, scope, context) => processBulkItem({
        item,
        scope,
        signedIn,
        signal: context.signal,
        outputTemplate,
        sanitizationMode: queueOptions.sanitizationMode,
        mutate: context.mutate,
      }),
      processTranscriptItems: async (transcriptItems, scope, context) => {
        const { processBulkTranscriptItems } = await import("@/lib/transcript-batch");
        await processBulkTranscriptItems({
          items: transcriptItems,
          scope,
          ...context,
          cookies: cookiesForDownload(signedIn),
          outputTemplate,
          sanitizationMode: queueOptions.sanitizationMode,
          maxRetries: queueOptions.maxRetries,
          retryBaseDelayMs: queueOptions.retryBaseDelayMs,
        });
      },
    });
    if (result?.completed && !result.pending && usePreferencesStore.getState().completionSound) {
      playCompletionChime(result.failed ? "error" : "success");
    }
  };

  const pauseQueue = () => {
    setIsPaused(true);
    setDrainingAfterCurrent(false);
    // Stop network work immediately, then keep Resume locked until all
    // writers settle. A browser close in progress cannot be rolled back.
    isPausedRef.current = true;
    abortControllerRef.current?.abort();
    toast.info("Pausing the queue. Any final file writes will finish first.");
  };

  const pauseAfterCurrent = () => {
    setIsPaused(true);
    setDrainingAfterCurrent(true);
    // Do NOT abort active transfers — let in-flight download finish, then halt workers.
    isPausedRef.current = true;
    drainControllerRef.current?.abort();
    toast.info("Will pause gracefully after current file finishes.");
  };

  const retryFailedWithFallback = () => {
    let downgraded = 0;
    mutate((prev) =>
      prev.map((i) => {
        if (i.status !== "failed" || i.selected === false) return i;
        const nextPreset = fallbackBulkPreset(i.preset);
        if (nextPreset !== i.preset) downgraded += 1;
        return {
          ...withBulkPreset(i, nextPreset),
          status: "ready",
          error: null,
          retryCount: 0,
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
    if (!stats.selected) return;
    const summary = stats.selected > BATCH_LINK_LIMIT
      ? `Copied the first ${BATCH_LINK_LIMIT} of ${stats.selected} selected videos. Export JSON for the full queue.`
      : `Copied a link with ${stats.selected} selected video(s).`;
    await copyExport(buildShareableBatchLink(origin, items), summary);
  };

  const clearQueue = () => {
    runRef.current++;
    metadataRef.current.abort();
    metadataRef.current = new AbortController();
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
      prev.map((i) => (i.status === "failed" && i.selected !== false ? { ...i, status: "ready", error: null, retryCount: 0 } : i)),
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

  const selectAllItems = (selected: boolean) => {
    mutate((prev) => prev.map((item) => ({ ...item, selected })));
  };

  const toggleItemSelected = (ids: Set<string>, selected: boolean) => {
    mutate((prev) => prev.map((item) =>
      ids.has(item.id) && item.status !== "downloading" ? { ...item, selected } : item,
    ));
  };

  const changeItemPreset = (id: string, preset: BulkQualityPreset) => {
    mutate((prev) => prev.map((item) => item.id === id ? withBulkPreset(item, preset) : item));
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
    mutate((prev) => prev.map((item) => item.selected === false ? item : withBulkPreset(item, preset)));
    toast.success(`Applied ${preset.toUpperCase()} preset to selected items.`);
  };

  const moveItem = (id: string, direction: "up" | "down") => {
    mutate((prev) => moveBulkItem(prev, id, direction));
  };

  const importFromFile = (file: File) => {
    const { signal } = metadataRef.current;
    void file.text().then((text) => {
      if (signal.aborted) return;
      setInputText(text);
      toast.success(`Loaded ${file.name} into paste box — click "Add to Queue".`);
    });
  };

  return (
    <BulkView
      ownerId={ownerId}
      persistFailed={persistFailed}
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
      publicQueue={<PublicQueue queue={publicQueue} open={onSelectSingleVideo} />}
      extracted={{ ...extracted, totalUnique: extracted.totalUnique + split.links.length }}
      loadingLinks={loadingLinks}
      handleLoadLinks={() => void handleLoadLinks()}
      pasteSampleBatch={pasteSampleBatch}
      importFromFile={importFromFile}
      items={items}
      stats={stats}
      isProcessing={isProcessing}
      pausing={isPaused && !drainingAfterCurrent}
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
