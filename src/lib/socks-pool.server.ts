/**
 * Guest same-hop for this sandbox: YouTube’s player API records an internal
 * IPv6 while googlevideo sees NAT IPv4 → 403. A SOCKS5 hop makes both
 * Player + file must share one IP. socks5h sends DNS through the hop too,
 * so YouTube never sees this host’s resolver. Account cookies never go here.
 * Cloudflare Turnstile (cobalt.tools) cannot be minted on our origin — their
 * widget is hostname-bound — so this hop is the working guest path instead.
 *
 * Proved 24 Aug 2026: android + socks5 downloaded Me at the zoo (ftyp mp4).
 */

import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isForbiddenAddress } from "./proxy-transport.server.ts";

export const SOCKS_PROBE_URL = "https://redirector.googlevideo.com/generate_204";

/** HTTPS list pinned by the operator. An unpinned @main URL is not fetched. */
function socksListUrl(): string | null {
  const raw = process.env.VELO_SOCKS_LIST_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function socksStateDir(): string {
  const override = process.env.VELO_SOCKS_STATE_DIR?.trim();
  return override || tmpdir();
}
function goodFile(): string {
  return join(socksStateDir(), "velo-socks-good.json");
}
function deadFile(): string {
  return join(socksStateDir(), "velo-socks-dead.json");
}
const CACHE_MS = 8 * 60_000;
const PROBE_MS = 8_000;
const DEAD_MS = 15 * 60_000;

async function readGood(): Promise<string[]> {
  try {
    const raw = await readFile(goodFile(), "utf8");
    const data = JSON.parse(raw) as unknown;
    if (!Array.isArray(data)) return [];
    return data
      .map((item) => (typeof item === "string" ? socksUrlForDisk(item) : null))
      .filter((item): item is string => Boolean(item));
  } catch {
    return [];
  }
}

export async function markSocksGood(proxy: string) {
  const url = normalizeSocksUrl(proxy);
  if (!url) return;
  memoryDead.delete(url);
  if (cache) {
    const existing = cache.socks.find((row) => row.url === url);
    if (existing) existing.deadUntil = 0;
    else cache.socks.unshift({ url, deadUntil: 0 });
  }
  const diskUrl = socksUrlForDisk(url);
  if (!diskUrl) return;
  const prev = await readGood();
  const next = [diskUrl, ...prev.filter((item) => item !== diskUrl)].slice(0, 8);
  // tmpdir is shared. Mode 0o600, and credentialed URLs never reach this write.
  await writeFile(goodFile(), JSON.stringify(next), { encoding: "utf8", mode: 0o600 }).catch(
    () => undefined,
  );
}
type Sock = { url: string; deadUntil: number };

let cache: { at: number; socks: Sock[] } | null = null;
let cursor = 0;
const inUse = new Set<string>();
/** Cooldowns that must survive a pool refresh. Credentialed URLs live only here. */
const memoryDead = new Map<string, number>();
let lock: Promise<void> = Promise.resolve();
let listOverride: (() => Promise<string[]>) | null = null;
let probeOverride: ((url: string) => Promise<boolean>) | null = null;

/** Test seam. Skips the public list and curl probe. Does not change production when unset. */
export function resetSocksPoolForTest(hooks?: {
  list?: () => Promise<string[]>;
  probe?: (url: string) => Promise<boolean>;
}) {
  listOverride = hooks?.list ?? null;
  probeOverride = hooks?.probe ?? null;
  cache = null;
  memoryDead.clear();
  cursor = 0;
  inUse.clear();
  lock = Promise.resolve();
}

export function ageSocksCacheForTest(ms: number) {
  if (cache) cache.at -= ms;
}

function pruneMemoryDead(now: number) {
  for (const [url, until] of memoryDead) if (until <= now) memoryDead.delete(url);
}

/** URLs a refresh may probe. Disk and in-memory cooldowns both exclude a hop. */
export function socksProbeCandidates(
  urls: readonly string[],
  diskDead: Record<string, number>,
  remembered: ReadonlyMap<string, number>,
  now: number,
): string[] {
  return urls.filter((url) => (diskDead[url] ?? 0) < now && (remembered.get(url) ?? 0) < now);
}

/**
 * Proxies that may be handed out after a refresh replaced the pool rows.
 * A credentialed env proxy with no row still stays out while its memory cooldown lasts.
 */
export function socksAfterRefresh(opts: {
  probed: readonly Sock[];
  env: string | null;
  memoryDead: ReadonlyMap<string, number>;
  diskDead: Record<string, number>;
  now: number;
  inUse?: ReadonlySet<string>;
}): Sock[] {
  const busy = opts.inUse ?? new Set<string>();
  const fresh = opts.probed.filter(
    (row) =>
      row.deadUntil < opts.now &&
      (opts.memoryDead.get(row.url) ?? 0) < opts.now &&
      (opts.diskDead[row.url] ?? 0) < opts.now &&
      !busy.has(row.url),
  );
  if (fresh.length) return fresh;
  const env = opts.env;
  if (!env || busy.has(env)) return [];
  const rowUntil = opts.probed.find((row) => row.url === env)?.deadUntil ?? 0;
  const stillDead =
    rowUntil > opts.now ||
    (opts.memoryDead.get(env) ?? 0) > opts.now ||
    (opts.diskDead[env] ?? 0) > opts.now;
  return stillDead ? [] : [{ url: env, deadUntil: 0 }];
}

function withLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = lock.then(fn, fn);
  lock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function readDead(): Promise<Record<string, number>> {
  try {
    const data = JSON.parse(await readFile(deadFile(), "utf8")) as Record<string, number>;
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

/** Credentialed hops stay in memory. A `user:pass@` URL is not written under tmpdir. */
export function socksUrlForDisk(raw: string): string | null {
  const url = normalizeSocksUrl(raw);
  if (!url) return null;
  try {
    if (new URL(url).username) return null;
  } catch {
    return null;
  }
  return url;
}

export function normalizeSocksUrl(raw: string): string | null {
  const trimmed = raw.trim();
  // SOCKS4 has no v5 handshake, so relabelling it `socks5h` just fails at
  // version negotiation later. Refuse it here where the reason is still visible.
  if (/^socks4a?:\/\//i.test(trimmed)) return null;
  const withScheme = /^(socks5h?|socks):\/\//i.test(trimmed) ? trimmed : `socks5://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (!/^socks5h?$/i.test(url.protocol.replace(":", ""))) {
      url.protocol = "socks5:";
    }
    if (!url.hostname || !url.port) return null;
    if (!/^\d{1,5}$/.test(url.port) || Number(url.port) < 1 || Number(url.port) > 65535) return null;
    // IP literals on private, link-local, and loopback ranges are not hops.
    // Hostnames stay; the probe resolves them and applies the same rule.
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(literal) !== 0 && isForbiddenAddress(literal)) return null;
    const auth = url.username ? `${url.username}${url.password ? `:${url.password}` : ""}@` : "";
    return `socks5h://${auth}${url.hostname}:${url.port}`;
  } catch {
    return null;
  }
}

function envProxy(): string | null {
  const raw = process.env.VELO_SOCKS_PROXY?.trim() || process.env.ALL_PROXY?.trim();
  return raw ? normalizeSocksUrl(raw) : null;
}

async function loadList(): Promise<string[]> {
  const extra = envProxy();
  const urls = extra ? [extra] : [];
  urls.push(...(await readGood()));
  if (listOverride) {
    for (const raw of await listOverride()) {
      const url = normalizeSocksUrl(raw);
      if (url) urls.push(url);
    }
    return [...new Set(urls)];
  }
  const listUrl = socksListUrl();
  if (!listUrl) return [...new Set(urls)];
  try {
    const response = await fetch(listUrl, { signal: AbortSignal.timeout(12_000) });
    if (!response.ok) return urls;
    const data = (await response.json()) as Array<{ proxy?: string } | string>;
    for (const row of data) {
      const raw = typeof row === "string" ? row : row.proxy;
      const url = raw ? normalizeSocksUrl(raw) : null;
      if (url) urls.push(url);
    }
  } catch {
    /* keep env proxy only */
  }
  return [...new Set(urls)];
}

async function egressAllowed(proxy: string): Promise<boolean> {
  const { resolveProxyEndpoint } = await import("./proxy-transport.server");
  const resolved = await resolveProxyEndpoint(proxy);
  return resolved.ok;
}

function probe(proxy: string): Promise<boolean> {
  if (probeOverride) return probeOverride(proxy);
  return (async () => {
    if (!(await egressAllowed(proxy))) return false;
    return await new Promise<boolean>((resolve) => {
    const child = spawn(
      "curl",
      ["-sS", "-m", "7", "-o", "/dev/null", "-w", "%{http_code}", "-x", proxy, SOCKS_PROBE_URL],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(false);
    }, PROBE_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      out += String(chunk);
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out.trim() === "204");
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    });
  })();
}

