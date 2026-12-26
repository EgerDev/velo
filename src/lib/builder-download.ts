import { classifyDownloadError, errorFromResponse } from "./download-error.ts";
import type { HybridStep } from "./hybrid-download.ts";
import type { PendingSave } from "./builder-save.ts";
import { saveMediaBlob } from "./builder-save.ts";
import type { VideoPreset } from "./youtube-types.ts";
import { fileBasename } from "./safe-filename.ts";
import type { DownloadProgress } from "./download-client.ts";
import { createSpeedProbe, formatSpeed } from "./speed-probe.ts";
import { isVideoOnlyItag } from "./ytdlp-auth.ts";
import { mediaCacheScope } from "./media-cache-owner.ts";
import { linkAbort } from "./abort-link.ts";
import type { BuilderRequest } from "./builder-request.ts";
import { nameForBlob, deliveredItag, deliveredAudioItag, confirmDeliveredFormat, validateExactQuality, validateMediaContainer, type DeliveredFile } from "./media-name.ts";
import { readBodyToBlob } from "./read-body.ts";
import {
  hasArchivePostprocess,
  normalizeArchivePostprocess,
  type ArchivePostprocessOptions,
} from "./archive-postprocess.ts";
import { downloadCacheVariant, type AudioTrackSelection } from "./download-variant.ts";

export type BuilderDownloadDeps = {
  fetchImpl?: typeof fetch;
  makeHeaders?: () => Headers | Promise<Headers>;
  mintPoToken?: (videoId: string) => Promise<string>;
  fetchSameHop?: (opts: {
    allowHlsFallback?: boolean;
    videoId: string;
    itag: number;
    pot?: string | null;
    signal?: AbortSignal;
    onProgress?: (label: string, percent: number) => void;
  }) => Promise<Blob>;
  save?: typeof saveMediaBlob;
};

async function defaultHeaders(): Promise<Headers> {
  const { downloadHeaders } = await import("@/lib/guest-id");
  return downloadHeaders({ "content-type": "application/json" });
}

async function defaultMintPoToken(videoId: string): Promise<string> {
  const { mintPoToken } = await import("@/lib/resolve-video");
  const info = await mintPoToken({ data: { id: videoId } });
  return info?.token ?? "";
}

function assertMedia(blob: Blob, type: string | null): Blob {
  const mime = type ?? blob.type;
  if (mime.includes("text/html") || mime.includes("application/json") || mime.includes("text/plain")) {
    throw new Error("Got a block page instead of media.");
  }
  if (blob.size < 2048) throw new Error("Empty stream.");
  return blob;
}

type BuilderMedia = { blob: Blob; itag: number; audioItag?: number; title?: string };

async function fetchServerItag(opts: {
  videoId: string;
  itag: number;
  exact?: boolean;
  height?: number | null;
  fps?: number | null;
  audioItag?: number;
  cookies?: string;
  pot?: string;
  signal?: AbortSignal;
  onBytes?: (loaded: number, total: number) => void;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: AudioTrackSelection | null;
}, deps: BuilderDownloadDeps = {}): Promise<BuilderMedia> {
  const headers = await (deps.makeHeaders ?? defaultHeaders)();
  const postprocess = hasArchivePostprocess(opts.postprocess)
    ? normalizeArchivePostprocess(opts.postprocess)
    : undefined;
  const response = await (deps.fetchImpl ?? fetch)("/api/builder", {
    method: "POST",
    headers,
    body: JSON.stringify({
      id: opts.videoId,
      itag: opts.itag,
      exact: opts.exact,
      audioItag: opts.exact ? opts.audioItag : undefined,
      cookies: opts.cookies || "",
      pot: opts.pot || "",
      postprocess,
      audioTrack: opts.audioTrack ?? undefined,
    } satisfies BuilderRequest),
    signal: opts.signal,
    redirect: "error",
  });
  if (!response.ok) throw await errorFromResponse(response, "Builder");
  try {
    opts.signal?.throwIfAborted();
    const itag = deliveredItag(response.headers, opts.itag, opts.exact);
    const audioItag = deliveredAudioItag(response.headers, opts.audioItag, opts.exact);
    validateExactQuality(response.headers, opts);
    const title = confirmDeliveredFormat(response.headers, opts.itag, itag, opts.audioItag, audioItag);
    const { blob, total, loaded } = await readBodyToBlob(response, opts.onBytes);
    if (total > 0 && loaded < total) throw new Error("Download ended early. Try again.");
    return { blob: await validateMediaContainer(assertMedia(blob, response.headers.get("content-type"))), itag, audioItag, title };
  } catch (err) {
    await response.body?.cancel().catch(() => undefined);
    throw err;
  }
}

