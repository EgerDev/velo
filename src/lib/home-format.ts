import { matchAudioTrack, mergedExt, sumSizes } from "./youtube-format.ts";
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
