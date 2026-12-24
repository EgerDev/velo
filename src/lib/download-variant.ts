import { archivePostprocessCacheVariant, type ArchivePostprocessOptions } from "./archive-postprocess.ts";

export type AudioTrackSelection = {
  language: string | null;
  /** Audio itag family → exact yt-dlp format id (`140-12`). */
  ids: Record<number, string>;
};

/**
 * One cache-token for everything that changes the bytes of a download.
 * A French-dubbed mp4 and the original English mp4 of the same itag are
 * different files; reusing the plain cache entry would hand back the wrong
 * language. The first exact id is unique per track within a video, and cache
 * keys are already video-scoped, so it is a sufficient fingerprint.
 */
export function downloadCacheVariant(opts: {
  postprocess?: Partial<ArchivePostprocessOptions> | null;
  audioTrack?: AudioTrackSelection | null;
}): string {
  const parts: string[] = [];
  if (opts.audioTrack?.ids) {
    const first = Object.entries(opts.audioTrack.ids).sort(([a], [b]) => Number(a) - Number(b))[0];
    if (first?.[1]) parts.push(`tr:${first[1]}`);
  }
  const postprocess = archivePostprocessCacheVariant(opts.postprocess);
  if (postprocess) parts.push(postprocess);
  return parts.join("|");
}
