import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ViewMode } from "@/lib/view-mode";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { HomeLayout } from "@/components/home-layout";
import { HomeModes } from "@/components/home-modes";
import { HomeSingle, type FallbackPrompt } from "@/components/home-single";
import { parseVideoId, pickBestPreset, type ResolvedVideo, type VideoPreset } from "@/lib/youtube";
import { type DownloadProgress, type OfferedFile } from "@/lib/download-client";
import { accountOwnerId, useHistoryHydrated, useHistoryStore, type HistoryItem } from "@/lib/history-store";
import { useAccountScope } from "@/lib/use-account-scope";
import { MODE_TABS } from "@/components/mode-tabs";
import { anyBehind } from "@/lib/tool-versions";
import { useToolsBadge } from "@/lib/use-tools-badge";
import { useKeyboardShortcuts } from "@/lib/use-keyboard-shortcuts";
import { mapExtensionPreset, readDraftUrl, useDraftUrl, writeDraftUrl, type ResultsView } from "@/lib/home-draft";
import { lookupVideo, redownloadHistoryItem, runHomeDownload } from "@/lib/home-actions";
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
  const signedIn = Boolean(user);
  useAccountScope(user?.id, isPending);
  const [video, setVideo] = useState<ResolvedVideo | null>(null);
  const [results, setResults] = useState<ResultsView | null>(null);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [archiveOptions, setArchiveOptions] = useState<ArchivePostprocessOptions>(() => defaultArchivePostprocessOptions());
  const [audioTrackKey, setAudioTrackKey] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [offer, setOffer] = useState<OfferedFile[] | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("single");
  const { toolsBehind, setToolsBehind } = useToolsBadge(signedIn);
  const modeTabs = signedIn ? MODE_TABS : MODE_TABS.filter((tab) => tab.mode !== "tools");
  const activeMode: ViewMode = viewMode === "tools" && !signedIn ? "single" : viewMode;
  const [sessionReveal, setSessionReveal] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const wantedPresetRef = useRef<string | null>(null);
  const autoDownloadRef = useRef(false);
  const preferredLangRef = useRef<string | null>(null);
  const requestRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const urlRef = useRef("");
  const statusRef = useRef(status);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  statusRef.current = status;

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const tab = params.get("tab");
      const batchParam = params.get("batch");
      if (tab === "bulk" || tab === "transcript" || tab === "watch" || tab === "tools") {
        setViewMode(tab);
      } else if (batchParam) {
        setViewMode("bulk");
      }
      if (batchParam) {
        const ids = batchParam
          .split(",")
          .map((part) => parseVideoId(part.trim()))
          .filter((id): id is string => Boolean(id));
        if (ids.length) setBatchIds(ids);
      }
      if (params.get("cookie_sync") === "1") {
        setSessionReveal((n) => n + 1);
      }
      const presetParam = params.get("preset") || (params.get("tab") === "audio" ? "audio" : null);
      if (presetParam) wantedPresetRef.current = mapExtensionPreset(presetParam);
      if (params.get("lang")) preferredLangRef.current = params.get("lang");
      if (params.get("auto") === "1") autoDownloadRef.current = true;

      const deepLink = deepLinkFromSearchParams(params);
      if (deepLink && !urlRef.current) {
        updateUrl(deepLink);
        void lookup(deepLink);
        return;
      }
    }
    const saved = readDraftUrl();
    if (saved && !urlRef.current) updateUrl(saved);
    return () => abortRef.current?.abort();
  }, []);

  function updateUrl(next: string) {
    urlRef.current = next;
    useDraftUrl.setState({ url: next });
    writeDraftUrl(next);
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

  useEffect(() => {
    if (!autoDownloadRef.current || !video || !selected || downloading) return;
    autoDownloadRef.current = false;
    void runDownload(video, selected);
  }, [video, selected, downloading]);

  useKeyboardShortcuts({
    onFocusSearch: () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    },
    onDownload: () => {
      if (video && selected && !downloading) {
        void runDownload(video, selected);
      }
    },
    onSwitchMode: (mode) => setViewMode(mode),
    onToggleHelp: () => setShortcutsOpen((open) => !open),
    onClear: () => {
      if (shortcutsOpen) {
        setShortcutsOpen(false);
        return;
      }
      if (video || results) {
        setVideo(null);
        setResults(null);
        setError(null);
        setStatus("idle");
      } else {
        updateUrl("");
      }
    },
  });

  function applyVideo(result: ResolvedVideo, preferredItag?: number) {
    setVideo(result);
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
    const wanted = wantedPresetRef.current;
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
    setOffer(null);
    setProgress(null);
  }

  async function lookup(raw?: string) {
    await lookupVideo({
      raw,
      signedIn,
      urlRef,
      statusRef,
      requestRef,
      video,
      results,
      updateUrl,
      applyVideo,
      setStatus,
      setError,
      setOffer,
      setResults,
      setVideo,
    });
  }

  const [fallbackPrompt, setFallbackPrompt] = useState<FallbackPrompt | null>(null);
  const visibleFallback = !isPending && fallbackPrompt?.scope.owner === accountOwnerId(user?.id)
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

  async function openHistory(item: HistoryItem) {
    updateUrl(item.url);
    await lookup(item.url);
  }

  async function redownloadHistory(item: HistoryItem) {
    await redownloadHistoryItem({
      item,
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
    setSessionReveal((value) => value + 1);
    document.getElementById("session")?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const queueIdsIntoBulk = (videoIds: string[]) => {
    const clean = videoIds.filter(Boolean);
    if (!clean.length) return;
    setBatchIds(clean);
    setViewMode("bulk");
  };

  const openInTranscript = (videoUrl: string) => {
    updateUrl(videoUrl);
    setViewMode("transcript");
  };

  return (
    <HomeLayout
      downloading={downloading}
      hydrated={hydrated}
      isPending={isPending}
      signedIn={signedIn}
      activeMode={activeMode}
      modeTabs={modeTabs}
      toolsBehind={toolsBehind}
      sessionReveal={sessionReveal}
      shortcutsOpen={shortcutsOpen}
      onOpenShortcuts={() => setShortcutsOpen(true)}
      onCloseShortcuts={() => setShortcutsOpen(false)}
      searchInputRef={searchInputRef}
      onOpenHistory={(item) => void openHistory(item)}
      onRedownloadHistory={(item) => void redownloadHistory(item)}
      onQueueIds={queueIdsIntoBulk}
      onDropSingleUrl={(droppedUrl) => {
        updateUrl(droppedUrl);
        setViewMode("single");
        void lookup(droppedUrl);
      }}
      onMode={setViewMode}
      onReviewSession={reviewSession}
    >
      {activeMode !== "single" ? (
        <HomeModes
          mode={activeMode}
          url={useDraftUrl.getState().url}
          preferredLang={preferredLangRef.current}
          batchIds={batchIds}
          signedIn={signedIn}
          accountScopeReady={!isPending}
          expectedOwnerId={accountOwnerId(user?.id)}
          onOpenVideo={(singleUrl) => {
            updateUrl(singleUrl);
            setViewMode("single");
            void lookup(singleUrl);
          }}
          onQueueIds={queueIdsIntoBulk}
          onToolsStatus={(check) => setToolsBehind(anyBehind(check.rows))}
        />
      ) : (
        <HomeSingle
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
          offer={offer}
          results={results}
          fallbackPrompt={visibleFallback}
          archiveOptions={archiveOptions}
          onArchiveOptions={setArchiveOptions}
          audioTracks={audioTracks}
          audioTrackKey={audioTrackKey ?? selectedAudioTrack?.key ?? null}
          onAudioTrackKey={setAudioTrackKey}
          onUrl={updateUrl}
          onLookup={(raw) => void lookup(raw)}
          onClearError={() => {
            setError(null);
            setStatus("idle");
            updateUrl("");
          }}
          onDownload={(target, preset, usedFallback, postprocess) =>
            void runDownload(target, preset, usedFallback, undefined, undefined, postprocess)}
          onDownloadClip={(target, preset, range) => void runDownload(target, preset, false, undefined, range)}
          onSelectPreset={setPresetId}
          onResetVideo={() => {
            setVideo(null);
            setOffer(null);
            setProgress(null);
          }}
          onCloseOffer={() => setOffer(null)}
          onFallback={setFallbackPrompt}
          onQueueIds={queueIdsIntoBulk}
          onOpenTranscript={openInTranscript}
        />
      )}
    </HomeLayout>
  );
}
