import { toast } from "@/lib/lazy-toast";
import type { MutableRefObject } from "react";
import { parsePlaylistId, parseVideoId, pickMuxedFallback, pickBestPreset, type ResolvedVideo, type VideoPreset } from "@/lib/youtube";
import { parseChannelInput } from "@/lib/youtube-channel";
import type { DownloadProgress } from "@/lib/download-client";
import { beginBuilderSave, discardPendingSave, saveMediaBlob } from "@/lib/builder-save";
import { classifyDownloadError, downloadHint, isUserAbort, shouldEscalateSave } from "@/lib/download-error";
import { GUEST } from "@/lib/guest-copy";
import type { ResultsView } from "@/lib/home-draft";
import type { FallbackPrompt } from "@/components/home-single";
import { mediaCacheScope } from "@/lib/media-cache-owner";
import type { HistoryItem } from "@/lib/history-store";
import { clipFilename } from "@/lib/clip-range";
import type { MediaSections } from "@/lib/ytdlp-auth";
import { withMetadataCookies } from "@/lib/metadata-payload";
import {
  archiveDownloadFilename,
  archiveOptionsForPresetKind,
  archivedHistoryArtifact,
  hasArchivePostprocess,
  normalizeArchivePostprocess,
  type ArchivePostprocessOptions,
} from "@/lib/archive-postprocess";

let resolveService: Promise<typeof import("@/lib/resolve-video")> | null = null;

function loadResolveService() {
  resolveService ??= import("@/lib/resolve-video");
  return resolveService;
}

export async function lookupVideo(opts: {
  raw: string | undefined;
  signedIn: boolean;
  urlRef: MutableRefObject<string>;
  statusRef: MutableRefObject<string>;
  requestRef: MutableRefObject<number>;
  video: ResolvedVideo | null;
  results: ResultsView | null;
  updateUrl: (next: string) => void;
  applyVideo: (result: ResolvedVideo) => void;
  setStatus: (s: "idle" | "loading" | "error") => void;
  setError: (s: string | null) => void;
  setOffer: (v: null) => void;
  setResults: (v: ResultsView | null) => void;
  setVideo: (v: ResolvedVideo | null) => void;
}) {
  const trimmed = (opts.raw ?? opts.urlRef.current).trim();
  if (!trimmed) {
    if (opts.statusRef.current === "loading") return;
    opts.setError("Paste a YouTube link or search for a video.");
    opts.setStatus("error");
    return;
  }
  opts.updateUrl(trimmed);
  const requestId = ++opts.requestRef.current;
  const previousVideo = opts.video;
  const id = parseVideoId(trimmed);
  const keepResults = Boolean(
    id &&
      (opts.results?.kind === "search"
        ? opts.results.items.some((item) => item.id === id)
        : opts.results?.kind === "playlist"
          ? opts.results.playlist.items.some((item) => item.id === id)
          : false),
  );
  opts.setStatus("loading");
  opts.setError(null);
  opts.setOffer(null);
  if (!keepResults) opts.setResults(null);
  const playlistId = parsePlaylistId(trimmed);
  const channelRef = parseChannelInput(trimmed);
  try {
    if (id) {
      const { resolveVideo } = await loadResolveService();
      const result = await resolveVideo({ data: withMetadataCookies(opts.signedIn, { url: trimmed }) });
      if (requestId !== opts.requestRef.current) return;
      opts.applyVideo(result);
      if (opts.urlRef.current === trimmed) opts.updateUrl(result.url);
      opts.setStatus("idle");
      return;
    }
    if (playlistId) {
      const { resolvePlaylist } = await loadResolveService();
      const playlist = await resolvePlaylist({ data: withMetadataCookies(opts.signedIn, { url: trimmed }) });
      if (requestId !== opts.requestRef.current) return;
      opts.setResults({ kind: "playlist", playlist });
      opts.setStatus("idle");
      return;
    }
    if (channelRef) {
      const { resolveChannel } = await loadResolveService();
      const playlist = await resolveChannel({ data: withMetadataCookies(opts.signedIn, { url: trimmed }) });
      if (requestId !== opts.requestRef.current) return;
      opts.setResults({ kind: "playlist", playlist });
      opts.setStatus("idle");
      return;
    }
    const { searchVideos } = await loadResolveService();
    const items = await searchVideos({ data: withMetadataCookies(opts.signedIn, { query: trimmed }) });
    if (requestId !== opts.requestRef.current) return;
    if (items.length === 0) {
      opts.setError("No videos matched that search.");
      opts.setStatus("error");
      return;
    }
    opts.setResults({ kind: "search", query: trimmed, items });
    opts.setStatus("idle");
  } catch (err) {
    if (requestId !== opts.requestRef.current) return;
    opts.setStatus("error");
    opts.setError(err instanceof Error ? err.message : "Couldn’t read that. Try another link or search.");
    if (previousVideo) opts.setVideo(previousVideo);
  }
}

