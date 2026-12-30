import { externalLink, type PublicMedia } from "@/lib/public-media";
import { resolvePublic } from "@/lib/public-media-client";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MODE_TABS, type ViewMode } from "@/lib/view-mode";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { LazyCookieImport } from "@/components/cookie-import-loader";
import { HomeLayout } from "@/components/home-layout";
import { HomeModes, HomeTools } from "@/components/home-modes";
import { HomeSingle, type FallbackPrompt } from "@/components/home-single";
import { parseVideoId, pickBestPreset, type ResolvedVideo, type VideoPreset } from "@/lib/youtube";
import { type DownloadProgress } from "@/lib/download-client";
import { accountOwnerId, useHistoryHydrated, useHistoryStore, type HistoryItem } from "@/lib/history-store";
import { useAccountScope } from "@/lib/use-account-scope";
import { anyBehind } from "@/lib/tool-versions";
import { useToolsBadge } from "@/lib/use-tools-badge";
import { useKeyboardShortcuts } from "@/lib/use-keyboard-shortcuts";
import { mapExtensionPreset, readDraftUrl, useDraftUrl, writeDraftUrl, type ResultsView } from "@/lib/home-draft";
import { type HomeSave, isCommitting, lookupVideo, redownloadHistoryItem, runHomeDownload, watchFromVideo } from "@/lib/home-actions";
import { parseTimestampParam, parseUrlTimestamp } from "@/lib/url-tools";
import { useEffectAction } from "@/lib/use-effect-action";
import { toast } from "@/lib/lazy-toast";
import { deepLinkFromSearchParams } from "@/lib/share-target";
import {
  archiveOptionsForPresetKind,
  defaultArchivePostprocessOptions,
  normalizeArchivePostprocess,
  type ArchivePostprocessOptions,
} from "@/lib/archive-postprocess";
import { audioTracksFromFormats, trackSelectionForDownload } from "@/lib/audio-tracks";
import { pickSmartPreset, usePreferencesStore } from "@/lib/preferences-store";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  const { user, isPending } = useCurrentUserState();
  useAccountScope(user?.id, isPending);
  const opened = useRef(false);
  const [sessionReveal, setSessionReveal] = useState(0);
  const hydratedOwner = useHistoryStore((s) => s.ownerId);
  const owner = isPending ? "pending" : accountOwnerId(user?.id);
  // Remount all personal panels and their local state on owner changes. Only
  // the first resolved session may consume the original navigation.
  return (
    <div className="relative isolate min-h-dvh pb-[env(safe-area-inset-bottom)]">
      <HomeWorkspace key={owner} owner={owner} signedIn={Boolean(user)}
        isPending={isPending || hydratedOwner !== owner} opened={opened}
        revealSession={() => setSessionReveal((n) => n + 1)} />
      <section id="session" aria-label="YouTube session" tabIndex={-1}
        className="mx-auto max-w-3xl scroll-mt-3 px-4 pb-20 sm:px-6">
        <LazyCookieImport revealSignal={sessionReveal} />
      </section>
    </div>
  );
}

