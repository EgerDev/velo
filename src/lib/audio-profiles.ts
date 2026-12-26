/**
 * Audio encode profiles — the browser-side counterpart to yt-final's
 * `--audio-codec` / `--audio-bitrate` / `--loudnorm` flags.
 *
 * Pure argument-building only: no ffmpeg instance, no DOM, no I/O, so the whole
 * decision surface is unit-testable. `audio-encoder.ts` runs these args through
 * ffmpeg.wasm.
 */

import { fileBasename } from "./safe-filename.ts";

export type AudioProfileId =
  | "mp3_320"
  | "mp3_v0"
  | "mp3_192"
  | "m4a_256"
  | "opus_192"
  | "ogg_q6"
  | "alac"
  | "flac"
  | "wav24"
  | "copy";

export type AudioProfile = {
  id: AudioProfileId;
  label: string;
  /** One line on what this is for — shown under the label. */
  description: string;
  /** Output container/extension, or null when it follows the source (copy). */
  ext: string | null;
  mime: string;
  /** ffmpeg codec/bitrate args, excluding filters, metadata and I/O. */
  codecArgs: string[];
  lossless: boolean;
  /** Re-encoding profiles can carry a loudness filter; a stream copy cannot. */
  canFilter: boolean;
  supportsCoverArt: boolean;
  /** Rough bytes-per-second of output, for size estimates. null = follows source. */
  approxBytesPerSec: number | null;
};

export const AUDIO_PROFILES: AudioProfile[] = [
  {
    id: "mp3_320",
    label: "MP3 320",
    description: "Constant 320 kbps — plays on anything",
    ext: "mp3",
    mime: "audio/mpeg",
    codecArgs: ["-c:a", "libmp3lame", "-b:a", "320k"],
    lossless: false,
    canFilter: true,
    supportsCoverArt: true,
    approxBytesPerSec: 40_000,
  },
  {
    id: "mp3_v0",
    label: "MP3 V0",
    description: "Variable ~245 kbps — transparent, smaller files",
    ext: "mp3",
    mime: "audio/mpeg",
    codecArgs: ["-c:a", "libmp3lame", "-q:a", "0"],
    lossless: false,
    canFilter: true,
    supportsCoverArt: true,
    approxBytesPerSec: 30_600,
  },
  {
    id: "mp3_192",
    label: "MP3 192",
    description: "192 kbps MP3 — lean size for podcasts & lectures",
    ext: "mp3",
    mime: "audio/mpeg",
    codecArgs: ["-c:a", "libmp3lame", "-b:a", "192k"],
    lossless: false,
    canFilter: true,
    supportsCoverArt: true,
    approxBytesPerSec: 24_000,
  },
  {
    id: "m4a_256",
    label: "AAC 256",
    description: "256 kbps M4A — Apple and mobile native",
    ext: "m4a",
    mime: "audio/mp4",
    codecArgs: ["-c:a", "aac", "-b:a", "256k"],
    lossless: false,
    canFilter: true,
    supportsCoverArt: true,
    approxBytesPerSec: 32_000,
  },
  {
    id: "opus_192",
    label: "Opus 192",
    description: "192 kbps Opus — best quality per byte",
    ext: "opus",
    mime: "audio/opus",
    codecArgs: ["-c:a", "libopus", "-b:a", "192k"],
    lossless: false,
    canFilter: true,
    supportsCoverArt: false,
    approxBytesPerSec: 24_000,
  },
  {
    id: "ogg_q6",
    label: "OGG Vorbis",
    description: "Q6 ~192 kbps OGG — open format for games & Linux",
    ext: "ogg",
    mime: "audio/ogg",
    codecArgs: ["-c:a", "libvorbis", "-q:a", "6"],
    lossless: false,
    canFilter: true,
    supportsCoverArt: false,
    approxBytesPerSec: 24_000,
  },
  {
    id: "alac",
    label: "ALAC (Apple)",
    description: "Apple Lossless M4A — lossless for Apple Music & iOS",
    ext: "m4a",
    mime: "audio/mp4",
    codecArgs: ["-c:a", "alac"],
    lossless: true,
    canFilter: true,
    supportsCoverArt: true,
    approxBytesPerSec: 96_000,
  },
  {
    id: "flac",
    label: "FLAC",
    description: "Lossless compression — archival",
    ext: "flac",
    mime: "audio/flac",
    codecArgs: ["-c:a", "flac", "-compression_level", "5"],
    lossless: true,
    canFilter: true,
    supportsCoverArt: true,
    // ~50% of 16-bit stereo PCM.
    approxBytesPerSec: 88_200,
  },
  {
    id: "wav24",
    label: "WAV 24-bit",
    description: "Uncompressed PCM — hand to an editor or DAW",
    ext: "wav",
    mime: "audio/wav",
    codecArgs: ["-c:a", "pcm_s24le"],
    lossless: true,
    canFilter: true,
    supportsCoverArt: false,
    // 48 kHz × 3 bytes × 2 channels.
    approxBytesPerSec: 288_000,
  },
  {
    id: "copy",
    label: "Original",
    description: "No re-encode — YouTube's own audio, untouched",
    ext: null,
    mime: "audio/mp4",
    codecArgs: ["-c:a", "copy"],
    lossless: true,
    canFilter: false,
    supportsCoverArt: false,
    approxBytesPerSec: null,
  },
];