export async function runHomeDownload(opts: {
  target: ResolvedVideo;
  preset: VideoPreset;
  usedFallback?: boolean;
  clip?: MediaSections;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: import("@/lib/download-variant").AudioTrackSelection | null;
  pending?: ReturnType<typeof beginBuilderSave>;
  isPending: boolean;
  signedIn: boolean;
  abortRef: MutableRefObject<AbortController | null>;
  rememberPreset: (id: string) => void;
  record: (item: Omit<HistoryItem, "downloadedAt">) => void;
  setDownloading: (v: boolean) => void;
  setFallbackPrompt: (v: FallbackPrompt | null) => void;
  setProgress: (v: DownloadProgress | ((prev: DownloadProgress | null) => DownloadProgress)) => void;
}) {
  if (opts.isPending) {
    toast.error("Still checking your session.");
    void discardPendingSave(opts.pending);
    return;
  }
  opts.abortRef.current?.abort();
  const abort = new AbortController();
  opts.abortRef.current = abort;
  const postprocess = archiveOptionsForPresetKind(
    normalizeArchivePostprocess(opts.postprocess),
    opts.preset.kind,
  );
  const downloadName = opts.clip
    ? clipFilename(opts.target.title, opts.preset.ext, opts.clip)
    : archiveDownloadFilename(opts.target.title, opts.preset.ext, postprocess);
  const pendingSave = opts.pending ?? beginBuilderSave(downloadName);
  if (pendingSave.scope !== mediaCacheScope()) {
    void discardPendingSave(pendingSave);
    return;
  }
  const signal = AbortSignal.any([abort.signal, pendingSave.scope.signal]);
  let wrote = false;
  // Race legs that lost can still report after the save settles; letting them
  // through replaced the final failure message (or a newer run's progress).
  let settled = false;
  const onProgress = (next: DownloadProgress) => {
    if (!settled && !signal.aborted && opts.abortRef.current === abort) opts.setProgress(next);
  };
  void import("@/lib/media-cache")
    .then(({ persistStorage }) => persistStorage())
    .catch(() => undefined);
  opts.setDownloading(true);
  opts.setFallbackPrompt(null);
  opts.setProgress({ label: "Starting download", percent: 4 });
  try {
    if (!opts.preset.id.startsWith("fmt-")) opts.rememberPreset(opts.preset.id);
    const { downloadHomeMedia } = await import("@/lib/home-download-select");
    const saved = await downloadHomeMedia({
      videoId: opts.target.id,
      title: opts.target.title,
      preset: opts.preset,
      signedIn: opts.signedIn,
      pendingSave,
      signal,
      onProgress,
      clip: opts.clip,
      postprocess,
      audioTrack: opts.audioTrack,
    });
    wrote = true;
    settled = true;
    if (pendingSave.scope !== mediaCacheScope()) return;
    opts.record({
      id: opts.target.id,
      title: opts.target.title,
      author: opts.target.author,
      thumbnail: opts.target.thumbnail,
      duration: opts.target.duration,
      url: opts.target.url,
      lastItag: saved.itag,
      lastPreset: saved.title,
      lastExt: saved.ext,
      ...(hasArchivePostprocess(postprocess) ? { postprocess } : {}),
      ...(opts.audioTrack ? { audioTrack: opts.audioTrack } : {}),
    });
    toast.success(`Saving ${saved.title}`);
  } catch (err) {
    settled = true;
    if (isUserAbort(err, signal)) return;
    // Offline is not "YouTube restricted this quality": offering a lower one
    // would blame YouTube and cost the user quality when a retry would do.
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (!opts.clip && !opts.usedFallback && opts.preset.audioItag && shouldEscalateSave(err) && !offline) {
      const fallback = pickMuxedFallback(opts.target.presets, opts.preset);
      if (fallback && fallback.itag !== opts.preset.itag) {
        opts.setDownloading(false);
        opts.setFallbackPrompt({
          scope: pendingSave.scope,
          target: opts.target,
          requestedPreset: opts.preset,
          fallbackPreset: fallback,
          errorText: err instanceof Error ? err.message : "YouTube restricted this stream.",
          postprocess,
        });
        toast.warning(`YouTube restricted ${opts.preset.title}. Fallback option available below.`);
        return;
      }
    }
    const classified = classifyDownloadError(err);
    const offlineMsg = "You’re offline — the save stopped. Reconnect, then Save again.";
    opts.setProgress((prev) => ({
      label: offline ? offlineMsg : classified.code === "queue" ? GUEST.busy : classified.message,
      percent: 100,
      failed: true,
      errorCode: classified.code,
      hint: offline ? undefined : downloadHint(classified.code, !opts.signedIn, classified.retryAfterSec),
      steps: prev?.steps,
    }));
    toast.error(offline ? offlineMsg : classified.message);
  } finally {
    if (!wrote) void discardPendingSave(pendingSave);
    if (opts.abortRef.current === abort) opts.setDownloading(false);
  }
}

