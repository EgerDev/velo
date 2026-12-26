import { savedExt } from "./youtube-format.ts";
import { toast } from "./lazy-toast.ts";
import type { MutableRefObject } from "react";
import {
  parsePlaylistId,
  parseVideoId,
  pickMuxedFallback,
  type ResolvedVideo,
  type VideoPreset,
} from "./youtube.ts";
import { parseChannelInput } from "./youtube-channel.ts";
import type { DownloadProgress } from "./download-client.ts";
import {
  beginBuilderSave,
  discardPendingSave,
  saveMediaBlob,
  watchPicker,
} from "./builder-save.ts";
import {
  classifyDownloadError,
  downloadHint,
  isUserAbort,
  shouldEscalateSave,
} from "./download-error.ts";
import { GUEST } from "./guest-copy.ts";
import type { ResultsView } from "./home-draft.ts";
import type { FallbackPrompt } from "@/components/home-single";
import { mediaCacheScope } from "./media-cache-owner.ts";
import type { HistoryItem } from "./history-store.ts";
import { formatAsPreset, pairWithTrack } from "./home-format.ts";
import { clipFilename } from "./clip-range.ts";
import type { MediaSections } from "./ytdlp-auth.ts";
import { withMetadataCookies } from "./metadata-payload.ts";
import {
  archiveDownloadFilename,
  archiveOptionsForPresetKind,
  archivedHistoryArtifact,
  hasArchivePostprocess,
  normalizeArchivePostprocess,
  type ArchivePostprocessOptions,
} from "./archive-postprocess.ts";

let resolveService: Promise<typeof import("@/lib/resolve-video")> | null = null;

function loadResolveService() {
  resolveService ??= import("@/lib/resolve-video");
  return resolveService;
}

/** Results carry a video URL. Only send a resolved channel to the feed API. */
export async function watchFromVideo(url: string, author: string | undefined, signedIn: boolean, signal: AbortSignal) {
  let channel: string | null = url;
  const id = parseVideoId(url);
  if (id) {
    const { resolveVideo } = await loadResolveService();
    signal.throwIfAborted();
    const result = await resolveVideo({ signal, data: withMetadataCookies(signedIn, { url }) });
    channel = result.id === id ? result.authorUrl : null;
  }
  signal.throwIfAborted();
  if (!channel || !parseChannelInput(channel)) throw new Error("Couldn’t find this channel. Try its handle in Channels.");
  const response = await fetch(`/api/feed?channel=${encodeURIComponent(channel)}`, { signal });
  const feed: import("./watch-feed.ts").ChannelFeed = await response.json();
  if (!response.ok || !feed.channelId) throw new Error("Couldn’t load this channel’s feed. Try again.");
  const { useWatchStore } = await import("./watch-store.ts");
  signal.throwIfAborted();
  const title = feed.channelTitle || author || "Channel";
  const added = useWatchStore.getState().addMany([{
    channelId: feed.channelId,
    title,
    lastSeenMs: feed.videos[0]?.publishedMs ?? Date.now(),
  }]);
  toast.success(added ? `Watching ${title}` : `Already watching ${title}`);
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
  if (!keepResults) opts.setResults(null);
  const playlistId = parsePlaylistId(trimmed);
  const channelRef = parseChannelInput(trimmed);
  const showResults = (results: ResultsView) => {
    opts.setVideo(null);
    opts.setResults(results);
    opts.setStatus("idle");
  };
  try {
    if (id) {
      const { resolveVideo } = await loadResolveService();
      const result = await resolveVideo({
        data: withMetadataCookies(opts.signedIn, { url: trimmed }),
      });
      if (requestId !== opts.requestRef.current) return;
      opts.applyVideo(result);
      if (opts.urlRef.current === trimmed) opts.updateUrl(result.url);
      opts.setStatus("idle");
      return;
    }
    if (playlistId) {
      const { resolvePlaylist } = await loadResolveService();
      const playlist = await resolvePlaylist({
        data: withMetadataCookies(opts.signedIn, { url: trimmed }),
      });
      if (requestId !== opts.requestRef.current) return;
      showResults({ kind: "playlist", playlist });
      return;
    }
    if (channelRef) {
      const { resolveChannel } = await loadResolveService();
      const playlist = await resolveChannel({
        data: withMetadataCookies(opts.signedIn, { url: trimmed }),
      });
      if (requestId !== opts.requestRef.current) return;
      showResults({ kind: "playlist", playlist });
      return;
    }
    const { searchVideos } = await loadResolveService();
    const items = await searchVideos({
      data: withMetadataCookies(opts.signedIn, { query: trimmed }),
    });
    if (requestId !== opts.requestRef.current) return;
    if (items.length === 0) {
      opts.setError("No videos matched that search.");
      opts.setStatus("error");
      return;
    }
    showResults({ kind: "search", query: trimmed, items });
  } catch (err) {
    if (requestId !== opts.requestRef.current) return;
    opts.setStatus("error");
    opts.setError(
      err instanceof Error ? err.message : "Couldn’t read that. Try another link or search.",
    );
    if (previousVideo) opts.setVideo(previousVideo);
  }
}

