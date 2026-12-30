import { create } from "zustand";
import { browserStorage } from "./browser-storage.ts";
import type { CaptionTrack, VideoPreset } from "./youtube-types.ts";

export type QualityCeiling = "best" | "4k" | "1080p" | "720p" | "480p" | "audio";
export type CodecPreference = "auto" | "H.264" | "VP9" | "AV1";
export type ThemePreference = "system" | "dark" | "landscape" | "light";
export type DensityPreference = "comfortable" | "compact";
export type AccentPalette = "amber" | "crimson" | "emerald" | "cobalt" | "violet";
export type FontScale = "sm" | "md" | "lg";

export type UserPreferences = {
  preferredMaxQuality: QualityCeiling;
  preferredCodec: CodecPreference;
  preferredCaptionLang: string;
  autoPasteFetch: boolean;
  defaultEmbedMetadata: boolean;
  defaultEmbedChapters: boolean;
  defaultEmbedThumbnail: boolean;
  defaultRemoveSponsorblock: boolean;
  theme: ThemePreference;
  density: DensityPreference;
  accentPalette: AccentPalette;
  fontScale: FontScale;
  highContrast: boolean;
  reducedMotion: boolean;
  completionSound: boolean;
  /** Estimated connection speed in Mbps for download ETA previews. */
  bandwidthMbps: number;
};

export const DEFAULT_PREFERENCES: UserPreferences = {
  preferredMaxQuality: "1080p",
  preferredCodec: "auto",
  preferredCaptionLang: "en",
  autoPasteFetch: false,
  defaultEmbedMetadata: false,
  defaultEmbedChapters: false,
  defaultEmbedThumbnail: false,
  defaultRemoveSponsorblock: false,
  theme: "dark",
  density: "comfortable",
  accentPalette: "amber",
  fontScale: "md",
  highContrast: false,
  reducedMotion: false,
  completionSound: true,
  bandwidthMbps: 50,
};

export const STORAGE_KEY = "velo-preferences:v1";

const QUALITY_VALUES = new Set<QualityCeiling>(["best", "4k", "1080p", "720p", "480p", "audio"]);
const CODEC_VALUES = new Set<CodecPreference>(["auto", "H.264", "VP9", "AV1"]);
const THEME_VALUES = new Set<ThemePreference>(["system", "dark", "landscape", "light"]);
const DENSITY_VALUES = new Set<DensityPreference>(["comfortable", "compact"]);
const ACCENT_VALUES = new Set<AccentPalette>(["amber", "crimson", "emerald", "cobalt", "violet"]);
const SCALE_VALUES = new Set<FontScale>(["sm", "md", "lg"]);

export function sanitizePreferences(raw: unknown): UserPreferences {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_PREFERENCES };
  const obj = raw as Record<string, unknown>;
  const bw = typeof obj.bandwidthMbps === "number" && Number.isFinite(obj.bandwidthMbps)
    ? Math.max(1, Math.min(10000, Math.round(obj.bandwidthMbps)))
    : DEFAULT_PREFERENCES.bandwidthMbps;
  return {
    preferredMaxQuality: QUALITY_VALUES.has(obj.preferredMaxQuality as QualityCeiling)
      ? (obj.preferredMaxQuality as QualityCeiling)
      : DEFAULT_PREFERENCES.preferredMaxQuality,
    preferredCodec: CODEC_VALUES.has(obj.preferredCodec as CodecPreference)
      ? (obj.preferredCodec as CodecPreference)
      : DEFAULT_PREFERENCES.preferredCodec,
    preferredCaptionLang:
      typeof obj.preferredCaptionLang === "string"
        ? obj.preferredCaptionLang.trim().slice(0, 12)
        : DEFAULT_PREFERENCES.preferredCaptionLang,
    autoPasteFetch: obj.autoPasteFetch === true,
    defaultEmbedMetadata: obj.defaultEmbedMetadata === true,
    defaultEmbedChapters: obj.defaultEmbedChapters === true,
    defaultEmbedThumbnail: obj.defaultEmbedThumbnail === true,
    defaultRemoveSponsorblock: obj.defaultRemoveSponsorblock === true,
    theme: THEME_VALUES.has(obj.theme as ThemePreference) ? (obj.theme as ThemePreference) : DEFAULT_PREFERENCES.theme,
    density: DENSITY_VALUES.has(obj.density as DensityPreference)
      ? (obj.density as DensityPreference)
      : DEFAULT_PREFERENCES.density,
    accentPalette: ACCENT_VALUES.has(obj.accentPalette as AccentPalette)
      ? (obj.accentPalette as AccentPalette)
      : DEFAULT_PREFERENCES.accentPalette,
    fontScale: SCALE_VALUES.has(obj.fontScale as FontScale)
      ? (obj.fontScale as FontScale)
      : DEFAULT_PREFERENCES.fontScale,
    highContrast: obj.highContrast === true,
    reducedMotion: obj.reducedMotion === true,
    completionSound: obj.completionSound !== false,
    bandwidthMbps: bw,
  };
}