export async function redownloadHistoryItem(opts: {
  item: HistoryItem;
  signedIn: boolean;
  abortRef: MutableRefObject<AbortController | null>;
  updateUrl: (url: string) => void;
  applyVideo: (result: ResolvedVideo, itag?: number) => void;
  runDownload: (
    target: ResolvedVideo,
    preset: VideoPreset,
    usedFallback: boolean,
    pending: ReturnType<typeof beginBuilderSave>,
    clip?: MediaSections,
    postprocess?: ArchivePostprocessOptions,
    audioTrack?: import("@/lib/download-variant").AudioTrackSelection,
  ) => Promise<void>;
  setDownloading: (v: boolean) => void;
  setProgress: (v: DownloadProgress) => void;
}) {
  opts.abortRef.current?.abort();
  const abort = new AbortController();
  opts.abortRef.current = abort;
  const artifact = archivedHistoryArtifact(opts.item);
  const pendingSave = beginBuilderSave(artifact.filename);
  const { getCachedMedia, persistStorage, planRecentSave } = await import("@/lib/media-cache");
  void persistStorage();
  const cached = await getCachedMedia(opts.item.id, opts.item.lastItag, pendingSave.scope, artifact.cacheVariant);
  if (pendingSave.scope !== mediaCacheScope()) {
    void discardPendingSave(pendingSave);
    return;
  }
  const plan = planRecentSave(Boolean(cached));
  if (plan.action === "local" && cached) {
    opts.setDownloading(true);
    opts.setProgress({ label: plan.label, percent: 90 });
    try {
      await saveMediaBlob(cached.blob, cached.filename, pendingSave, {
        videoId: opts.item.id,
        itag: cached.itag,
        scope: pendingSave.scope,
        cacheVariant: artifact.cacheVariant,
      }, abort.signal);
      opts.setProgress({ label: "Saved from this browser", percent: 100 });
      toast.success("Saved from Recent — skipped YouTube");
    } catch (err) {
      void discardPendingSave(pendingSave);
      toast.error(err instanceof Error ? err.message : "Couldn’t save the copy.");
    } finally {
      opts.setDownloading(false);
    }
    return;
  }
  opts.updateUrl(opts.item.url);
  opts.setDownloading(true);
  opts.setProgress({ label: plan.label, percent: 8 });
  toast.message("No local copy — fetching from YouTube again");
  try {
    const { resolveVideo } = await loadResolveService();
    const result = await resolveVideo({ data: withMetadataCookies(opts.signedIn, { url: opts.item.url }) });
    if (pendingSave.scope !== mediaCacheScope()) {
      void discardPendingSave(pendingSave);
      if (opts.abortRef.current === abort) opts.setDownloading(false);
      return;
    }
    opts.applyVideo(result, opts.item.lastItag);
    const preset =
      result.presets.find((p) => p.itag === opts.item.lastItag) ?? pickBestPreset(result.presets) ?? result.presets[0];
    if (preset) {
      await opts.runDownload(result, preset, false, pendingSave, undefined, artifact.postprocess, opts.item.audioTrack ?? undefined);
    }
    else {
      void discardPendingSave(pendingSave);
      opts.setDownloading(false);
    }
  } catch (err) {
    void discardPendingSave(pendingSave);
    opts.setDownloading(false);
    toast.error(err instanceof Error ? err.message : "Couldn’t fetch that video again.");
  }
}
