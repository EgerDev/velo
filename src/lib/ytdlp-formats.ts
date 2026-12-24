import type { MediaKind, VideoFormat } from "./youtube.ts";
import { codecFromMime } from "./youtube.ts";

export type YtDlpJsonFormat = {
  format_id?: string;
  vcodec?: string;
  acodec?: string;
  ext?: string;
  height?: number;
  fps?: number;
  filesize?: number | null;
  filesize_approx?: number | null;
  tbr?: number;
  protocol?: string;
  language?: string | null;
  format_note?: string;
  language_preference?: number;
};

function ytdlpCodec(vcodec?: string, acodec?: string): string | null {
  const source = `${vcodec ?? ""} ${acodec ?? ""}`.toLowerCase();
  if (source.includes("avc1") || source.includes("avc3") || source.includes("h264")) return "H.264";
  if (source.includes("av01") || source.includes("av1")) return "AV1";
  if (source.includes("vp9") || source.includes("vp09")) return "VP9";
  if (source.includes("hev1") || source.includes("hvc1") || source.includes("h265")) return "H.265";
  if (source.includes("mp4a") || source.includes("aac")) return "AAC";
  if (source.includes("opus")) return "Opus";
  return codecFromMime(source);
}

export function ytdlpJsonToFormats(formats: YtDlpJsonFormat[]): VideoFormat[] {
  const out: VideoFormat[] = [];
  for (const raw of formats) {
    const itag = Number(String(raw.format_id ?? "").split("-")[0]);
    if (!Number.isInteger(itag) || itag <= 0) continue;
    if (raw.ext === "mhtml" || raw.protocol === "mhtml") continue;
    const hasVideo = Boolean(raw.vcodec && raw.vcodec !== "none");
    const hasAudio = Boolean(raw.acodec && raw.acodec !== "none");
    if (!hasVideo && !hasAudio) continue;
    const kind: MediaKind = hasAudio && hasVideo ? "av" : hasAudio ? "audio" : "video";
    const height = hasVideo && raw.height ? raw.height : null;
    const ext = raw.ext || (hasVideo ? "mp4" : "m4a");
    const codec = ytdlpCodec(raw.vcodec, raw.acodec);
    // yt-dlp carries the audio track's role in `format_note` ("original",
    // "Dubbed (auto)", "descriptive"). Hardcoding every track as original left
    // `matchAudioTrack`'s dub penalties inert, so a slightly higher-bitrate
    // auto-dub outranked the real audio.
    const note = (raw.format_note ?? "").toLowerCase();
    const preference = raw.language_preference;
    // Current yt-dlp marks roles in language_preference (10 original, -10
    // descriptive) and notes like "English (US) original (default)"; older
    // builds spelled out "Dubbed (auto)". A non-original spoken-language track
    // is a dub even when nothing says so — that is what multi-track means.
    const isDescriptive = note.includes("descriptive") || preference === -10;
    const isOriginal =
      note.includes("original") ||
      preference === 10 ||
      (!isDescriptive && !note.includes("dubbed") && preference !== -1 && preference !== 1);
    const isAutoDubbed = note.includes("dubbed (auto)");
    const isDubbed = !isOriginal && !isDescriptive;
    out.push({
      itag,
      formatId: String(raw.format_id ?? itag),
      kind,
      qualityLabel: height ? `${height}p` : hasAudio ? "Audio" : "Video",
      height,
      fps: raw.fps ?? null,
      ext,
      mime:
        ext === "webm"
          ? hasVideo
            ? "video/webm"
            : "audio/webm"
          : hasVideo
            ? "video/mp4"
            : "audio/mp4",
      codec,
      bitrate: Math.round((raw.tbr ?? 0) * 1000),
      size: raw.filesize ?? raw.filesize_approx ?? null,
      hasAudio,
      hasVideo,
      language: raw.language ?? null,
      isOriginal,
      isDubbed,
      isAutoDubbed,
      isDescriptive,
      isSecondary: false,
    });
  }
  return dedupeByItag(out);
}

/**
 * Collapse exact duplicates of one track while keeping distinct tracks alive.
 *
 * Multi-track videos enumerate variants as `140-0`, `140-1`, … — one per
 * language/role — and those exact ids are the only way to download the track
 * the user actually picked. The old itag-keyed dedupe kept one arbitrary
 * variant; keying by format id preserves every track while still collapsing
 * protocol duplicates (`140-12` vs `140-12-dashy`) of the same stream.
 */
function dedupeByItag(formats: VideoFormat[]): VideoFormat[] {
  const best = new Map<string, VideoFormat>();
  for (const format of formats) {
    const baseId = (format.formatId ?? String(format.itag)).replace(/-dashy$/, "");
    const key = `${baseId}:${format.kind}`;
    const prev = best.get(key);
    if (!prev) {
      best.set(key, format);
      continue;
    }
    // Prefer the plain-protocol entry and the better-documented bitrate.
    const prevDashy = (prev.formatId ?? "").endsWith("-dashy") ? 1 : 0;
    const nextDashy = (format.formatId ?? "").endsWith("-dashy") ? 1 : 0;
    if (nextDashy < prevDashy || (nextDashy === prevDashy && format.bitrate > prev.bitrate)) {
      best.set(key, format);
    }
  }
  return [...best.values()];
}
