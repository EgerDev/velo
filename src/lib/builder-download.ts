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
import { nameForBlob } from "./media-name.ts";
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

async function fetchServerItag(opts: {
  videoId: string;
  itag: number;
  cookies?: string;
  pot?: string;
  signal?: AbortSignal;
  onBytes?: (loaded: number, total: number) => void;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: AudioTrackSelection | null;
}, deps: BuilderDownloadDeps = {}): Promise<Blob> {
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
      cookies: opts.cookies || "",
      pot: opts.pot || "",
      postprocess,
      audioTrack: opts.audioTrack ?? undefined,
    }),
    signal: opts.signal,
    redirect: "error",
  });
  if (!response.ok) throw await errorFromResponse(response, "Builder");
  const { blob } = await readBodyToBlob(response, opts.onBytes);
  return assertMedia(blob, response.headers.get("content-type"));
}

function raceBlobs(
  tasks: { run: (signal: AbortSignal) => Promise<Blob> }[],
  parent?: AbortSignal,
): Promise<Blob> {
  const abort = new AbortController();
  const detach = linkAbort(parent, abort);
  return new Promise<Blob>((resolve, reject) => {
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
  cookies?: string;
  pot?: string;
  signal?: AbortSignal;
  onBytes?: (loaded: number, total: number) => void;
  onProgress?: (label: string, percent: number) => void;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: AudioTrackSelection | null;
}, deps: BuilderDownloadDeps = {}): Promise<Blob> {
  const server = { run: (signal: AbortSignal) => fetchServerItag({ ...opts, signal }, deps) };
  if (isVideoOnlyItag(opts.itag) || hasArchivePostprocess(opts.postprocess) || opts.audioTrack) {
    return server.run(opts.signal ?? new AbortController().signal);
  }
  const fetchSameHopBlob = deps.fetchSameHop ?? (await import("@/lib/bypass")).fetchSameHopBlob;
  return raceBlobs(
    [
      server,
      {
        run: (signal) =>
          fetchSameHopBlob({
            videoId: opts.videoId,
            itag: opts.itag,
            pot: opts.pot,
            signal,
            onProgress: (label, percent) => opts.onProgress?.(label, percent),
          }).then((blob) => assertMedia(blob, blob.type)),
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
}, deps: BuilderDownloadDeps = {}): Promise<void> {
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
    const blob = await fetchBuilderBlob({
      videoId: opts.videoId,
      itag,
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
      label: opts.preset?.audioItag
        ? `${opts.preset.height ?? 1080}p hop — video+AAC muxed on this origin`
        : "Matching hop — player and file share one IP",
      status: "ok",
      detail: opts.preset?.audioItag ? "137+aac" : "saved",
    };
    opts.onProgress?.({ label: "Saving file", percent: 100, steps });
    if (opts.signal?.aborted) throw new Error("aborted");
    const name = nameForBlob(opts.filename || `${fileBasename(opts.title || "video")}.mp4`, blob);
    const save = deps.save ?? saveMediaBlob;
    await save(blob, name, opts.pendingSave, {
      videoId: opts.videoId,
      itag,
      scope,
      cacheVariant: downloadCacheVariant({ postprocess: opts.postprocess, audioTrack: opts.audioTrack }),
    }, opts.signal);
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
