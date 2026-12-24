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

export function archivedHistoryArtifact(item: {
  title: string;
  lastExt: string;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: { language: string | null; ids: Record<number, string> };
}): {
  filename: string;
  cacheVariant: string;
  postprocess: ArchivePostprocessOptions | undefined;
} {
  const normalized = normalizeArchivePostprocess(item.postprocess);
  // Composed exactly like downloadCacheVariant (track first, postprocess
  // second, `|` joined). Duplicated here because download-variant imports this
  // module — the dependency cannot run the other way.
  const parts: string[] = [];
  const firstTrackId = item.audioTrack
    ? Object.entries(item.audioTrack.ids).sort(([a], [b]) => Number(a) - Number(b))[0]?.[1]
    : undefined;
  if (firstTrackId) parts.push(`tr:${firstTrackId}`);
  const postprocessVariant = archivePostprocessCacheVariant(normalized);
  if (postprocessVariant) parts.push(postprocessVariant);
  return {
    filename: archiveDownloadFilename(item.title, item.lastExt || "mp4", normalized),
    cacheVariant: parts.join("|"),
    postprocess: hasArchivePostprocess(normalized) ? normalized : undefined,
  };
}