const cancelledProgress: DownloadProgress = {
  label: "Save cancelled",
  percent: 0,
  terminal: "cancelled",
};

type PendingSave = ReturnType<typeof beginBuilderSave>;

export type HomeSave = AbortController & { pending?: PendingSave };

export function isCommitting(run: HomeSave | null) {
  return Boolean(run?.pending?.committing || run?.pending?.outcome);
}

function finishedProgress(pending: PendingSave): DownloadProgress {
  return pending.outcome === "saved"
    ? { label: "Saved", percent: 100, terminal: "saved" }
    : { label: "Sent to browser downloads", percent: 100, terminal: "handed-off" };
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
  abortRef: MutableRefObject<HomeSave | null>;
  rememberPreset: (id: string) => void;
  record: (item: Omit<HistoryItem, "downloadedAt">) => Promise<boolean>;
  setDownloading: (v: boolean) => void;
  setFallbackPrompt: (v: FallbackPrompt | null) => void;
  setProgress: (
    v: DownloadProgress | ((prev: DownloadProgress | null) => DownloadProgress),
  ) => void;
}) {
  if (opts.isPending) {
    toast.error("Still checking your session.");
    void discardPendingSave(opts.pending);
    return;
  }
  if (isCommitting(opts.abortRef.current)) {
    toast.info("Finishing the current save. Please wait.");
    return;
  }
  opts.abortRef.current?.abort();
  const abort: HomeSave = new AbortController();
  opts.abortRef.current = abort;
  const postprocess = archiveOptionsForPresetKind(
    normalizeArchivePostprocess(opts.clip ? undefined : opts.postprocess),
    opts.preset.kind,
  );
  const audioTrack =
    opts.preset.kind === "audio" && opts.preset.formatTrack
      ? opts.preset.formatTrack
      : (opts.audioTrack ?? opts.preset.formatTrack);
  const preset = pairWithTrack(opts.preset, audioTrack);
  const downloadName = opts.clip
    ? clipFilename(opts.target.title, savedExt(preset, audioTrack), opts.clip)
    : archiveDownloadFilename(opts.target.title, savedExt(preset, audioTrack), postprocess);
  const pendingSave = opts.pending ?? beginBuilderSave(downloadName);
  if (pendingSave.scope !== mediaCacheScope()) {
    void discardPendingSave(pendingSave);
    return;
  }
  const signal = AbortSignal.any([abort.signal, pendingSave.scope.signal]);
  abort.pending = pendingSave;
  watchPicker(pendingSave, abort);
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
    signal.throwIfAborted();
    const saved = await downloadHomeMedia({
      videoId: opts.target.id,
      title: opts.target.title,
      preset,
      signedIn: opts.signedIn,
      pendingSave,
      signal,
      onProgress,
      clip: opts.clip,
      postprocess,
      audioTrack,
    });
    wrote = true;
    settled = true;
    if (signal.aborted || opts.abortRef.current !== abort) return;
    const finished = finishedProgress(pendingSave);
    opts.setProgress((prev) => ({ ...prev, ...finished }));
    const recorded = await opts.record({
      id: opts.target.id,
      title: opts.target.title,
      author: opts.target.author,
      thumbnail: opts.target.thumbnail,
      duration: opts.clip ? opts.clip.end - opts.clip.start : opts.target.duration,
      ...(opts.clip ? { clip: opts.clip } : {}),
      ...(opts.preset.exact ? { exact: true } : {}),
      ...(saved.audioItag ? { audioItag: saved.audioItag } : {}),
      url: opts.target.url,
      lastItag: saved.itag,
      lastPreset: saved.title,
      lastExt: saved.ext,
      ...(hasArchivePostprocess(postprocess) ? { postprocess } : {}),
      ...(audioTrack ? { audioTrack } : {}),
    });
    if (signal.aborted || opts.abortRef.current !== abort) return;
    if (recorded) toast.success(`${finished.label} · ${saved.title}`);
    else toast.warning(`${finished.label}, but History could not be updated.`);
  } catch (err) {
    settled = true;
    if (!signal.aborted) await pendingSave.writable;
    if (opts.abortRef.current !== abort || pendingSave.scope !== mediaCacheScope()) return;
    if (pendingSave.openFailed) {
      opts.setProgress({
        label: "Couldn’t open the chosen file. Choose a writable destination.",
        percent: 0,
        failed: true,
        terminal: "failed",
        errorCode: "destination",
      });
      return;
    }
    if (isUserAbort(err, signal)) {
      opts.setProgress(cancelledProgress);
      return;
    }
    // Offline is not "YouTube restricted this quality": offering a lower one
    // would blame YouTube and cost the user quality when a retry would do.
    const classified = classifyDownloadError(err);
    const offline =
      classified.code !== "destination" &&
      typeof navigator !== "undefined" &&
      navigator.onLine === false;
    if (
      !opts.clip &&
      !opts.usedFallback &&
      opts.preset.audioItag &&
      shouldEscalateSave(err) &&
      !offline
    ) {
      const fallback = pickMuxedFallback(opts.target.presets, opts.preset);
      if (fallback && fallback.itag !== opts.preset.itag) {
        opts.setProgress({
          label: classified.message,
          percent: 0,
          terminal: "failed",
          failed: true,
        });
        opts.setFallbackPrompt({
          scope: pendingSave.scope,
          target: opts.target,
          requestedPreset: opts.preset,
          fallbackPreset: fallback,
          errorText: err instanceof Error ? err.message : "YouTube restricted this stream.",
          postprocess,
          audioTrack: audioTrack ?? null,
        });
        toast.warning(`YouTube restricted ${opts.preset.title}. Fallback option available below.`);
        return;
      }
    }
    const offlineMsg = "You’re offline — the save stopped. Reconnect, then Save again.";
    opts.setProgress((prev) => ({
      label: offline ? offlineMsg : classified.code === "queue" ? GUEST.busy : classified.message,
      percent: 100,
      failed: true,
      terminal: "failed",
      errorCode: classified.code,
      hint: offline
        ? undefined
        : downloadHint(classified.code, !opts.signedIn, classified.retryAfterSec),
      steps: prev?.steps,
    }));
    toast.error(offline ? offlineMsg : classified.message);
  } finally {
    if (!wrote) void discardPendingSave(pendingSave);
    if (opts.abortRef.current === abort) {
      opts.abortRef.current = null;
      opts.setDownloading(false);
    }
  }
}

