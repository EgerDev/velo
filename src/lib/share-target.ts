import { extractYoutubeLinks } from "./bulk-download.ts";
import { youtubeWatchUrl } from "./youtube.ts";

export function deepLinkFromSearchParams(params: Pick<URLSearchParams, "get">): string | null {
  const direct = params.get("v") || params.get("url") || params.get("q");
  if (direct?.trim()) return direct;
  const text = params.get("text");
  if (!text?.trim()) return null;
  const extracted = extractYoutubeLinks(text);
  const videoId = extracted.videoIds[0];
  if (videoId) return youtubeWatchUrl(videoId);
  const playlistId = extracted.playlistIds[0];
  if (playlistId) return `https://www.youtube.com/playlist?list=${playlistId}`;
  const channelInput = extracted.channelInputs[0];
  if (channelInput) return channelInput;
  return text;
}
