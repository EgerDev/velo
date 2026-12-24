import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ageSocksCacheForTest,
  markSocksDead,
  normalizeSocksUrl,
  resetSocksPoolForTest,
  socksAfterRefresh,
  socksProbeCandidates,
  socksUrlForDisk,
  SOCKS_PROBE_URL,
  takeSocks,
} from "./socks-pool.server.ts";

test("normalizeSocksUrl accepts public host:port and socks5 URLs", () => {
  assert.equal(normalizeSocksUrl("8.8.8.8:1080"), "socks5h://8.8.8.8:1080");
  assert.equal(normalizeSocksUrl("socks5://8.8.8.8:1080"), "socks5h://8.8.8.8:1080");
  assert.equal(normalizeSocksUrl("socks://8.8.8.8:1080"), "socks5h://8.8.8.8:1080");
  assert.equal(normalizeSocksUrl("socks5://proxy.example:1080"), "socks5h://proxy.example:1080");
  assert.equal(normalizeSocksUrl("not a proxy"), null);
  assert.equal(normalizeSocksUrl("socks5://host:99999"), null);
});

test("normalizeSocksUrl rejects private, loopback, and link-local addresses", () => {
  assert.equal(normalizeSocksUrl("10.0.0.1:1080"), null);
  assert.equal(normalizeSocksUrl("socks5://127.0.0.1:1080"), null);
  assert.equal(normalizeSocksUrl("169.254.169.254:1080"), null);
  assert.equal(normalizeSocksUrl("socks5h://[::1]:1080"), null);
});

test("credentialed SOCKS URLs are not written to tmpdir", () => {
  assert.equal(socksUrlForDisk("user:pass@8.8.8.8:1080"), null);
  assert.equal(socksUrlForDisk("socks5://user:secret@8.8.8.8:1080"), null);
  assert.equal(socksUrlForDisk("8.8.8.8:1080"), "socks5h://8.8.8.8:1080");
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

test("takeSocks keeps a credentialed cooldown across refresh and a rowless fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "velo-socks-"));
  const previous = {
    state: process.env.VELO_SOCKS_STATE_DIR,
    proxy: process.env.VELO_SOCKS_PROXY,
    all: process.env.ALL_PROXY,
  };
  process.env.VELO_SOCKS_STATE_DIR = dir;
  delete process.env.VELO_SOCKS_PROXY;
  delete process.env.ALL_PROXY;
  const probed: string[] = [];
  try {
    resetSocksPoolForTest({
      list: async () => ["user:secret@8.8.8.8:1080"],
      probe: async (url) => {
        probed.push(url);
        return true;
      },
    });
    const first = await takeSocks(1);
    assert.deepEqual(first, ["socks5h://user:secret@8.8.8.8:1080"]);
    await markSocksDead(first[0]);
    probed.length = 0;
    ageSocksCacheForTest(31_000);
    assert.deepEqual(await takeSocks(1), []);
    assert.equal(probed.length, 0);
    const deadFile = await readFile(join(dir, "velo-socks-dead.json"), "utf8");
    assert.equal(deadFile.includes("secret"), false);
    assert.equal(deadFile.includes("user"), false);

    // Probe failed, so the env proxy has no pool row and is handed out as the fallback.
    resetSocksPoolForTest({
      list: async () => [],
      probe: async (url) => {
        probed.push(url);
        return false;
      },
    });
    probed.length = 0;
    process.env.VELO_SOCKS_PROXY = "user:secret@1.1.1.1:1080";
    const fallback = await takeSocks(1);
    assert.deepEqual(fallback, ["socks5h://user:secret@1.1.1.1:1080"]);
    await markSocksDead(fallback[0]);
    probed.length = 0;
    ageSocksCacheForTest(31_000);
    assert.deepEqual(await takeSocks(1), []);
    assert.equal(probed.length, 0);
    const deadAgain = await readFile(join(dir, "velo-socks-dead.json"), "utf8");
    assert.equal(deadAgain.includes("secret"), false);
  } finally {
    resetSocksPoolForTest();
    if (previous.state === undefined) delete process.env.VELO_SOCKS_STATE_DIR;
    else process.env.VELO_SOCKS_STATE_DIR = previous.state;
    if (previous.proxy === undefined) delete process.env.VELO_SOCKS_PROXY;
    else process.env.VELO_SOCKS_PROXY = previous.proxy;
    if (previous.all === undefined) delete process.env.ALL_PROXY;
    else process.env.ALL_PROXY = previous.all;
    await rm(dir, { recursive: true, force: true });
  }
});

test("SOCKS health probe hits googlevideo, not youtube.com", () => {
  assert.match(SOCKS_PROBE_URL, /googlevideo\.com\/generate_204/);
  assert.doesNotMatch(SOCKS_PROBE_URL, /youtube\.com/);
});
