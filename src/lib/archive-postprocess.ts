import { clipFilename, type MediaSections } from "./clip-range.ts";
import type { AudioTrackSelection } from "./download-variant.ts";
import { sanitizeSubLang } from "./ytdlp-subs.ts";

export type ArchivePostprocessOptions = {
  embedMetadata: boolean;
  embedChapters: boolean;
  embedThumbnail: boolean;
  embedSubtitles: boolean;
  subtitleLang: string | null;
  subtitleAuto: boolean;
  removeSponsorblock: boolean;
  splitChapters: boolean;
};

type ArchiveCaption = {
  languageCode: string;
  kind: "asr" | "manual";
  languageName?: string;
  vssId?: string;
  translatable?: boolean;
};

function captionPreference(caption: ArchiveCaption): number {
  const lang = caption.languageCode.toLowerCase();
  if (caption.kind === "manual" && (lang === "en" || lang.startsWith("en-"))) return 0;
  if (caption.kind === "manual") return 1;
  if (lang === "en" || lang.startsWith("en-")) return 2;
  return 3;
}

export function defaultArchivePostprocessOptions(captions: readonly ArchiveCaption[] = []): ArchivePostprocessOptions {
  const track = captions
    .slice()
    .sort((a, b) => captionPreference(a) - captionPreference(b))[0];
  return {
    embedMetadata: false,
    embedChapters: false,
    embedThumbnail: false,
    embedSubtitles: false,
    subtitleLang: track?.languageCode ?? null,
    subtitleAuto: track?.kind === "asr",
    removeSponsorblock: false,
    splitChapters: false,
  };
}

export function normalizeArchivePostprocess(
  input?: Partial<ArchivePostprocessOptions> | null,
): ArchivePostprocessOptions {
  const embedSubtitles = input?.embedSubtitles === true;
  return {
    embedMetadata: input?.embedMetadata === true,
    embedChapters: input?.embedChapters === true,
    embedThumbnail: input?.embedThumbnail === true,
    embedSubtitles,
    subtitleLang: embedSubtitles ? sanitizeSubLang(input?.subtitleLang ?? "en").toLowerCase() : null,
    subtitleAuto: embedSubtitles && input?.subtitleAuto === true,
    removeSponsorblock: input?.removeSponsorblock === true,
    splitChapters: input?.splitChapters === true,
  };
}

export function hasArchivePostprocess(input?: Partial<ArchivePostprocessOptions> | null): boolean {
  const value = normalizeArchivePostprocess(input);
  return Boolean(
    value.embedMetadata ||
      value.embedChapters ||
      value.embedThumbnail ||
      value.embedSubtitles ||
      value.removeSponsorblock ||
      value.splitChapters,
  );
}

export function archivePostprocessCacheVariant(input?: Partial<ArchivePostprocessOptions> | null): string {
  const value = normalizeArchivePostprocess(input);
  const parts: string[] = [];
  if (value.embedMetadata) parts.push("meta");
  if (value.embedChapters) parts.push("chapters");
  if (value.embedThumbnail) parts.push("thumb");
  if (value.embedSubtitles) parts.push(`subs-${value.subtitleLang ?? "en"}-${value.subtitleAuto ? "auto" : "manual"}`);
  if (value.removeSponsorblock) parts.push("sponsor");
  if (value.splitChapters) parts.push("split");
  return parts.join("+");
}

export function archiveOptionsForPresetKind(
  options: ArchivePostprocessOptions,
  kind: "av" | "audio" | "video",
): ArchivePostprocessOptions {
  if (kind !== "audio" || !options.embedSubtitles) return options;
  return { ...options, embedSubtitles: false };
}


export function archiveOptionAvailability(opts: {
  captionCount: number;
  hasChapters: boolean;
  isAudio: boolean;
}): {
  embedSubtitles: boolean;
  embedChapters: boolean;
  splitChapters: boolean;
  message: string | null;
} {
  const embedSubtitles = opts.captionCount > 0 && !opts.isAudio;
  const embedChapters = opts.hasChapters;
  const splitChapters = opts.hasChapters;
  let message: string | null = null;
  if (!embedSubtitles && !embedChapters) {
    message = opts.isAudio && opts.captionCount > 0
      ? "Subtitles cannot be embedded in audio-only files."
      : "No captions or chapters are available for this video.";
  }
  return { embedSubtitles, embedChapters, splitChapters, message };
}

export function archiveOutputExt(
  presetExt: string,
  input?: Partial<ArchivePostprocessOptions> | null,
): string {
  return normalizeArchivePostprocess(input).splitChapters ? "zip" : presetExt;
}

export function archiveDownloadFilename(
  title: string,
  presetExt: string,
  input?: Partial<ArchivePostprocessOptions> | null,
): string {
  return normalizeArchivePostprocess(input).splitChapters
    ? `${title} - chapters.zip`
    : `${title}.${presetExt}`;
}

type ArtifactOptions = {
  postprocess?: Partial<ArchivePostprocessOptions> | null;
  audioTrack?: AudioTrackSelection | null;
  clip?: MediaSections;
  exact?: boolean;
  audioItag?: number;
};

// Shared by the writer and Recent. Browser keys include the delivered container,
// leaving ambiguous pre-range copies unreachable until normal eviction.
export function downloadCacheVariant(opts: ArtifactOptions & { ext?: string }): string {
  const parts: string[] = [];
  if (opts.ext) parts.push(`v2:${opts.ext.toLowerCase()}`);
  if (opts.exact) parts.push(`exact:${opts.audioItag ?? "direct"}`);
  else if (opts.ext && opts.audioItag) parts.push(`audio:${opts.audioItag}`);
  if (opts.clip) parts.push(`clip:${opts.clip.start}-${opts.clip.end}`);
  if (opts.audioTrack) {
    const ids = Object.values(opts.audioTrack.ids);
    if (ids.length) parts.push(`tr:${ids.join(",")}:${opts.audioTrack.language ?? ""}`);
  }
  const processing = !opts.clip && archivePostprocessCacheVariant(opts.postprocess);
  if (processing) parts.push(processing);
  return parts.join("|");
}

export function archivedHistoryArtifact(item: ArtifactOptions & {
  title: string;
  lastExt: string;
}) {
  const normalized = normalizeArchivePostprocess(item.clip ? null : item.postprocess);
  const ext = item.lastExt || "mp4";
  return {
    filename: item.clip
      ? clipFilename(item.title, ext, item.clip)
      : archiveDownloadFilename(item.title, ext, normalized),
    cacheVariant: downloadCacheVariant({ ...item, ext }),
    postprocess: hasArchivePostprocess(normalized) ? normalized : undefined,
  };
}
