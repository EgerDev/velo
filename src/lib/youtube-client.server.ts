import { Innertube, Platform } from "youtubei.js";
import { proxiedFetch } from "@/lib/user-proxy.server";
import type { MetadataSessionOptions } from "@/lib/ytdlp-auth";
import { sharedMetadataCacheKey } from "@/lib/metadata-cache-policy";
import { createPlayerScriptCache } from "@/lib/player-script-cache";

// eslint-disable-next-line no-new-func -- youtubei.js deciphers stream URLs with YouTube's own player script
Platform.shim.eval = (data) => new Function(data.output)();

export const STREAM_HEADERS = {
  accept: "*/*",
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  referer: "https://www.youtube.com/",
} as const;

/** youtubei.js InnerTube clients. ANDROID_VR omitted (GVS 403). TV_EMBEDDED / IOS / VISIONOS / music-studio are not in yt-dlp. */
const CLIENTS = [
  "WEB_EMBEDDED",
  "TV_EMBEDDED",
  "TV_SIMPLY",
  "VISIONOS",
  "IOS",
  "MWEB",
  "TV",
  "YTMUSIC",
  "YTMUSIC_ANDROID",
  "YTSTUDIO_ANDROID",
  "YTKIDS",
  "WEB_CREATOR",
  "ANDROID",
  "WEB",
] as const;

const SESSION_CLIENTS = ["WEB_EMBEDDED", "MWEB", "WEB_CREATOR", "WEB"] as const;

export type InnertubeClient = Awaited<ReturnType<typeof Innertube.create>>;
export type PlayableInfo = Awaited<ReturnType<InnertubeClient["getBasicInfo"]>>;

let clientPromise: Promise<InnertubeClient> | null = null;
let clientCreatedAt = 0;
const CLIENT_TTL_MS = 4 * 60 * 60 * 1000;
/** Every signed-in request builds its own client. The player script is public and identical for all of them. */
const sessionPlayerCache = createPlayerScriptCache();

export async function getClient(
  session?: MetadataSessionOptions,
): Promise<InnertubeClient> {
  if (session) {
    const client = await Innertube.create({
      lang: "en",
      location: "US",
      retrieve_player: true,
      enable_session_cache: false,
      cache: sessionPlayerCache,
      fetch: proxiedFetch,
      cookie: session.cookie,
      visitor_data: session.visitorData,
    });
    return client;
  }
  if (!clientPromise || Date.now() - clientCreatedAt > CLIENT_TTL_MS) {
    clientCreatedAt = Date.now();
    clientPromise = Innertube.create({
      lang: "en",
      location: "US",
      retrieve_player: true,
      enable_session_cache: true,
      fetch: proxiedFetch,
    }).catch((err) => {
      clientPromise = null;
      throw err;
    });
  }
  return clientPromise;
}

const PLAYABLE_TTL_MS = 10 * 60_000;
/** Short TTL for degraded answers (bot check, LOGIN_REQUIRED, missing formats)
 *  so a transient hiccup doesn't pin an id for the full success TTL. */
const PLAYABLE_FAILURE_TTL_MS = 30_000;
const MAX_PLAYABLE_CACHE = 200;
const playableCache = new Map<string, { value: PlayableInfo; expires: number }>();
const playableInflight = new Map<string, Promise<PlayableInfo>>();

function evictPlayableCache() {
  if (playableCache.size <= MAX_PLAYABLE_CACHE) return;
  const now = Date.now();
  // First pass: remove expired entries
  for (const [key, entry] of playableCache) {
    if (entry.expires <= now) playableCache.delete(key);
  }
  // Second pass: remove oldest if still over limit
  if (playableCache.size > MAX_PLAYABLE_CACHE) {
    const sorted = [...playableCache.entries()].sort((a, b) => a[1].expires - b[1].expires);
    const toRemove = sorted.slice(0, playableCache.size - MAX_PLAYABLE_CACHE);
    for (const [key] of toRemove) playableCache.delete(key);
  }
}

const WEBPO_INNERTUBE = new Set([
  "WEB_EMBEDDED",
  "TV_EMBEDDED",
  "TV_SIMPLY",
  "MWEB",
  "TV",
  "YTMUSIC",
  "YTKIDS",
  "WEB_CREATOR",
  "WEB",
]);

export async function getPlayableInfo(
  yt: InnertubeClient,
  id: string,
  session?: MetadataSessionOptions,
): Promise<PlayableInfo> {
  const cacheKey = sharedMetadataCacheKey(["playable", id], session);
  if (!cacheKey) return getPlayableInfoUncached(yt, id, null, session);
  const hit = playableCache.get(cacheKey);
  if (hit && hit.expires > Date.now()) return hit.value;
  let shared = playableInflight.get(cacheKey);
  if (!shared) {
    shared = getPlayableInfoUncached(yt, id, cacheKey, session).finally(() => {
      if (playableInflight.get(cacheKey) === shared) playableInflight.delete(cacheKey);
    });
    playableInflight.set(cacheKey, shared);
  }
  return shared;
}

async function getPlayableInfoUncached(
  yt: InnertubeClient,
  id: string,
  cacheKey: string | null,
  session?: MetadataSessionOptions,
): Promise<PlayableInfo> {
  let lastError: Error | null = null;
  let fallback: PlayableInfo | null = null;
  let gvsPot: string | undefined;
  try {
    const { mintContentPoToken } = await import("@/lib/po-token.server");
    gvsPot = (await mintContentPoToken(id)) || undefined;
  } catch {
    /* BotGuard optional — Innertube still tries */
  }

  const clients = session ? SESSION_CLIENTS : CLIENTS;
  // Probe a few clients per round: fully serial cost one RTT per client on a
  // cold resolve, fully parallel would fire ~13 player calls at YouTube at
  // once. Evaluation stays in CLIENTS order, so the earliest OK still wins.
  const WINDOW = 3;
  for (let i = 0; i < clients.length; i += WINDOW) {
    const settled = await Promise.all(
      clients.slice(i, i + WINDOW).map(async (client) => {
        try {
          const usePot = Boolean(gvsPot && WEBPO_INNERTUBE.has(client));
          return await yt.getBasicInfo(id, usePot ? { client, po_token: gvsPot } : { client });
        } catch (err) {
          lastError = err instanceof Error ? err : new Error("Could not reach YouTube.");
          return null;
        }
      }),
    );
    for (const info of settled) {
      if (!info) continue;
      fallback = info;
      const status = info.playability_status?.status;
      const hasFormats = Boolean(
        info.streaming_data?.formats?.length || info.streaming_data?.adaptive_formats?.length,
      );
      if ((!status || status === "OK") && hasFormats) {
        if (cacheKey) {
          playableCache.set(cacheKey, { value: info, expires: Date.now() + PLAYABLE_TTL_MS });
          evictPlayableCache();
        }
        return info;
      }
    }
  }

  if (fallback) {
    // Every client failed the OK+formats check, so this answer is degraded.
    // Cache it briefly to absorb request bursts without re-throwing a stale
    // bot check for the full success TTL after YouTube recovers.
    if (cacheKey) {
      playableCache.set(cacheKey, { value: fallback, expires: Date.now() + PLAYABLE_FAILURE_TTL_MS });
      evictPlayableCache();
    }
    return fallback;
  }
  throw lastError ?? new Error("Could not reach YouTube.");
}
