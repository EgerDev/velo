import { cleanYoutubeInput } from "./youtube-parse.ts";

export const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
const HANDLE_RE = /^[A-Za-z0-9._-]{3,30}$/;

// Feed/channel lookups only work against the main site — music/nocookie hosts
// don't serve /channel or /@handle pages, so keep the allowlist tighter than youtube.ts.
const CHANNEL_HOSTS = new Set(["youtube.com", "m.youtube.com", "www.youtube.com"]);

export type ChannelRef =
  | { channelId: string }
  | { handle: string }
  | { user: string }
  | { vanity: string };

function asChannelUrl(raw: string): URL | null {
  const withProtocol = /^https?:\/\//i.test(raw) ? raw : raw.includes("youtube") ? `https://${raw}` : raw;
  try {
    const url = new URL(withProtocol);
    if (!CHANNEL_HOSTS.has(url.hostname.toLowerCase())) return null;
    return url;
  } catch {
    return null;
  }
}


function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseChannelInput(input: string): ChannelRef | null {
  const raw = cleanYoutubeInput(input);
  if (!raw) return null;

  if (CHANNEL_ID_RE.test(raw)) return { channelId: raw };

  if (raw.startsWith("@")) {
    const handle = raw.slice(1);
    return HANDLE_RE.test(handle) ? { handle } : null;
  }

  const url = asChannelUrl(raw);
  if (!url) return null;

  const parts = url.pathname.split("/").filter(Boolean).map(decodePathSegment);
  const head = parts[0] ?? "";

  if (head.startsWith("@")) {
    const handle = head.slice(1);
    return HANDLE_RE.test(handle) ? { handle } : null;
  }
  if (head === "channel") {
    const id = parts[1] ?? "";
    return CHANNEL_ID_RE.test(id) ? { channelId: id } : null;
  }
  // /user/ (legacy username) and /c/ (custom vanity) are DIFFERENT namespaces —
  // fetching a /c/ name through /user/ 404s for any channel whose vanity differs
  // from its legacy username, which is most of them.
  if (head === "user") {
    const user = parts[1] ?? "";
    return user ? { user } : null;
  }
  if (head === "c") {
    const vanity = parts[1] ?? "";
    return vanity ? { vanity } : null;
  }

  return null;
}

export function channelRefKey(ref: ChannelRef): string {
  if ("channelId" in ref) return `id:${ref.channelId}`;
  if ("handle" in ref) return `handle:${ref.handle.toLowerCase()}`;
  if ("user" in ref) return `user:${ref.user.toLowerCase()}`;
  return `vanity:${ref.vanity.toLowerCase()}`;
}

export function channelRefUrl(ref: ChannelRef): string {
  if ("channelId" in ref) return `https://www.youtube.com/channel/${ref.channelId}`;
  if ("handle" in ref) return `https://www.youtube.com/@${ref.handle}`;
  if ("user" in ref) return `https://www.youtube.com/user/${ref.user}`;
  return `https://www.youtube.com/c/${ref.vanity}`;
}
