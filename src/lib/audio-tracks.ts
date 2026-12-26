import type { VideoFormat } from "./youtube-types.ts";

export type AudioTrackRole = "original" | "dub" | "descriptive";

export type AudioTrack = {
  /** Stable grouping key (`${language}:${role}`) for React keys and comparisons. */
  key: string;
  language: string | null;
  role: AudioTrackRole;
  label: string;
  /** True when at least one entry carried a yt-dlp exact format id. */
  exact: boolean;
  /** Audio itag family → exact yt-dlp format id (`140-12`). Empty when unknown. */
  ids: Record<number, string>;
};

function roleOf(format: VideoFormat): AudioTrackRole {
  if (format.isDescriptive) return "descriptive";
  if (format.isOriginal) return "original";
  return "dub";
}

/** yt-dlp joins descriptive tracks as `en-US-desc`; that suffix is not BCP-47. */
function displayLanguage(language: string | null): string | null {
  if (!language) return null;
  return language.replace(/-desc$/i, "");
}

function languageName(language: string | null): string {
  const code = displayLanguage(language);
  if (!code) return "Original audio";
  try {
    const names = new Intl.DisplayNames(["en"], { type: "language" });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

export function audioTracksFromFormats(formats: readonly VideoFormat[]): AudioTrack[] {
  const groups = new Map<string, AudioTrack>();
  for (const format of formats) {
    if (format.kind !== "audio") continue;
    const role = roleOf(format);
    const key = `${format.language ?? ""}:${role}`;
    let track = groups.get(key);
    if (!track) {
      const base = languageName(format.language);
      const label =
        role === "original"
          ? format.language
            ? `${base} (original)`
            : base
          : role === "descriptive"
            ? `${base} (descriptive)`
            : base;
      track = { key, language: format.language, role, label, exact: false, ids: {} };
      groups.set(key, track);
    }
    if (format.formatId) {
      track.exact = true;
      track.ids[format.itag] ??= format.formatId.replace(/-dashy$/, "");
    }
  }
  const rank = (role: AudioTrackRole) => (role === "original" ? 0 : role === "dub" ? 1 : 2);
  return [...groups.values()].sort(
    (a, b) => rank(a.role) - rank(b.role) || a.label.localeCompare(b.label),
  );
}

/** Exact yt-dlp format id for one audio itag family, or null when unknown. */
export function resolveTrackForItag(track: AudioTrack, itag: number): string | null {
  return track.ids[itag] ?? null;
}


/** True when the video exposes more than one spoken-language/role audio variant. */
export function hasMultipleAudioTracks(formats: readonly VideoFormat[]): boolean {
  return audioTracksFromFormats(formats).length > 1;
}

function trackKey(format: VideoFormat): string {
  return `${format.itag}:${format.language ?? ""}:${roleOf(format)}`;
}

/**
 * Copy exact yt-dlp format ids onto the matching innertube audio entries.
 *
 * Innertube lists the same multi-track matrix yt-dlp does (language + role per
 * entry) but not yt-dlp's enumerated ids, and those ids are the only exact
 * download selector. Matching by itag+language+role keeps the innertube
 * entries (sizes, bitrates) while gaining the exact ids; entries without a
 * yt-dlp counterpart pass through unchanged.
 */
export function mergeTrackFormatIds(
  innertube: readonly VideoFormat[],
  ytdlp: readonly VideoFormat[],
): VideoFormat[] {
  const exactByKey = new Map<string, string>();
  for (const format of ytdlp) {
    if (format.kind !== "audio" || !format.formatId) continue;
    exactByKey.set(trackKey(format), format.formatId);
  }
  return innertube.map((format) => {
    if (format.formatId || format.kind !== "audio") return format;
    const exact = exactByKey.get(trackKey(format));
    return exact ? { ...format, formatId: exact } : format;
  });
}


/**
 * The wire shape for one exact track choice, or null when exact ids are
 * unknown. Shipping a partial selection would reintroduce the arbitrary-track
 * problem it exists to solve, so vague tracks fall back to the default path.
 */
export function trackSelectionForDownload(
  track: AudioTrack,
): { language: string | null; ids: Record<number, string> } | null {
  if (!track.exact || !Object.keys(track.ids).length) return null;
  // The original track needs no exact id: bare selectors already resolve to it
  // (yt-dlp sorts language_preference 10 first), and pinning it would only
  // replace cheap premuxed streams with a needless DASH mux.
  if (track.role === "original") return null;
  return { language: track.language, ids: { ...track.ids } };
}