async function refresh(): Promise<Sock[]> {
  const dead = await readDead();
  const now = Date.now();
  pruneMemoryDead(now);
  const list = socksProbeCandidates(await loadList(), dead, memoryDead, now);
  const live: Sock[] = [];
  const batch = 10;
  // ponytail: probe at most ~45s of the free list. Six live proxies is the
  // goal, not a guarantee — takeSocks already degrades to env/direct, and
  // every takeSocks caller shares this sweep under `lock`, so the tail of a
  // mostly-dead list isn't worth blocking on.
  const deadline = now + 45_000;
  for (let i = 0; i < list.length && live.length < 6 && Date.now() < deadline; i += batch) {
    const slice = list.slice(i, i + batch);
    const results = await Promise.all(slice.map(async (url) => ((await probe(url)) ? url : null)));
    for (const url of results) {
      if (url) live.push({ url, deadUntil: 0 });
    }
  }
  cache = { at: Date.now(), socks: live };
  cursor = 0;
  return live;
}

export async function takeSocks(count: number): Promise<string[]> {
  return withLock(async () => {
    const now = Date.now();
    if (!cache || now - cache.at > CACHE_MS) await refresh();
    const live = (cache?.socks ?? []).filter(
      (item) =>
        item.deadUntil < Date.now() &&
        (memoryDead.get(item.url) ?? 0) < Date.now() &&
        !inUse.has(item.url),
    );
    if (!live.length) {
      if (!(cache && Date.now() - cache.at < 30_000)) await refresh();
    }
    const rows = cache?.socks ?? [];
    const nowPick = Date.now();
    const ready = socksAfterRefresh({
      probed: rows,
      env: null,
      memoryDead,
      diskDead: {},
      now: nowPick,
      inUse,
    });
    // Absence from the refreshed pool is not a cooldown. Disk covers public
    // hops; memory covers credentialed ones, which never touch the dead file.
    const pool = ready.length
      ? ready
      : socksAfterRefresh({
          probed: rows,
          env: envProxy(),
          memoryDead,
          diskDead: await readDead(),
          now: Date.now(),
          inUse,
        });
    const out: string[] = [];
    for (let i = 0; i < pool.length && out.length < count; i++) {
      const item = pool[(cursor + i) % pool.length];
      if (!item || inUse.has(item.url)) continue;
      inUse.add(item.url);
      out.push(item.url);
    }
    cursor += out.length;
    return out;
  });
}

