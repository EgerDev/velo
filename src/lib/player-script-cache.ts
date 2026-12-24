/**
 * Keeps the last few parsed YouTube player scripts, for clients that must not
 * share anything else.
 *
 * youtubei.js puts more than the player in its cache: `innertube_session_data`
 * and `youtubei_oauth_credentials` go through the same object. Signed-in
 * clients share this cache across users, so only player ids are accepted. An
 * id in some future shape is not cached, which costs a refetch and leaks
 * nothing.
 */
const PLAYER_ID = /^[0-9a-f]{8}$/;
/** More than one: during a rollout YouTube alternates between player releases from one request to the next. */
const MAX_PLAYERS = 4;
/** A truncated or unparseable script is cached like a good one, so nothing is kept for long. */
const PLAYER_TTL_MS = 60 * 60_000;

export type PlayerScriptCache = {
  cache_dir: string;
  get: (key: string) => Promise<ArrayBuffer | undefined>;
  set: (key: string, value: ArrayBuffer) => Promise<void>;
  remove: (key: string) => Promise<void>;
};

export function createPlayerScriptCache(now: () => number = Date.now): PlayerScriptCache {
  const players = new Map<string, { value: ArrayBuffer; expires: number }>();
  return {
    cache_dir: "",
    get: async (key) => {
      const hit = players.get(key);
      return hit && now() < hit.expires ? hit.value : undefined;
    },
    set: async (key, value) => {
      if (!PLAYER_ID.test(key)) return;
      players.delete(key);
      players.set(key, { value, expires: now() + PLAYER_TTL_MS });
      const oldest = players.keys().next().value;
      if (players.size > MAX_PLAYERS && oldest !== undefined) players.delete(oldest);
    },
    remove: async (key) => {
      players.delete(key);
    },
  };
}
