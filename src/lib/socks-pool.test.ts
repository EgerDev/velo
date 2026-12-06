import assert from "node:assert/strict";
import { test } from "node:test";
import {
  normalizeSocksUrl,
  socksAfterRefresh,
  socksProbeCandidates,
  socksUrlForDisk,
  SOCKS_PROBE_URL,
} from "./socks-pool.server.ts";

test("normalizeSocksUrl accepts host:port and socks5 URLs", () => {
  assert.equal(normalizeSocksUrl("10.0.0.1:1080"), "socks5h://10.0.0.1:1080");
  assert.equal(normalizeSocksUrl("socks5://10.0.0.1:1080"), "socks5h://10.0.0.1:1080");
  assert.equal(normalizeSocksUrl("socks://10.0.0.1:1080"), "socks5h://10.0.0.1:1080");
  assert.equal(normalizeSocksUrl("not a proxy"), null);
  assert.equal(normalizeSocksUrl("socks5://host:99999"), null);
});

test("credentialed SOCKS URLs are not written to tmpdir", () => {
  assert.equal(socksUrlForDisk("user:pass@10.0.0.1:1080"), null);
  assert.equal(socksUrlForDisk("socks5://user:secret@10.0.0.1:1080"), null);
  assert.equal(socksUrlForDisk("10.0.0.1:1080"), "socks5h://10.0.0.1:1080");
});

const credentialed = "socks5h://user:secret@10.0.0.1:1080";
const open = "socks5h://10.0.0.2:1080";
const now = 1_700_000_000_000;

test("a refresh skips a credentialed proxy that is still cooling", () => {
  const memory = new Map([[credentialed, now + 15 * 60_000]]);
  assert.deepEqual(socksProbeCandidates([credentialed, open], {}, memory, now), [open]);
  // The cooled hop was not probed, so the new pool has no row for it. The other
  // hop is busy, which is when the env proxy would otherwise be handed out.
  assert.deepEqual(
    socksAfterRefresh({
      probed: [{ url: open, deadUntil: 0 }],
      env: credentialed,
      memoryDead: memory,
      diskDead: {},
      now,
      inUse: new Set([open]),
    }),
    [],
  );
});

test("a rowless credentialed fallback stays cooling after the failure", () => {
  const memory = new Map([[credentialed, now + 15 * 60_000]]);
  assert.deepEqual(
    socksAfterRefresh({
      probed: [],
      env: credentialed,
      memoryDead: memory,
      diskDead: {},
      now,
    }),
    [],
  );
  // A refresh that put the same URL back with a clear row still must not hand it out.
  assert.deepEqual(
    socksAfterRefresh({
      probed: [{ url: credentialed, deadUntil: 0 }],
      env: credentialed,
      memoryDead: memory,
      diskDead: {},
      now,
    }),
    [],
  );
});

test("an expired credentialed cooldown can be probed and handed out", () => {
  const memory = new Map([[credentialed, now - 1]]);
  assert.deepEqual(socksProbeCandidates([credentialed], {}, memory, now), [credentialed]);
  assert.deepEqual(
    socksAfterRefresh({
      probed: [],
      env: credentialed,
      memoryDead: memory,
      diskDead: {},
      now,
    }).map((row) => row.url),
    [credentialed],
  );
});

test("env fallback still honors a disk cooldown for a public proxy", () => {
  assert.deepEqual(socksProbeCandidates([open], { [open]: now + 1000 }, new Map(), now), []);
  assert.deepEqual(
    socksAfterRefresh({
      probed: [],
      env: open,
      memoryDead: new Map(),
      diskDead: { [open]: now + 1000 },
      now,
    }),
    [],
  );
});

test("SOCKS health probe hits googlevideo, not youtube.com", () => {
  assert.match(SOCKS_PROBE_URL, /googlevideo\.com\/generate_204/);
  assert.doesNotMatch(SOCKS_PROBE_URL, /youtube\.com/);
});