export function releaseSocks(proxies: Iterable<string>): void {
  for (const proxy of proxies) inUse.delete(proxy);
}

export async function markSocksDead(proxy: string) {
  const url = normalizeSocksUrl(proxy);
  if (!url) return;
  const until = Date.now() + DEAD_MS;
  pruneMemoryDead(Date.now());
  memoryDead.set(url, until);
  if (cache) {
    const item = cache.socks.find((row) => row.url === url);
    if (item) item.deadUntil = until;
  }
  inUse.delete(url);
  const dead = await readDead();
  // The source is a public free-proxy list, so without this the dead map grows
  // without bound; `refresh` filters expired rows but never removes them.
  // Credentialed URLs are dropped here too: they stay in memory only.
  for (const [key, at] of Object.entries(dead)) {
    if (at < Date.now() || !socksUrlForDisk(key)) delete dead[key];
  }
  if (socksUrlForDisk(url)) dead[url] = until;
  await writeFile(deadFile(), JSON.stringify(dead), { encoding: "utf8", mode: 0o600 }).catch(
    () => undefined,
  );
  const good = (await readGood()).filter((item) => item !== url);
  await writeFile(goodFile(), JSON.stringify(good), { encoding: "utf8", mode: 0o600 }).catch(
    () => undefined,
  );
}