export async function redownloadHistoryItem(opts: {
  item: HistoryItem;
  requestRef: MutableRefObject<number>;
  signedIn: boolean;
  abortRef: MutableRefObject<HomeSave | null>;
  updateUrl: (url: string) => void;
  applyVideo: (result: ResolvedVideo, itag?: number) => void;
  runDownload: (
    target: ResolvedVideo,
    preset: VideoPreset,
    usedFallback: boolean,
    pending: ReturnType<typeof beginBuilderSave>,
    clip: MediaSections | undefined,
    postprocess: ArchivePostprocessOptions,
    audioTrack: import("@/lib/download-variant").AudioTrackSelection | null,
  ) => Promise<void>;
  setDownloading: (v: boolean) => void;
  setProgress: (v: DownloadProgress) => void;
}) {
  if (isCommitting(opts.abortRef.current)) {
    toast.info("Finishing the current save. Please wait.");
    return;
  }
  opts.abortRef.current?.abort();
  const abort: HomeSave = new AbortController();
  opts.abortRef.current = abort;
  const generation = ++opts.requestRef.current;
  const stillCurrent = () => {
    if (generation !== opts.requestRef.current) abort.abort();
    signal.throwIfAborted();
  };
  const artifact = archivedHistoryArtifact(opts.item);
  const pendingSave = beginBuilderSave(artifact.filename);
  const signal = AbortSignal.any([abort.signal, pendingSave.scope.signal]);
  abort.pending = pendingSave;
  watchPicker(pendingSave, abort);
  opts.setDownloading(true);
  opts.setProgress({ label: "Looking for a local copy", percent: 4 });
  let transferred = false;
  try {
    const { getCachedMedia, planRecentSave } = await import("./media-cache.ts");
    stillCurrent();
    const cached = await getCachedMedia(
      opts.item.id,
      opts.item.lastItag,
      pendingSave.scope,
      artifact.cacheVariant,
    );
    stillCurrent();
    const plan = planRecentSave(Boolean(cached));
    if (cached) {
      opts.setProgress({ label: plan.label, percent: 90 });
      await saveMediaBlob(cached.blob, cached.filename, pendingSave, undefined, signal);
      signal.throwIfAborted();
      const finished = finishedProgress(pendingSave);
      opts.setProgress(finished);
      toast.success(`${finished.label} · local copy`);
      return;
    }
    opts.updateUrl(opts.item.url);
    opts.setProgress({ label: plan.label, percent: 8 });
    const { resolveVideo } = await loadResolveService();
    stillCurrent();
    const result = await resolveVideo({
      signal,
      data: withMetadataCookies(opts.signedIn, { url: opts.item.url }),
    });
    stillCurrent();
    const preset = historyPreset(result, opts.item);
    opts.applyVideo(result, opts.item.lastItag);
    // Transfer the open picker to the new run. Never default missing replay
    // options to the currently visible video's controls.
    transferred = true;
    await opts.runDownload(
      result,
      preset,
      false,
      pendingSave,
      opts.item.clip,
      artifact.postprocess ?? normalizeArchivePostprocess(),
      opts.item.audioTrack ?? null,
    );
  } catch (err) {
    if (opts.abortRef.current !== abort || pendingSave.scope !== mediaCacheScope()) return;
    if (!pendingSave.openFailed && isUserAbort(err, signal)) {
      opts.setProgress(cancelledProgress);
      return;
    }
    const label = pendingSave.openFailed
      ? "Couldn’t open the chosen file."
      : classifyDownloadError(err).message;
    opts.setProgress({ label, percent: 0, failed: true, terminal: "failed" });
    toast.error(label);
  } finally {
    if (!transferred) void discardPendingSave(pendingSave);
    if (opts.abortRef.current === abort) {
      opts.abortRef.current = null;
      opts.setDownloading(false);
    }
  }
}

export function historyPreset(result: ResolvedVideo, item: HistoryItem): VideoPreset {
  if (result.id !== item.id) throw new Error("This link no longer matches the saved video.");
  const raw = result.formats.find((format) => format.itag === item.lastItag);
  const preset = result.presets.find((candidate) => candidate.itag === item.lastItag);
  const choice =
    item.exact && raw
      ? formatAsPreset(raw, result.formats)
      : (preset ?? (raw && formatAsPreset(raw, result.formats)));
  if (!choice) throw new Error("This format is no longer available. Choose a new format to save.");
  // The same family can enumerate several languages. A menu change must
  // never turn the first matching raw row into an implicit language choice.
  if (!item.exact && !item.audioItag) return { ...choice, formatTrack: item.audioTrack };
  return { ...choice, exact: true, audioItag: item.audioItag, formatTrack: item.audioTrack };
}
