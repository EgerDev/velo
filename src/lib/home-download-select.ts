import type { PendingSave } from "./builder-save.ts";
import type { DownloadProgress } from "./download-client.ts";
import type { MediaSections } from "./ytdlp-auth.ts";
import type { VideoPreset } from "./youtube-types.ts";
import type { ArchivePostprocessOptions } from "./archive-postprocess.ts";
import type { AudioTrackSelection } from "./download-variant.ts";

export type HomeDownloadOutcome = {
  mode: "merged";
  itag: number;
  audioItag?: number;
  ext: string;
  title: string;
};

export type HomeDownloadBase = {
  videoId: string;
  title: string;
  preset: VideoPreset;
  signedIn?: boolean;
  pendingSave?: PendingSave;
  signal?: AbortSignal;
  onProgress: (progress: DownloadProgress) => void;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: AudioTrackSelection | null;
};

export type HomeDownloadRequest = HomeDownloadBase & {
  clip?: MediaSections;
};

export type HomeDownloadDeps = {
  downloadClip?: (opts: HomeDownloadBase & { start: number; end: number }) => Promise<HomeDownloadOutcome>;
  downloadPreset?: (opts: HomeDownloadBase) => Promise<HomeDownloadOutcome>;
};

export async function downloadHomeMedia(
  opts: HomeDownloadRequest,
  deps: HomeDownloadDeps = {},
): Promise<HomeDownloadOutcome> {
  if (opts.clip) {
    const { clip, postprocess: _clipPostprocess, ...base } = opts;
    const downloadClip =
      deps.downloadClip ?? (await import("./clip-download.ts")).downloadClipFile;
    return downloadClip({ ...base, start: clip.start, end: clip.end });
  }
  const downloadPreset =
    deps.downloadPreset ?? (await import("@/lib/download-client")).downloadPresetFile;
  return downloadPreset(opts);
}
