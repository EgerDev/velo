import { cleanYoutubeInput, parsePlaylistId, parseVideoId } from "./youtube-parse.ts";
import { parseChannelInput } from "./youtube-channel.ts";

export interface MediaChoice {
  id: string;
  label: string;
  ext: string;
  caption?: string;
}
export interface PublicMedia {
  lookupId: string;
  title: string;
  source: string;
  duration: number | null;
  choices: MediaChoice[];
}
export interface MediaClip {
  start: number;
  end: number;
}

// Return null only for inputs that belong to the YouTube flow. Even malformed
// links should produce a link error instead of being disclosed as a search.
export function externalLink(input: string): string | null {
  const raw = cleanYoutubeInput(input);
  if (parseVideoId(raw) || parsePlaylistId(raw) || parseChannelInput(raw)) return null;
  if (/^[a-z][\w+.-]*:\S|^\/\//i.test(raw) || /https?:\/\//i.test(raw))
    return raw.startsWith("//") ? "https:" + raw : raw;
  if (/^(?:[\w-]+\.)+[a-z]{2,}(?:[/?#:]|$)/i.test(raw)) return "https://" + raw;
  return null;
}

export function publicPage(link: string) {
  const url = new URL(link);
  if (
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    url.protocol !== "https:" ||
    url.port
  )
    return;
  const host = url.hostname.replace(/^www\./, "");
  const paths: Record<string, RegExp> = {
    "vimeo.com": /^\/(\d+)\/?$/,
    "dailymotion.com": /^\/video\/([a-z0-9]+)\/?$/i,
    "clips.twitch.tv": /^\/([\w-]+)\/?$/,
    "instagram.com": /^\/reel\/([\w-]+)\/?$/,
    "tiktok.com": /^\/@[\w.-]+\/video\/(\d+)\/?$/,
    "reddit.com": /^\/r\/\w+\/comments\/([a-z0-9]+)\/?$/i,
  };
  const id = paths[host]?.exec(url.pathname)?.[1];
  if (id) return { key: host + "/" + id, url: url.href };
}

// Strip external URLs before YouTube's free-text parser scans for embedded IDs.
export function splitMediaLinks(input: string) {
  const links = new Set<string>();
  const youtube = input.replace(
    /\b(?:https?:\/\/|(?:[\w-]+\.)+[a-z]{2,}\/)[^\s"'<>]+/gi,
    (token) => {
      const link = externalLink(token.replace(/[),.;]+$/, ""));
      if (link && /^https?:\/\/[^/]*@/i.test(link)) return " ";
      if (!link) return token;
      links.add(link);
      return " ";
    },
  );
  return { youtube, links: [...links] };
}
