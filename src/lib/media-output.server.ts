const MEDIA_OUTPUT = /^media\.(mp4|mkv|webm|m4a|mp3|mov|opus|flac|wav|ogg)$/i;

/** yt-dlp may leave subtitle/thumbnail sidecars next to media.* during postprocessing. */
export function selectDownloadedMedia(names: readonly string[]): string | undefined {
  return names.find((name) => MEDIA_OUTPUT.test(name));
}

export type SelectedFormat = { itag: number; audioItag?: number; height?: number; fps?: number };

/** Only the numeric selection reaches response headers. No log lines or URLs. */
export function selectedFormat(line: string): SelectedFormat {
  const [ids, height, fps] = line.trim().split("|");
  const match = /^(\d+)(?:-[a-z0-9-]+)?(?:\+(\d+)(?:-[a-z0-9-]+)?)?$/i.exec(ids ?? "");
  if (!match || !(Number(match[1]) > 0)) throw new Error("Unable to identify the downloaded format.");
  const positive = (value?: string) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : undefined;
  return {
    itag: Number(match[1]),
    audioItag: positive(match[2]),
    height: positive(height),
    fps: positive(fps),
  };
}
