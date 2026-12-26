import { savedExt } from "./youtube-format.ts";
import { fileBasename } from "./safe-filename.ts";
import type { VideoPreset } from "./youtube-types.ts";
import type { HybridStep } from "./hybrid-download.ts";
import { classifyDownloadError, isUserAbort, type DownloadErrorCode } from "./download-error.ts";
import { saveViaBuilderThenHybrid } from "./save-escalate.ts";
import {
  beginBuilderSave,
  discardPendingSave,
  saveMediaBlob,
  type PendingSave,
} from "./builder-save.ts";
import { nameForBlob, type DeliveredFile } from "./media-name.ts";
import { linkAbort } from "./abort-link.ts";
import {
  archiveDownloadFilename,
  hasArchivePostprocess,
  normalizeArchivePostprocess,
  type ArchivePostprocessOptions,
} from "./archive-postprocess.ts";
import { downloadCacheVariant, type AudioTrackSelection } from "./download-variant.ts";

export type DownloadProgress = {
  terminal?: "saved" | "handed-off" | "cancelled" | "failed";
  label: string;
  percent: number;
  steps?: HybridStep[];
  failed?: boolean;
  errorCode?: DownloadErrorCode;
  hint?: string;
  bytesPerSec?: number;
  loaded?: number;
  total?: number;
  throttled?: boolean;
};

export type DownloadOutcome = {
  audioItag?: number;
  mode: "merged";
  itag: number;
  ext: string;
  title: string;
};

/**
 * The in-browser mux holds its whole output in one buffer (MP4 fast-start) and
 * copies it into the saved Blob — about 2x the file in the tab at the peak. On
 * a long 1080p file that crashes a phone, so refuse up front: ~15% of device
 * RAM per file (navigator.deviceMemory; 4 GB assumed where the API is absent).
 * ponytail: size cap, not a streaming muxer; stream (fragmented MP4) if this
 * fallback ever carries large files routinely.
 */
function assertBrowserMuxFits(bytes: number | null | undefined) {
  if (!bytes) return;
  const deviceGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  const limit = Math.min(1.5 * 2 ** 30, deviceGb * 2 ** 30 * 0.15);
  if (bytes > limit) {
    throw new Error(
      `This file (${Math.round(bytes / 2 ** 20)} MB) is too large to combine in the browser on this device. Try again in a moment, or pick a lower quality.`,
    );
  }
}

async function hybridMux(opts: {
  videoId: string;
  title: string;
  preset: VideoPreset;
  signedIn?: boolean;
  filename?: string;
  pendingSave?: PendingSave;
  signal?: AbortSignal;
  onProgress: (progress: DownloadProgress) => void;
}): Promise<DeliveredFile> {
  const { videoId, title, preset, onProgress } = opts;
  if (!preset.audioItag) throw new Error("No audio track.");
  // Before downloading: don't spend the bandwidth on a file we can't combine.
  assertBrowserMuxFits(preset.size);
  const { hybridFetchBlob } = await import("@/lib/hybrid-download");
  const { cookiesForDownload } = await import("./cookie-store.ts");
  opts.signal?.throwIfAborted();
  const cookies = cookiesForDownload(opts.signedIn);
  const abort = new AbortController();
  const detach = linkAbort(opts.signal, abort);
  onProgress({ label: "Hybrid: PO token + cookies + relays", percent: 8 });
  try {
    // The two legs run concurrently, so their progress must fold into ONE
    // monotonic number — mapping each to a sequential 0–42 / 42–82 window made
    // the single reported percent thrash backwards on every interleaved event.
    // Track each leg's fraction and emit the weighted sum (video 42, audio 40).
    let videoFrac = 0;
    let audioFrac = 0;
    let steps: HybridStep[] | undefined;
    const combined = () => Math.round(videoFrac * 42 + audioFrac * 40);
    const [videoBlob, audioBlob] = await Promise.all([
      hybridFetchBlob({
        videoId,
        itag: preset.itag,
        audioItag: preset.audioItag,
        cookies,
        signal: abort.signal,
        onProgress: (label, percent) => {
          videoFrac = percent / 100;
          onProgress({ label: `Video · ${label}`, percent: combined(), steps });
        },
        onSteps: (next) => {
          steps = next;
          onProgress({ label: "Video · hybrid", percent: combined(), steps });
        },
      }),
      hybridFetchBlob({
        videoId,
        itag: preset.audioItag,
        audioItag: preset.audioItag,
        cookies,
        signal: abort.signal,
        onProgress: (label, percent) => {
          audioFrac = percent / 100;
          onProgress({ label: `Audio · ${label}`, percent: combined(), steps });
        },
      }),
    ]);
    if (opts.signal?.aborted) throw new Error("aborted");
    assertBrowserMuxFits(videoBlob.size + audioBlob.size); // when preset.size was unknown
    onProgress({ label: "Combining video + audio", percent: 84 });
    const { muxVideoAudio } = await import("@/lib/mux-client");
    const ext = preset.ext === "webm" ? "webm" : "mp4";
    const merged = await muxVideoAudio(
      videoBlob,
      audioBlob,
      ext,
      (progress) => {
        onProgress({
          label: "Combining video + audio",
          percent: Math.min(99, 84 + Math.round(progress * 15)),
        });
      },
      opts.signal,
    );
    onProgress({ label: "Saving file", percent: 100 });
    if (opts.signal?.aborted) throw new Error("aborted");
    const name = nameForBlob(opts.filename ?? `${fileBasename(title)}.${preset.ext}`, merged);
    const deliveredExt = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    await saveMediaBlob(merged, name, opts.pendingSave, {
      videoId,
      itag: preset.itag,
      cacheVariant: downloadCacheVariant({ ext: deliveredExt, audioItag: preset.audioItag }),
    }, opts.signal);
    return { itag: preset.itag, audioItag: preset.audioItag, ext: deliveredExt };
  } catch (err) {
    abort.abort();
    throw err;
  } finally {
    detach();
  }
}