export function getAudioProfile(id: AudioProfileId): AudioProfile {
  const profile = AUDIO_PROFILES.find((p) => p.id === id);
  if (!profile) throw new TypeError(`Unknown audio profile: ${id}`);
  return profile;
}

export type LoudnessTarget = {
  /** Integrated loudness in LUFS, or null for "leave levels alone". */
  lufs: number | null;
  label: string;
  description: string;
};

/** Targets match the platforms people actually deliver to (yt-final: -14 web, -16 podcast). */
export const LOUDNESS_TARGETS: LoudnessTarget[] = [
  { lufs: null, label: "Off", description: "Keep the original levels" },
  { lufs: -14, label: "-14 LUFS", description: "Streaming and web (YouTube, Spotify)" },
  { lufs: -16, label: "-16 LUFS", description: "Podcast and spoken word" },
  { lufs: -23, label: "-23 LUFS", description: "Broadcast (EBU R128)" },
];

export function isLoudnessTarget(lufs: number | null): boolean {
  return LOUDNESS_TARGETS.some((target) => target.lufs === lufs);
}

/**
 * Single-pass `loudnorm`. A two-pass measure-then-apply is more exact, but it
 * doubles the decode over a wasm build, and for a whole track the dynamic pass
 * lands within a fraction of a LU — not worth the wait in a browser.
 * `-1.5 dBTP` true peak leaves headroom for lossy codecs to overshoot.
 */
export function loudnormFilter(lufs: number): string {
  return `loudnorm=I=${lufs}:TP=-1.5:LRA=11`;
}

export function safeAudioStem(title: string): string {
  return fileBasename(title, "audio", 80).replace(/ /g, "_");
}

/** Extension for a profile's output; `copy` keeps the source container. */
export function outputExt(profile: AudioProfile, sourceExt: string): string {
  if (profile.ext) return profile.ext;
  const clean = (sourceExt || "").replace(/^\./, "").toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(clean) ? clean : "m4a";
}

export function outputFilename(title: string, profile: AudioProfile, sourceExt: string): string {
  return `${safeAudioStem(title)}.${outputExt(profile, sourceExt)}`;
}

export type AudioMetadata = {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  date?: string | null;
  track?: string | null;
  genre?: string | null;
  composer?: string | null;
  /** Free-form; lands in the comment tag. */
  comment?: string | null;
};

export type AudioSampleRate = 44100 | 48000 | null;

