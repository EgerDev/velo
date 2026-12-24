import assert from "node:assert/strict";
import { test } from "node:test";
import { Player } from "youtubei.js";
import { createPlayerScriptCache } from "./player-script-cache.ts";

function youtube(playerId: () => string) {
  const requests: string[] = [];
  const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    requests.push(pathname);
    if (pathname === "/iframe_api") {
      return new Response(`var u = 'https:\\/\\/www.youtube.com\\/s\\/player\\/${playerId()}\\/x.js'`);
    }
    return new Response("var a = {signatureTimestamp:20000};");
  };
  return { fetchImpl, downloads: () => requests.filter((path) => path.endsWith("base.js")).length };
}

test("clients sharing the cache download and parse the player script once per release", async () => {
  let release = "0123abcd";
  const { fetchImpl, downloads } = youtube(() => release);
  const cache = createPlayerScriptCache();

  const first = await Player.create(cache, fetchImpl, "pot-of-user-a");
  const second = await Player.create(cache, fetchImpl, "pot-of-user-b");
  assert.equal(downloads(), 1);
  assert.notEqual(first, second);
  assert.equal(first.po_token, "pot-of-user-a", "tokens stay on each caller's own player");
  assert.equal(second.po_token, "pot-of-user-b");

  release = "89ef4567";
  assert.equal((await Player.create(cache, fetchImpl)).player_id, release);
  assert.equal(downloads(), 2, "a new player release is fetched, not served stale");

  release = "0123abcd";
  await Player.create(cache, fetchImpl);
  assert.equal(downloads(), 2, "YouTube alternating between releases must not evict either");
});

test("a bad script is refetched after an hour instead of sticking until restart", async () => {
  let clock = 0;
  const cache = createPlayerScriptCache(() => clock);
  await cache.set("0123abcd", new ArrayBuffer(8));
  clock = 60 * 60_000 - 1;
  assert.ok(await cache.get("0123abcd"));
  clock += 1;
  assert.equal(await cache.get("0123abcd"), undefined);
});

test("old releases are evicted", async () => {
  const cache = createPlayerScriptCache();
  for (let i = 0; i < 5; i++) await cache.set(`0000000${i}`, new ArrayBuffer(8));
  assert.equal(await cache.get("00000000"), undefined);
  assert.ok(await cache.get("00000004"));
});

test("session data and credentials are never stored", async () => {
  const cache = createPlayerScriptCache();
  for (const key of ["innertube_session_data", "youtubei_oauth_credentials"]) {
    await cache.set(key, new ArrayBuffer(8));
    assert.equal(await cache.get(key), undefined, key);
  }
});