export function readPreferences(storage = browserStorage()): UserPreferences {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    return sanitizePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function writePreferences(prefs: UserPreferences, storage = browserStorage()): boolean {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(sanitizePreferences(prefs)));
    return true;
  } catch {
    return false;
  }
}

/** Choose an existing caption track without requesting machine translation. */
export function pickCaptionTrack(
  tracks: CaptionTrack[],
  linkLanguage: string | null,
  preferredLanguage: string,
): CaptionTrack | undefined {
  for (const language of [linkLanguage, preferredLanguage, "en"]) {
    if (!language) continue;
    const code = language.toLowerCase();
    const match = tracks.find(track => track.languageCode.toLowerCase() === code)
      ?? tracks.find(track => track.languageCode.toLowerCase().startsWith(`${code}-`));
    if (match) return match;
  }
  return tracks[0];
}

const CEILING_HEIGHT: Record<Exclude<QualityCeiling, "audio">, number> = {
  best: 4320,
  "4k": 2160,
  "1080p": 1080,
  "720p": 720,
  "480p": 480,
};

/**
 * Smart Mode preset selection: honors the user's preferred quality ceiling and
 * codec preference while falling back gracefully when exact matches aren't offered.
 */
export function pickSmartPreset(presets: VideoPreset[], prefs: Pick<UserPreferences, "preferredMaxQuality" | "preferredCodec">): VideoPreset | null {
  if (!presets.length) return null;

  if (prefs.preferredMaxQuality === "audio") {
    const audio = presets.filter((p) => p.kind === "audio");
    if (audio.length) return audio[0];
  }

  const maxH = prefs.preferredMaxQuality === "audio" ? 1080 : CEILING_HEIGHT[prefs.preferredMaxQuality];
  const videoCandidates = presets.filter((p) => p.kind !== "audio" && (p.height ?? 0) <= maxH);
  const pool = videoCandidates.length ? videoCandidates : presets.filter((p) => p.kind !== "audio");
  if (!pool.length) return presets[0] ?? null;

  const sorted = [...pool].sort((a, b) => {
    const hDiff = (b.height ?? 0) - (a.height ?? 0);
    if (hDiff !== 0) return hDiff;
    if (prefs.preferredCodec !== "auto") {
      const aMatch = a.codec === prefs.preferredCodec ? 1 : 0;
      const bMatch = b.codec === prefs.preferredCodec ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
    }
    return (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0);
  });

  return sorted[0] ?? presets[0] ?? null;
}

type PreferencesState = UserPreferences & {
  update: (patch: Partial<UserPreferences>) => void;
  reset: () => void;
  hydrate: () => void;
};

export const usePreferencesStore = create<PreferencesState>((set) => ({
  ...readPreferences(),
  update: (patch) =>
    set(() => {
      const next = sanitizePreferences({ ...readPreferences(), ...patch });
      writePreferences(next);
      return next;
    }),
  reset: () =>
    set(() => {
      const next = { ...DEFAULT_PREFERENCES };
      writePreferences(next);
      return next;
    }),
  hydrate: () => set(() => readPreferences()),
}));
