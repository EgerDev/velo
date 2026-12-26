export { downloadCacheVariant } from "./archive-postprocess.ts";

export type AudioTrackSelection = {
  language: string | null;
  /** Audio itag family → exact yt-dlp format id (`140-12`). */
  ids: Record<number, string>;
};