export type AudioProcessingOptions = {
  /** Optional local trim start in seconds. */
  trimStartSec?: number | null;
  /** Optional local trim end in seconds. */
  trimEndSec?: number | null;
  /** Fade-in duration in seconds (0 = off). */
  fadeInSec?: number | null;
  /** Fade-out duration in seconds (0 = off). Requires durationSec or trimEndSec. */
  fadeOutSec?: number | null;
  /** Source duration in seconds (used to position fade-out accurately). */
  durationSec?: number | null;
  /** Playback tempo multiplier between 0.5 and 2.0 (1 = normal). */
  tempo?: number | null;
  /** Independent pitch shift in semitones (-6 to +6, 0 = off). */
  pitchSemitones?: number | null;
  /** Low-shelf bass boost/cut in dB (-12 to +12, 0 = off). */
  bassDb?: number | null;
  /** High-shelf treble boost/cut in dB (-12 to +12, 0 = off). */
  trebleDb?: number | null;
  /** Dynamic range compressor for late-night listening. */
  nightCompressor?: boolean;
  /** True-peak limiter at -1 dBTP. */
  peakNormalize?: boolean;
  /** Podcast/voice enhancer: highpass 80 Hz + lowpass 12 kHz + gentle compression. */
  voiceClarity?: boolean;
  /** Trim leading silence below -45 dB. */
  trimSilence?: boolean;
  /** Downmix to mono (1 channel) — cuts spoken-word size roughly in half. */
  mono?: boolean;
  /** Optional output sample rate (44100 or 48000 Hz). */
  sampleRate?: AudioSampleRate;
};

export type AudioMasteringPreset = {
  id: string;
  label: string;
  description: string;
  profileId: AudioProfileId;
  loudnessLufs: number | null;
  processing: Partial<AudioProcessingOptions>;
};

export const AUDIO_MASTERING_PRESETS: AudioMasteringPreset[] = [
  {
    id: "podcast",
    label: "Podcast Ready",
    description: "-16 LUFS, voice clarity, mono & trim silence",
    profileId: "mp3_192",
    loudnessLufs: -16,
    processing: { voiceClarity: true, trimSilence: true, mono: true, tempo: 1, pitchSemitones: 0, bassDb: 0, trebleDb: 2 },
  },
  {
    id: "music",
    label: "Music Master",
    description: "MP3 320, -14 LUFS & -1 dBTP limiter",
    profileId: "mp3_320",
    loudnessLufs: -14,
    processing: { voiceClarity: false, mono: false, peakNormalize: true, bassDb: 1, trebleDb: 1, tempo: 1, pitchSemitones: 0 },
  },
  {
    id: "night",
    label: "Night Listening",
    description: "Warmth + dynamic compressor to tame loud spikes",
    profileId: "m4a_256",
    loudnessLufs: -16,
    processing: { nightCompressor: true, bassDb: 2, trebleDb: -2, voiceClarity: false, mono: false },
  },
  {
    id: "study",
    label: "Study 1.25×",
    description: "1.25× speed + voice clarity for lectures",
    profileId: "opus_192",
    loudnessLufs: -16,
    processing: { tempo: 1.25, voiceClarity: true, mono: true, trimSilence: true },
  },
  {
    id: "ringtone",
    label: "30s Ringtone",
    description: "First 30s AAC with 1s fade in/out",
    profileId: "m4a_256",
    loudnessLufs: -14,
    processing: { trimStartSec: 0, trimEndSec: 30, fadeInSec: 1, fadeOutSec: 1, peakNormalize: true },
  },
];

export type BuildAudioArgsOptions = {
  profileId: AudioProfileId;
  inputName: string;
  outputName: string;
  /** Integrated-loudness target, or null to skip normalization. */
  loudnessLufs?: number | null;
  /** Filename of a cover image already written into the ffmpeg FS. */
  coverName?: string | null;
  metadata?: AudioMetadata;
  processing?: AudioProcessingOptions;
};