function raceBlobs(
  tasks: { run: (signal: AbortSignal) => Promise<BuilderMedia> }[],
  parent?: AbortSignal,
): Promise<BuilderMedia> {
  const abort = new AbortController();
  const detach = linkAbort(parent, abort);
  return new Promise<BuilderMedia>((resolve, reject) => {
    const errors: string[] = [];
    let open = tasks.length;
    let won = false;
    if (abort.signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    abort.signal.addEventListener(
      "abort",
      () => {
        if (!won) reject(new Error("aborted"));
      },
      { once: true },
    );
    for (const task of tasks) {
      void task.run(abort.signal).then(
        (blob) => {
          if (won) return;
          won = true;
          abort.abort();
          resolve(blob);
        },
        (err) => {
          if (abort.signal.aborted && won) return;
          if (err instanceof Error && err.name === "AbortError") {
            reject(err);
            abort.abort();
            return;
          }
          errors.push(err instanceof Error ? err.message : "failed");
          open -= 1;
          if (!won && open === 0) reject(new Error(errors.slice(0, 3).join(" · ")));
        },
      );
    }
  }).finally(detach);
}

export async function fetchBuilderBlob(opts: {
  videoId: string;
  itag: number;
  exact?: boolean;
  height?: number | null;
  fps?: number | null;
  audioItag?: number;
  cookies?: string;
  pot?: string;
  signal?: AbortSignal;
  onBytes?: (loaded: number, total: number) => void;
  onProgress?: (label: string, percent: number) => void;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: AudioTrackSelection | null;
}, deps: BuilderDownloadDeps = {}): Promise<BuilderMedia> {
  const server = { run: (signal: AbortSignal) => fetchServerItag({ ...opts, signal }, deps) };
  if (opts.exact || opts.audioItag || isVideoOnlyItag(opts.itag) || hasArchivePostprocess(opts.postprocess) || opts.audioTrack) {
    return server.run(opts.signal ?? new AbortController().signal);
  }
  const fetchSameHopBlob = deps.fetchSameHop ?? (await import("@/lib/bypass")).fetchSameHopBlob;
  return raceBlobs(
    [
      server,
      {
        run: (signal) =>
          fetchSameHopBlob({
            allowHlsFallback: false,
            videoId: opts.videoId,
            itag: opts.itag,
            pot: opts.pot,
            signal,
            onProgress: (label, percent) => opts.onProgress?.(label, percent),
          }).then(validateMediaContainer).then((blob) => ({ blob: assertMedia(blob, blob.type), itag: opts.itag })),
      },
    ],
    opts.signal,
  );
}

export async function downloadViaBuilder(opts: {
  videoId: string;
  title?: string;
  filename: string;
  preset?: VideoPreset;
  itag?: number;
  cookies?: string;
  signal?: AbortSignal;
  pendingSave?: PendingSave;
  onProgress?: (progress: DownloadProgress) => void;
  onSteps?: (steps: HybridStep[]) => void;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: AudioTrackSelection | null;
}, deps: BuilderDownloadDeps = {}): Promise<DeliveredFile> {
  const scope = opts.pendingSave?.scope ?? mediaCacheScope();
  scope.signal.throwIfAborted();
  const itag = opts.itag ?? opts.preset?.itag;
  if (!itag) throw new Error("Missing quality.");
  const steps: HybridStep[] = [
    { id: "builder", label: "Matching hop — player and file share one IP", status: "running" },
  ];
  opts.onSteps?.(steps.slice());
  opts.onProgress?.({ label: "Preparing the file on the server", percent: 8, steps });

  let pot = "";
  try {
    pot = await (deps.mintPoToken ?? defaultMintPoToken)(opts.videoId);
  } catch {
    /* guest still works */
  }

  try {
    // Server already muxes 137+140 (or HLS 96) on the matching hop.
    // A second /api/builder call for audio would double quota and race two SOCKS downloads.
    scope.signal.throwIfAborted();
    const probe = createSpeedProbe();
    let lastEmit = 0;
    const { blob, itag: actual, audioItag, title } = await fetchBuilderBlob({
      videoId: opts.videoId,
      itag,
      exact: opts.preset?.exact,
      height: opts.preset?.height,
      fps: opts.preset?.fps,
      audioItag: opts.preset?.audioItag,
      cookies: opts.cookies,
      pot,
      postprocess: opts.postprocess,
      audioTrack: opts.audioTrack,
      signal: opts.signal,
      onProgress: (label, percent) => opts.onProgress?.({ label, percent, steps }),
      onBytes: (loaded, total) => {
        const sample = probe.push(loaded, total);
        // Every fetch chunk lands here — thousands per file — and each emit
        // re-renders the whole page. ~10/s is plenty for a progress bar; the
        // final chunk always goes through so completion is never held back.
        const now = performance.now();
        if (loaded !== total && now - lastEmit < 100) return;
        lastEmit = now;
        const percent = total > 0 ? Math.min(96, 8 + Math.round((loaded / total) * 88)) : 24;
        opts.onProgress?.({
          label: sample.throttled
            ? `Throttled · ${formatSpeed(sample.bytesPerSec)} — nsig crawl`
            : `Downloading · ${formatSpeed(sample.bytesPerSec)}`,
          percent,
          steps,
          bytesPerSec: sample.bytesPerSec,
          loaded: sample.loaded,
          total: sample.total,
          throttled: sample.throttled,
        });
      },
    }, deps);
    steps[0] = {
      id: "builder",
      label: "File ready",
      status: "ok",
      detail: title || `Format ${actual}`,
    };
    opts.onProgress?.({ label: "Saving file", percent: 100, steps });
    if (opts.signal?.aborted) throw new Error("aborted");
    const name = nameForBlob(opts.filename || `${fileBasename(opts.title || "video")}.mp4`, blob);
    const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    const save = deps.save ?? saveMediaBlob;
    await save(blob, name, opts.pendingSave, {
      videoId: opts.videoId,
      itag: actual,
      scope,
      cacheVariant: downloadCacheVariant({
        postprocess: opts.postprocess, audioTrack: opts.audioTrack,
        exact: opts.preset?.exact, audioItag, ext,
      }),
    }, opts.signal);
    return { itag: actual, audioItag, ext, title };
  } catch (err) {
    steps[0] = {
      id: "builder",
      label: "Builder pipe (this origin + same-hop)",
      status: "fail",
      detail: err instanceof Error ? err.message : "failed",
    };
    opts.onSteps?.(steps.slice());
    throw classifyDownloadError(err);
  }
}
