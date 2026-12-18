const MEDIA_OUTPUT = /^media\.(mp4|mkv|webm|m4a|mp3|mov|opus|flac|wav|ogg)$/i;

/** yt-dlp may leave subtitle/thumbnail sidecars next to media.* during postprocessing. */
export function selectDownloadedMedia(names: readonly string[]): string | undefined {
  return names.find((name) => MEDIA_OUTPUT.test(name));
}