/**
 * Build the ffmpeg argv for one audio conversion.
 *
 * Two rules are load-bearing and enforced here rather than at the call site:
 * a stream copy cannot be filtered (so loudness/EQ/tempo/fade/mono/sample-rate
 * are dropped for `copy`), and cover art is only mapped for containers that carry it.
 */
export function buildAudioArgs(options: BuildAudioArgsOptions): string[] {
  const profile = getAudioProfile(options.profileId);
  const { inputName, outputName } = options;
  if (!inputName || !outputName) throw new TypeError("buildAudioArgs needs input and output names");

  const lufs = options.loudnessLufs ?? null;
  if (lufs != null && !isLoudnessTarget(lufs)) {
    throw new TypeError(`Unsupported loudness target: ${lufs}`);
  }
  const proc = options.processing ?? {};
  const trimStart =
    typeof proc.trimStartSec === "number" && Number.isFinite(proc.trimStartSec) && proc.trimStartSec > 0
      ? Math.floor(proc.trimStartSec)
      : null;
  const trimEnd =
    typeof proc.trimEndSec === "number" && Number.isFinite(proc.trimEndSec) && proc.trimEndSec > (trimStart ?? 0)
      ? Math.floor(proc.trimEndSec)
      : null;

  const withCover = Boolean(options.coverName) && profile.supportsCoverArt;

  const args: string[] = [];
  if (trimStart != null) args.push("-ss", String(trimStart));
  if (trimEnd != null) args.push("-to", String(trimEnd));
  args.push("-i", inputName);
  if (withCover) args.push("-i", options.coverName as string);

  if (withCover) {
    // Explicit mapping, else ffmpeg picks one "best" stream and drops the art.
    args.push("-map", "0:a", "-map", "1:v", "-c:v", "copy", "-disposition:v", "attached_pic");
  } else {
    args.push("-map", "0:a", "-vn");
  }

  // A filter graph forces a decode/encode; `-c:a copy` cannot honour one.
  if (profile.canFilter) {
    const filters: string[] = [];
    if (proc.trimSilence) {
      filters.push("silenceremove=start_periods=1:start_threshold=-45dB:detection=peak");
    }
    if (proc.voiceClarity) {
      filters.push("highpass=f=80", "lowpass=f=12000", "acompressor=threshold=-18dB:ratio=3:attack=5:release=100");
    }
    const bassDb = typeof proc.bassDb === "number" && Number.isFinite(proc.bassDb) ? Math.max(-12, Math.min(12, Math.round(proc.bassDb))) : 0;
    if (bassDb !== 0) {
      filters.push(`bass=g=${bassDb}:f=100:w=0.6`);
    }
    const trebleDb = typeof proc.trebleDb === "number" && Number.isFinite(proc.trebleDb) ? Math.max(-12, Math.min(12, Math.round(proc.trebleDb))) : 0;
    if (trebleDb !== 0) {
      filters.push(`treble=g=${trebleDb}:f=4000:w=0.6`);
    }
    if (proc.nightCompressor) {
      filters.push("acompressor=threshold=-22dB:ratio=4:attack=10:release=180:makeup=3");
    }
    const pitch = typeof proc.pitchSemitones === "number" && Number.isFinite(proc.pitchSemitones)
      ? Math.max(-6, Math.min(6, Math.round(proc.pitchSemitones)))
      : 0;
    const tempo = typeof proc.tempo === "number" && Number.isFinite(proc.tempo)
      ? Math.max(0.5, Math.min(2, proc.tempo))
      : 1;
    let remainingTempo = tempo;
    if (pitch !== 0) {
      const baseRate = proc.sampleRate ?? 48000;
      const shiftedRate = Math.round(baseRate * 2 ** (pitch / 12));
      // asetrate reinterprets samples, so establish the assumed rate first.
      filters.push(`aresample=${baseRate}`, `asetrate=${shiftedRate}`, `aresample=${baseRate}`);
      remainingTempo *= baseRate / shiftedRate;
    }
    // Pitch compensation can push the tempo beyond one 0.5–2x stage.
    if (remainingTempo < 0.5 || remainingTempo > 2) {
      const stage = remainingTempo < 0.5 ? 0.5 : 2;
      filters.push(`atempo=${stage}`);
      remainingTempo /= stage;
    }
    if (remainingTempo !== 1) filters.push(`atempo=${remainingTempo}`);
    const fadeIn = typeof proc.fadeInSec === "number" && Number.isFinite(proc.fadeInSec) && proc.fadeInSec > 0 ? proc.fadeInSec : 0;
    if (fadeIn > 0) {
      filters.push(`afade=t=in:st=0:d=${Math.min(30, fadeIn)}`);
    }
    const fadeOut = typeof proc.fadeOutSec === "number" && Number.isFinite(proc.fadeOutSec) && proc.fadeOutSec > 0 ? proc.fadeOutSec : 0;
    if (fadeOut > 0) {
      const span =
        trimEnd != null
          ? trimEnd - (trimStart ?? 0)
          : typeof proc.durationSec === "number" && proc.durationSec > 0
            ? Math.max(0, proc.durationSec - (trimStart ?? 0))
            : null;
      if (span != null && span > fadeOut) {
        const scaledSpan = span / tempo;
        const st = Math.max(0, Math.round((scaledSpan - fadeOut) * 100) / 100);
        filters.push(`afade=t=out:st=${st}:d=${Math.min(30, fadeOut)}`);
      }
    }
    if (lufs != null) {
      filters.push(loudnormFilter(lufs));
    }
    if (proc.peakNormalize) {
      filters.push("alimiter=limit=0.891:attack=5:release=50");
    }
    if (filters.length > 0) args.push("-af", filters.join(","));
    if (proc.mono) args.push("-ac", "1");
    if (proc.sampleRate === 44100 || proc.sampleRate === 48000) {
      args.push("-ar", String(proc.sampleRate));
    }
  }

  args.push(...profile.codecArgs);

  const meta = options.metadata ?? {};
  for (const [key, value] of [
    ["title", meta.title],
    ["artist", meta.artist],
    ["album", meta.album],
    ["date", meta.date],
    ["track", meta.track],
    ["genre", meta.genre],
    ["composer", meta.composer],
    ["comment", meta.comment],
  ] as const) {
    if (value) args.push("-metadata", `${key}=${value}`);
  }

  // ID3v2.3 is the version Windows Explorer and older players actually read.
  if (outputName.toLowerCase().endsWith(".mp3")) args.push("-id3v2_version", "3");

  args.push("-y", outputName);
  return args;
}

/**
 * Rough output size for a duration, so the UI can warn before someone converts
 * a three-hour podcast to 24-bit WAV. Returns null when unknowable (copy, or no
 * duration) — a null must never be rendered as "0 bytes".
 */
export function estimateOutputBytes(
  profileId: AudioProfileId,
  durationSec: number | null | undefined,
  sourceBytes?: number | null,
): number | null {
  const profile = getAudioProfile(profileId);
  if (profile.approxBytesPerSec == null) return sourceBytes ?? null;
  if (durationSec == null || !Number.isFinite(durationSec) || durationSec <= 0) return null;
  return Math.round(durationSec * profile.approxBytesPerSec);
}

/** Format a copy-ready local CLI ffmpeg command preview for Audio Studio. */
export function formatAudioCliPreview(options: BuildAudioArgsOptions): string {
  const args = buildAudioArgs(options).map((a) =>
    /[\s"'$`\\]/.test(a) ? `"${a.replace(/(["\\$`])/g, "\\$1")}"` : a,
  );
  return `ffmpeg ${args.join(" ")}`;
}

/** Profiles whose output would exceed this are worth a heads-up in the UI. */
export const LARGE_OUTPUT_BYTES = 500 * 1024 * 1024;