export type DownloadPresetDeps = {
  downloadViaBuilder?: typeof import("./builder-download.ts").downloadViaBuilder;
  downloadViaHybrid?: typeof import("./hybrid-download.ts").downloadViaHybrid;
};

export async function downloadPresetFile(opts: {
  videoId: string;
  title: string;
  preset: VideoPreset;
  signedIn?: boolean;
  filename?: string;
  pendingSave?: PendingSave;
  signal?: AbortSignal;
  onProgress: (progress: DownloadProgress) => void;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: AudioTrackSelection | null;
}, deps: DownloadPresetDeps = {}): Promise<DownloadOutcome> {
  const { videoId, title, preset, onProgress, signedIn } = opts;
  const postprocess = normalizeArchivePostprocess(opts.postprocess);
  const archival = hasArchivePostprocess(postprocess) || Boolean(opts.audioTrack);
  const outcome = ({ itag, audioItag, ext, title }: DeliveredFile): DownloadOutcome => ({
    mode: "merged", itag, ...(audioItag ? { audioItag } : {}), ext, title: title || preset.title,
  });
  const base = fileBasename(title);
  const name = opts.filename ?? archiveDownloadFilename(base, savedExt(preset, opts.audioTrack), postprocess);
  // Release the picker handle on failure only when we opened it here; when the
  // caller passed one in, the caller owns its disposal.
  const owned = !opts.pendingSave;
  const pending = opts.pendingSave ?? beginBuilderSave(name);
  const signal = opts.signal ? AbortSignal.any([opts.signal, pending.scope.signal]) : pending.scope.signal;
  try {
    const { cookiesForDownload } = await import("./cookie-store.ts");
    signal.throwIfAborted();
    const cookies = cookiesForDownload(signedIn);
    return await saveViaBuilderThenHybrid({
      signal,
      allowHybrid: !archival && !preset.exact,
      runBuilder: async () => {
        const runBuilderDownload = deps.downloadViaBuilder ?? (await import("@/lib/builder-download")).downloadViaBuilder;
        signal.throwIfAborted();
        const saved = await runBuilderDownload({
          videoId,
          title,
          filename: name,
          preset,
          cookies,
          pendingSave: pending,
          signal,
          onProgress,
          postprocess,
          audioTrack: opts.audioTrack,
        });
        return outcome(saved);
      },
      runHybrid: async (builderErr) => {
        onProgress({
          label: "Builder pipe missed — trying the hybrid race",
          percent: 24,
        });
        try {
          if (!preset.audioItag || preset.audioItag === 251) {
            if (!preset.audioItag && (preset.kind === "video" || preset.hasAudio === false)) {
              throw new Error("Need an audio track for this quality.");
            }
            const runHybridDownload = deps.downloadViaHybrid ?? (await import("@/lib/hybrid-download")).downloadViaHybrid;
            signal.throwIfAborted();
            const saved = await runHybridDownload({
              videoId,
              itag: preset.itag,
              expectedMuxAudio: preset.audioItag,
              filename: name,
              cookies,
              pendingSave: pending,
              signal,
              onProgress: (label, percent) => onProgress({ label, percent }),
            });
            return outcome(saved);
          }
          const saved = await hybridMux({
            videoId,
            title,
            preset,
            signedIn,
            filename: name,
            pendingSave: pending,
            signal,
            onProgress,
          });
          return outcome(saved);
        } catch (hybridErr) {
          if (isUserAbort(hybridErr, signal) || classifyDownloadError(hybridErr).code === "destination") throw hybridErr;
          const { downloadHint } = await import("@/lib/download-error");
          const error = classifyDownloadError(
            [
              builderErr instanceof Error ? builderErr.message : "Builder failed",
              hybridErr instanceof Error ? hybridErr.message : "Hybrid failed",
            ].join(" · "),
          );
          onProgress({
            label: error.message,
            percent: 100,
            failed: true,
            errorCode: error.code,
            hint: downloadHint(error.code, !signedIn),
          });
          throw error;
        }
      },
    });
  } catch (err) {
    if (owned) void discardPendingSave(pending);
    throw err;
  }
}
