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

export type PlayerScriptCache = {
  cache_dir: string;
  get: (key: string) => Promise<ArrayBuffer | undefined>;
  set: (key: string, value: ArrayBuffer) => Promise<void>;
  remove: (key: string) => Promise<void>;
};

export function createPlayerScriptCache(): PlayerScriptCache {
  const players = new Map<string, ArrayBuffer>();
  return {
    cache_dir: "",
    get: async (key) => players.get(key),
    set: async (key, value) => {
      if (!PLAYER_ID.test(key)) return;
      players.set(key, value);
      const oldest = players.keys().next().value;
      if (players.size > MAX_PLAYERS && oldest !== undefined) players.delete(oldest);
    },
    remove: async (key) => {
      players.delete(key);
    },
  };
}
