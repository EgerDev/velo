import type { ArchivePostprocessOptions } from "./archive-postprocess.ts";
import type { AudioTrack } from "./audio-tracks.ts";
import type { ResolvedVideo, VideoPreset } from "./youtube-types.ts";

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Generate the exact equivalent local `yt-dlp` CLI command for the user's
 * current preset, audio track, archival postprocessing options, and optional clip range.
 */
export function buildEquivalentYtdlpCommand(opts: {
  video: Pick<ResolvedVideo, "url" | "id">;
  preset: VideoPreset | null;
  audioTrack?: AudioTrack | null;
  archiveOptions?: ArchivePostprocessOptions;
  clipRange?: { start: number; end: number } | null;
  outputTemplate?: string;
}): string {
  const args: string[] = ["yt-dlp"];

  const preset = opts.preset;
  if (preset) {
    const track = opts.audioTrack;
    const exactAudio = track && track.role !== "original" ? track.ids[preset.audioItag ?? preset.itag] : undefined;
    if (preset.kind === "audio") {
      args.push("-f", shellQuote(exactAudio ?? `${preset.itag}/bestaudio`));
    } else if (preset.audioItag) {
      const audioSel = exactAudio ?? `${preset.audioItag}`;
      args.push("-f", shellQuote(`${preset.itag}+${audioSel}/bestvideo+bestaudio/best`));
      args.push("--merge-output-format", preset.ext === "webm" ? "webm" : "mp4");
    } else {
      args.push("-f", shellQuote(`${preset.itag}/best`));
    }
  }

  const arch = opts.archiveOptions;
  if (arch) {
    if (arch.embedMetadata) args.push("--embed-metadata");
    if (arch.embedChapters) args.push("--embed-chapters");
    if (arch.embedThumbnail) args.push("--embed-thumbnail");
    if (arch.embedSubtitles) {
      args.push("--embed-subs", "--compat-options", "no-keep-subs");
      if (arch.subtitleLang) args.push("--sub-langs", shellQuote(arch.subtitleLang));
      args.push("--write-subs", "--write-auto-subs");
    }
    if (arch.removeSponsorblock) args.push("--sponsorblock-remove", "default");
    if (arch.splitChapters) args.push("--split-chapters");
  }

  if (opts.clipRange && opts.clipRange.end > opts.clipRange.start) {
    args.push("--download-sections", shellQuote(`*${opts.clipRange.start}-${opts.clipRange.end}`), "--force-keyframes-at-cuts");
  }

  if (opts.outputTemplate?.trim()) {
    args.push("-o", shellQuote(opts.outputTemplate.trim()));
  }

  args.push(shellQuote(opts.video.url));
  return args.join(" ");
}