function HomeWorkspace({ owner, signedIn, isPending, opened, revealSession }: {
  owner: string;
  signedIn: boolean;
  isPending: boolean;
  opened: { current: boolean };
  revealSession: () => void;
}) {
  const [video, setVideo] = useState<ResolvedVideo | null>(null);
  const [results, setResults] = useState<ResultsView | null>(null);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [archiveOptions, setArchiveOptions] = useState<ArchivePostprocessOptions>(() => defaultArchivePostprocessOptions());
  const [audioTrackKey, setAudioTrackKey] = useState<string | null>(null);
  const [external, setExternal] = useState<PublicMedia | null>(null);
  const externalRequest = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [clipStart, setClipStart] = useState<number | null>(null);
  const deferredSingle = useRef<{ url: string; params: URLSearchParams } | null>(null);
  const watchRequests = useRef(new Map<string, AbortController>());
  const [viewMode, setViewMode] = useState<ViewMode>("single");
  const { toolsBehind, setToolsBehind } = useToolsBadge(signedIn);
  const modeTabs = signedIn ? MODE_TABS : MODE_TABS.filter((tab) => tab.mode !== "tools");
  const activeMode: ViewMode = viewMode === "tools" && !signedIn ? "single" : viewMode;
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const publicQueue = useState<string[]>([]);
  const [batches, setBatches] = useState<Array<{ id: number; ids: string[] }>>([]);
  const nextBatchId = useRef(0);
  const batch = batches[0];

  function enqueue(ids: string[]) {
    const request = { id: ++nextBatchId.current, ids };
    setBatches((pending) => [...pending, request]);
  }

  function onEnqueued(id: number, accepted: number) {
    if (!mounted.current || batch?.id !== id) return;
    setBatches((pending) => pending.filter((request) => request.id !== id));
    toast.info(`Added ${accepted} of ${batch.ids.length} to the queue.`);
  }
  const initialNavigation = useRef(!opened.current);
  const autoTarget = useRef<ResolvedVideo | null>(null);
  const modeRef = useRef<ViewMode>("single");
  const preferredLangRef = useRef<string | null>(null);
  const requestRef = useRef(0);
  const abortRef = useRef<HomeSave | null>(null);
  const mounted = useRef(false);
  const urlRef = useRef("");
  const statusRef = useRef(status);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  statusRef.current = status;

  useLayoutEffect(() => {
    const requests = requestRef;
    const watches = watchRequests.current;
    mounted.current = true;
    useDraftUrl.setState({ url: "" });
    return () => {
      mounted.current = false;
      externalRequest.current?.abort();
      ++requests.current;
      autoTarget.current = null;
      const previous = abortRef.current;
      abortRef.current = null;
      previous?.abort();
      for (const request of watches.values()) request.abort();
      watches.clear();
    };
  }, []);

  function switchMode(mode: ViewMode) {
    if (mode === "single" && deferredSingle.current) {
      // Transcript Studio owns its initial lookup. Only resolve Single if opened.
      const { url, params } = deferredSingle.current;
      deferredSingle.current = null;
      void lookup(url, params);
    }
    modeRef.current = mode;
    if (mode !== "single") autoTarget.current = null;
    setViewMode(mode);
  }

  const openWorkspace = useEffectAction(() => {
    if (initialNavigation.current) {
      const firstOpen = !opened.current;
      opened.current = true;
      const params = new URLSearchParams(window.location.search);
      const media = new URLSearchParams(window.location.hash.slice(1)).get("media");
      if (media && firstOpen) {
        window.history.replaceState(window.history.state, "", location.pathname + location.search);
        if (externalLink(media) || parseVideoId(media)) void lookup(media);
        return;
      }
      const tab = params.get("tab");
      const batchParam = params.get("batch");
      if (tab === "bulk" || tab === "transcript" || tab === "watch" || tab === "tools") {
        switchMode(tab);
      } else if (batchParam) {
        switchMode("bulk");
      }
      if (firstOpen && batchParam) {
        const ids = batchParam
          .split(",")
          .map((part) => parseVideoId(part.trim()))
          .filter((id): id is string => Boolean(id));
        if (ids.length) enqueue(ids);
      }
      if (params.get("cookie_sync") === "1") {
        revealSession();
      }
      const deepLink = deepLinkFromSearchParams(params);
      if (deepLink) {
        if (tab === "transcript") {
          updateUrl(deepLink);
          preferredLangRef.current = params.get("lang");
          // A later manual switch can recover format and timing, never an automatic save.
          params.delete("auto");
          deferredSingle.current = { url: deepLink, params };
        } else {
          void lookup(deepLink, params);
        }
        return;
      }
    }
    const saved = readDraftUrl(owner);
    if (saved) updateUrl(saved);
  });

  useEffect(() => {
    if (!isPending) openWorkspace();
  }, [owner, isPending, openWorkspace]);

  function updateUrl(next: string) {
    if (!mounted.current || isPending) return;
    urlRef.current = next;
    useDraftUrl.setState({ url: next });
    writeDraftUrl(externalLink(next) ? "" : next, owner);
  }

  const hydrated = useHistoryHydrated();
  const record = useHistoryStore((s) => s.record);
  const rememberPreset = useHistoryStore((s) => s.rememberPreset);

  const selected = useMemo(() => {
    if (!video) return null;
    return video.presets.find((p) => p.id === presetId) ?? pickBestPreset(video.presets) ?? video.presets[0] ?? null;
  }, [video, presetId]);

  const effectiveArchiveOptions = useMemo(() => {
    const normalized = normalizeArchivePostprocess(archiveOptions);
    return archiveOptionsForPresetKind(normalized, selected?.kind ?? "av");
  }, [archiveOptions, selected?.kind]);

  const audioTracks = useMemo(() => audioTracksFromFormats(video?.formats ?? []), [video]);
  const selectedAudioTrack = useMemo(() => {
    if (!audioTracks.length) return null;
    return (
      audioTracks.find((track) => track.key === audioTrackKey) ??
      audioTracks.find((track) => track.role === "original") ??
      audioTracks[0] ??
      null
    );
  }, [audioTracks, audioTrackKey]);

  const startAutoDownload = useEffectAction(runDownload);
  useEffect(() => {
    if (!autoTarget.current) return;
    const target = autoTarget.current;
    autoTarget.current = null;
    if (target === video && selected && !downloading && !isPending && modeRef.current === "single") {
      startAutoDownload(target, selected);
    }
  }, [video, selected, downloading, isPending, startAutoDownload]);

  function clearLookup() {
    externalRequest.current?.abort();
    externalRequest.current = null;
    setExternal(null);
    ++requestRef.current;
    deferredSingle.current = null;
    autoTarget.current = null;
    preferredLangRef.current = null;
    setStatus("idle");
    setFallbackPrompt(null);
  }

  function cancelSave() {
    const run = abortRef.current;
    if (!run || isCommitting(run)) return;
    abortRef.current = null;
    run.abort();
    setProgress({ label: "Save cancelled", percent: 0, terminal: "cancelled" });
    setDownloading(false);
  }

  useKeyboardShortcuts({
    onFocusSearch: () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    },
    onDownload: () => {
      if (modeRef.current !== "single" || activeMode !== "single" || isPending || shortcutsOpen ||
          status !== "idle" || downloading || abortRef.current || !video || !selected) return;
      // The panel may still be loading or showing a different subtab.
      const button = document.querySelector<HTMLButtonElement>("[data-primary-save]");
      if (button?.getClientRects().length && !button.disabled) button.click();
    },
    onSelectTab: (tab) => {
      if (modeRef.current !== "single" || activeMode !== "single" || isPending || !video || shortcutsOpen) return;
      const button = document.querySelector<HTMLButtonElement>(`[data-video-tab="${tab}"]`);
      if (button?.getClientRects().length) {
        button.click();
        button.focus();
      }
    },
    onSwitchMode: switchMode,
    onToggleHelp: () => setShortcutsOpen((open) => !open),
    onClear: () => {
      if (shortcutsOpen) {
        setShortcutsOpen(false);
        return;
      }
      clearLookup();
      if (video || results || external) {
        setVideo(null);
        setResults(null);
        setError(null);
        setStatus("idle");
      } else {
        updateUrl("");
      }
    },
  });

  function applyVideo(result: ResolvedVideo, preferredItag?: number, wanted?: string | null, start: number | null = null) {
    setVideo(result);
    setClipStart(start);
    const prefs = usePreferencesStore.getState();
    const baseArchive = defaultArchivePostprocessOptions(result.captions);
    setArchiveOptions({
      ...baseArchive,
      embedMetadata: prefs.defaultEmbedMetadata || baseArchive.embedMetadata,
      embedChapters: prefs.defaultEmbedChapters || baseArchive.embedChapters,
      embedThumbnail: prefs.defaultEmbedThumbnail || baseArchive.embedThumbnail,
      removeSponsorblock: prefs.defaultRemoveSponsorblock || baseArchive.removeSponsorblock,
    });
    setAudioTrackKey(null);
    const preferred =
      (preferredItag != null
        ? result.presets.find((p) => p.itag === preferredItag) ??
          result.presets.find((p) => p.audioItag === preferredItag)
        : undefined) ??
      (wanted === "audio" ? result.presets.find((p) => p.kind === "audio") : undefined) ??
      (wanted ? result.presets.find((p) => p.id === wanted) : undefined) ??
      pickSmartPreset(result.presets, prefs) ??
      pickBestPreset(result.presets);
    setPresetId(preferred?.id ?? null);
    setProgress(null);
  }

  async function lookup(raw?: string, navigation?: URLSearchParams) {
    if (!mounted.current || isPending) return;
    clearLookup();
    const input = (raw ?? urlRef.current).trim();
    const link = externalLink(input);
    if (link) {
      const controller = new AbortController();
      externalRequest.current = controller;
      updateUrl(link);
      setResults(null);
      setVideo(null);
      setError(null);
      setStatus("loading");
      try {
        const media = await resolvePublic(link, controller.signal);
        if (controller.signal.aborted) return;
        setExternal(media);
        setStatus("idle");
      } catch (e) {
        if (controller.signal.aborted) return;
        setStatus("error");
        setError(e instanceof Error ? e.message : "Couldn’t fetch this video.");
      }
      return;
    }
    const requestedId = parseVideoId(input);
    const start = parseUrlTimestamp(input) ?? parseTimestampParam(navigation?.get("t") ?? navigation?.get("start"));
    const wanted = navigation?.get("preset") || (navigation?.get("tab") === "audio" ? "audio" : null);
    preferredLangRef.current = navigation?.get("lang") ?? null;
    await lookupVideo({
      raw,
      signedIn,
      urlRef,
      statusRef,
      requestRef,
      video,
      results,
      updateUrl,
      applyVideo: (result) => {
        const matched = requestedId === result.id && urlRef.current === input;
        if (matched && navigation?.get("auto") === "1" && modeRef.current === "single") {
          autoTarget.current = result;
        }
        applyVideo(result, undefined, matched && wanted ? mapExtensionPreset(wanted) : null, matched ? start : null);
      },
      setStatus,
      setError,
      setResults,
      setVideo,
    });
  }

  const [fallbackPrompt, setFallbackPrompt] = useState<FallbackPrompt | null>(null);
  const visibleFallback = !isPending && fallbackPrompt?.scope.owner === owner
    && !fallbackPrompt.scope.signal.aborted ? fallbackPrompt : null;

  async function runDownload(
    target: ResolvedVideo,
    preset: VideoPreset,
    usedFallback = false,
    pending?: Parameters<typeof runHomeDownload>[0]["pending"],
    clip?: Parameters<typeof runHomeDownload>[0]["clip"],
    postprocess: ArchivePostprocessOptions = effectiveArchiveOptions,
    audioTrack = selectedAudioTrack ? trackSelectionForDownload(selectedAudioTrack) : null,
  ) {
    await runHomeDownload({
      target,
      preset,
      usedFallback,
      clip,
      postprocess,
      audioTrack,
      pending,
      isPending,
      signedIn,
      abortRef,
      rememberPreset,
      record,
      setDownloading,
      setFallbackPrompt,
      setProgress,
    });
  }

  function openSingle(url: string) {
    deferredSingle.current = null;
    switchMode("single");
    void lookup(url);
  }

  async function watchChannel(url: string, author?: string) {
    if (isPending || !mounted.current) return;
    if (watchRequests.current.has(url)) return;
    const request = new AbortController();
    watchRequests.current.set(url, request);
    try {
      await watchFromVideo(url, author, signedIn, request.signal);
    } catch (err) {
      if (!request.signal.aborted) toast.error(err instanceof Error ? err.message : "Couldn’t watch this channel.");
    } finally {
      watchRequests.current.delete(url);
    }
  }

  async function redownloadHistory(item: HistoryItem) {
    if (isPending) return;
    clearLookup();
    await redownloadHistoryItem({
      item,
      requestRef,
      signedIn,
      abortRef,
      updateUrl,
      applyVideo,
      runDownload,
      setDownloading,
      setProgress,
    });
  }

  const reviewSession = () => {
    revealSession();
    const session = document.getElementById("session");
    const reducedMotion = document.documentElement.dataset.motion === "reduced" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    session?.focus({ preventScroll: true });
    session?.scrollIntoView({ behavior: reducedMotion ? "instant" : "smooth", block: "start" });
  };

  const queueIdsIntoBulk = (videoIds: string[]) => {
    if (!mounted.current || isPending) return;
    const clean = videoIds.filter(Boolean);
    if (!clean.length) return;
    enqueue(clean);
    switchMode("bulk");
  };

  const openInTranscript = (videoUrl: string) => {
    clearLookup();
    updateUrl(videoUrl);
    switchMode("transcript");
  };

  return (
    <HomeLayout
      hasContent={Boolean(video || results || external)}
      downloading={downloading}
      hydrated={hydrated}
      isPending={isPending}
      signedIn={signedIn}
      activeMode={activeMode}
      modeTabs={modeTabs}
      toolsBehind={toolsBehind}
      shortcutsOpen={shortcutsOpen}
      onOpenShortcuts={() => setShortcutsOpen(true)}
      onCloseShortcuts={() => setShortcutsOpen(false)}
      searchInputRef={searchInputRef}
      onOpenHistory={(item) => openSingle(item.url)}
      onRedownloadHistory={(item) => void redownloadHistory(item)}
      onQueueIds={queueIdsIntoBulk}
      onDropSingleUrl={openSingle}
      onMode={switchMode}
      onReviewSession={reviewSession}
      onCancelSave={cancelSave}
    >
      {signedIn && !isPending ? (
        <HomeTools
          visible={activeMode === "tools"}
          owner={owner}
          onStatus={(check) => setToolsBehind(anyBehind(check.rows))}
        />
      ) : null}
      {isPending ? (
        <div className="panel mt-8 h-20 animate-pulse" role="status" aria-label="Loading workspace" />
      ) : activeMode === "tools" ? null : activeMode !== "single" ? (
        <HomeModes
          publicQueue={publicQueue}
          mode={activeMode}
          url={externalLink(urlRef.current) ? "" : useDraftUrl.getState().url}
          preferredLang={preferredLangRef.current}
          batch={batch}
          onEnqueued={onEnqueued}
          signedIn={signedIn}
          accountScopeReady={!isPending}
          expectedOwnerId={owner}
          onOpenVideo={(url) => {
            const deferred = deferredSingle.current;
            const id = parseVideoId(url);
            if (activeMode === "transcript" && id && deferred && parseVideoId(deferred.url) === id) {
              switchMode("single");
            } else {
              openSingle(url);
            }
          }}
          onQueueIds={queueIdsIntoBulk}
        />
      ) : (
        <HomeSingle
          external={external}
          urlRef={urlRef}
          searchInputRef={searchInputRef}
          status={status}
          error={error}
          isPending={isPending}
          signedIn={signedIn}
          video={video}
          selected={selected}
          downloading={downloading}
          progress={progress}
          initialClipStart={clipStart}
          onWatchChannel={watchChannel}
          results={results}
          fallbackPrompt={visibleFallback}
          archiveOptions={archiveOptions}
          onArchiveOptions={setArchiveOptions}
          audioTracks={audioTracks}
          audioTrackKey={audioTrackKey ?? selectedAudioTrack?.key ?? null}
          onAudioTrackKey={setAudioTrackKey}
          onUrl={(next) => {
            if (next !== urlRef.current) clearLookup();
            updateUrl(next);
          }}
          onLookup={(raw) => void lookup(raw)}
          onReviewSession={reviewSession}
          onClearError={() => {
            clearLookup();
            setError(null);
            updateUrl("");
          }}
          onDownload={(target, preset, usedFallback, postprocess, track) =>
            void runDownload(target, preset, usedFallback, undefined, undefined, postprocess, track)}
          onDownloadClip={(target, preset, range) => void runDownload(target, preset, false, undefined, range)}
          onSelectPreset={setPresetId}
          onResetVideo={() => {
            clearLookup();
            setVideo(null);
            setProgress(null);
          }}
          onFallback={setFallbackPrompt}
          onQueueIds={queueIdsIntoBulk}
          onOpenTranscript={openInTranscript}
        />
      )}
    </HomeLayout>
  );
}
