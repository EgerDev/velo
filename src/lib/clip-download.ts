import {
  beginBuilderSave,
  discardPendingSave,
  saveMediaBlob,
  type PendingSave,
} from "./builder-save.ts";
import { savedExt } from "./youtube-format.ts";
import { clipFilename, mediaSectionsFromRange } from "./clip-range.ts";
import { classifyDownloadError, errorFromResponse } from "./download-error.ts";
import type { DownloadProgress } from "./download-client.ts";
import {
  confirmDeliveredFormat,
  deliveredAudioItag,
  deliveredItag,
  nameForBlob,
  validateMediaContainer,
  validateExactQuality,
} from "./media-name.ts";
import { readBodyToBlob } from "./read-body.ts";
import type { MediaSections } from "./ytdlp-auth.ts";
import type { VideoPreset } from "./youtube-types.ts";
import { downloadCacheVariant, type AudioTrackSelection } from "./download-variant.ts";

export type ClipDownloadDeps = {
  fetchImpl?: typeof fetch;
  makeHeaders?: () => Headers | Promise<Headers>;
  cookiesForDownload?: (signedIn?: boolean) => string | Promise<string>;
  mintPoToken?: (videoId: string) => Promise<string>;
  save?: typeof saveMediaBlob;
};

async function defaultHeaders(): Promise<Headers> {
  const { downloadHeaders } = await import("@/lib/guest-id");
  return downloadHeaders({ "content-type": "application/json" });
}

async function defaultCookies(signedIn?: boolean): Promise<string> {
  const { cookiesForDownload } = await import("@/lib/cookie-store");
  return cookiesForDownload(signedIn);
}

async function defaultMintPoToken(videoId: string): Promise<string> {
  const { mintPoToken } = await import("@/lib/resolve-video");
  const info = await mintPoToken({ data: { id: videoId } });
  return info?.token ?? "";
}

function assertClipMedia(blob: Blob, type: string | null): Blob {
  const mime = type ?? blob.type;
  if (
    mime.includes("text/html") ||
    mime.includes("application/json") ||
    mime.includes("text/plain")
  ) {
    throw new Error("Got a block page instead of media.");
  }
  if (blob.size < 2048) throw new Error("Empty stream.");
  return blob;
}

async function fetchClipBlob(
  opts: {
    videoId: string;
    itag: number;
    sections: MediaSections;
    exact?: boolean;
    height?: number | null;
    fps?: number | null;
    audioItag?: number;
    cookies?: string;
    pot?: string;
    signal?: AbortSignal;
    audioTrack?: AudioTrackSelection | null;
    onBytes?: (loaded: number, total: number) => void;
  },
  deps: ClipDownloadDeps,
) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const makeHeaders = deps.makeHeaders ?? defaultHeaders;
  const response = await fetchImpl("/api/builder", {
    method: "POST",
    headers: await makeHeaders(),
    body: JSON.stringify({
      id: opts.videoId,
      itag: opts.itag,
      exact: opts.exact,
      audioItag: opts.exact ? opts.audioItag : undefined,
      cookies: opts.cookies || "",
      pot: opts.pot || "",
      start: opts.sections.start,
      end: opts.sections.end,
      audioTrack: opts.audioTrack ?? undefined,
    }),
    signal: opts.signal,
    redirect: "error",
  });
  if (!response.ok) throw await errorFromResponse(response, "Clip builder");
  let itag: number;
  let label: string;
  let audioItag: number | undefined;
  try {
    opts.signal?.throwIfAborted();
    itag = deliveredItag(response.headers, opts.itag, opts.exact);
    audioItag = deliveredAudioItag(response.headers, opts.audioItag, opts.exact);
    validateExactQuality(response.headers, opts);
    label = confirmDeliveredFormat(response.headers, opts.itag, itag, opts.audioItag, audioItag);
  } catch (error) {
    void response.body?.cancel().catch(() => undefined);
    throw error;
  }
  const { blob, loaded, total } = await readBodyToBlob(response, opts.onBytes);
  if (total > 0 && loaded < total) {
    throw new Error(
      `Download ended early — got ${loaded} of ${total} bytes. The connection dropped; try again.`,
    );
  }
  return {
    blob: await validateMediaContainer(assertClipMedia(blob, response.headers.get("content-type"))),
    itag,
    audioItag,
    label,
  };
}

export async function downloadClipFile(
  opts: {
    videoId: string;
    title: string;
    preset: VideoPreset;
    start: number;
    end: number;
    signedIn?: boolean;
    pendingSave?: PendingSave;
    signal?: AbortSignal;
    audioTrack?: AudioTrackSelection | null;
    onProgress: (progress: DownloadProgress) => void;
  },
  deps: ClipDownloadDeps = {},
): Promise<{ mode: "merged"; itag: number; audioItag?: number; ext: string; title: string }> {
  const sections = mediaSectionsFromRange(opts.start, opts.end);
  if (!sections) throw new Error("Clip downloads need both start and end times.");
  const filename = clipFilename(opts.title, savedExt(opts.preset, opts.audioTrack), sections);
  const owned = !opts.pendingSave;
  const pending = opts.pendingSave ?? beginBuilderSave(filename);
  const signal = opts.signal
    ? AbortSignal.any([opts.signal, pending.scope.signal])
    : pending.scope.signal;
  try {
    signal.throwIfAborted();
    opts.onProgress({ label: "Preparing the clip on the server", percent: 8 });
    const cookies = await (deps.cookiesForDownload ?? defaultCookies)(opts.signedIn);
    let pot = "";
    try {
      pot = await (deps.mintPoToken ?? defaultMintPoToken)(opts.videoId);
    } catch {
      /* guest clipping can still use the server ladder */
    }
    let lastEmit = 0;
    const { blob, itag, audioItag, label } = await fetchClipBlob(
      {
        videoId: opts.videoId,
        itag: opts.preset.itag,
        sections,
        exact: opts.preset.exact,
        height: opts.preset.height,
        fps: opts.preset.fps,
        audioItag: opts.preset.audioItag,
        cookies,
        pot,
        signal,
        audioTrack: opts.audioTrack,
        onBytes: (loaded, total) => {
          const now = typeof performance !== "undefined" ? performance.now() : Date.now();
          if (loaded !== total && now - lastEmit < 100) return;
          lastEmit = now;
          const percent = total > 0 ? Math.min(96, 8 + Math.round((loaded / total) * 88)) : 32;
          opts.onProgress({
            label: "Downloading clip",
            percent,
            loaded,
            total,
          });
        },
      },
      deps,
    );
    signal.throwIfAborted();
    opts.onProgress({ label: "Saving clip", percent: 100 });
    const save = deps.save ?? saveMediaBlob;
    const name = nameForBlob(filename, blob);
    const ext = name.slice(name.lastIndexOf(".") + 1);
    await save(
      blob,
      name,
      pending,
      {
        videoId: opts.videoId,
        itag,
        cacheVariant: downloadCacheVariant({
          ext,
          clip: sections,
          audioTrack: opts.audioTrack,
          exact: opts.preset.exact,
          audioItag,
        }),
      },
      signal,
    );
    const title = label || opts.preset.title;
    return { mode: "merged", itag, audioItag, ext, title };
  } catch (err) {
    if (owned) void discardPendingSave(pending);
    throw classifyDownloadError(err);
  }
}
