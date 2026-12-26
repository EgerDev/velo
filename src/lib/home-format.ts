import { matchAudioTrack, mergedExt, sumSizes } from "./youtube-format.ts";
import type { AudioTrackSelection } from "./download-variant.ts";
import type { VideoFormat, VideoPreset } from "./youtube-types.ts";

function formatTrack(audio: VideoFormat) {
  const id = audio.formatId?.replace(/-dashy$/, "");
  return audio.kind === "audio" && id?.startsWith(`${audio.itag}-`)
    ? { language: audio.language, ids: { [audio.itag]: id } }
    : undefined;
}

export function formatAsPreset(format: VideoFormat, formats: VideoFormat[]): VideoPreset {
  if (format.kind === "video") {
    const audio = matchAudioTrack(format, formats);
    if (audio) {
      const ext = mergedExt(format);
      const isHls = format.itag === 96 || format.mime?.includes("m3u8");
      return {
        id: `fmt-${format.itag}`,
        itag: format.itag,
        exact: true,
        formatTrack: formatTrack(audio),
        audioItag: audio.itag,
        kind: "video",
        title: format.qualityLabel,
        hint: format.codec ?? format.mime,
        ext,
        codec: format.codec,
        size: sumSizes(format, audio),
        height: format.height,
        fps: format.fps,
        hasAudio: true,
        availability: isHls ? "hls" : "muxed",
        streamType: isHls ? "hls-stitch" : "dash-mux",
        recommended: false,
      };
    }
  }
  const isHls = format.itag === 96 || format.mime?.includes("m3u8") || format.ext === "m3u8";
  return {
    id: `fmt-${format.itag}`,
    itag: format.itag,
    exact: true,
    formatTrack: formatTrack(format),
    kind: format.kind,
    title: format.qualityLabel,
    hint: format.codec ?? format.mime,
    ext: format.ext,
    codec: format.codec,
    size: format.size,
    height: format.height,
    fps: format.fps,
    hasAudio: format.kind !== "video",
    availability: isHls ? "hls" : format.kind === "video" ? "restricted" : "ready",
    streamType: isHls ? "hls-stitch" : "direct",
    recommended: false,
  };
}

/**
 * An exact video preset names its audio itag from the original track. A
 * selected dub may not carry that itag, so pair with one it does have. The
 * video stream never changes.
 */
export function pairWithTrack(preset: VideoPreset, track?: AudioTrackSelection | null): VideoPreset {
  if (!preset.exact || !preset.audioItag || !track || track.ids[preset.audioItag]) return preset;
  const preferred = preset.ext === "webm" ? [251, 140] : [140, 251];
  const audioItag = [...preferred, ...Object.keys(track.ids).map(Number)].find((itag) => track.ids[itag]);
  return audioItag ? { ...preset, audioItag } : preset;
}
