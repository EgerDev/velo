/**
 * Caps yt-dlp/ffmpeg so one process cannot OOM when many people Save at once.
 * MAX_YTDLP is per process (one sandbox, or one Nitro isolate), not a cap
 * across instances. Quota is the limit that is shared, and it lives in the database.
 * Same video:itag is coalesced and served from a short disk cache in tmpdir.
 */
import { createReadStream } from "node:fs";
import { copyFile, mkdir, open, rename, rm, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { looksLikeFragment } from "./iso-bmff.ts";

export const MAX_YTDLP = 4;
export const MAX_QUEUE = 32;
export const SLOT_WAIT_MS = 45_000;
const CACHE_DIR = join(tmpdir(), "velo-mux-cache");
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX_ITEMS = 4;
const CACHE_MAX_BYTES = 400 * 1024 * 1024;

type SlotWaiter = {
  grant: () => void;
  fail: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

let inflight = 0;
const waiters: SlotWaiter[] = [];

function flushSlots() {
  while (inflight < MAX_YTDLP && waiters.length) {
    const next = waiters.shift();
    if (!next) break;
    clearTimeout(next.timer);
    inflight += 1;
    next.grant();
  }
}

export function ytdlpSlotSnapshot(): { inflight: number; queued: number } {
  return { inflight, queued: waiters.length };
}

export function acquireYtdlpSlot(signal?: AbortSignal, waitMs = SLOT_WAIT_MS): Promise<() => void> {
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    inflight = Math.max(0, inflight - 1);
    flushSlots();
  };
  if (signal?.aborted) return Promise.reject(new Error("aborted"));
  if (inflight < MAX_YTDLP) {
    inflight += 1;
    return Promise.resolve(release);
  }
  if (waiters.length >= MAX_QUEUE) {
    return Promise.reject(queueError());
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const idx = waiters.indexOf(entry);
      if (idx >= 0) waiters.splice(idx, 1);
      signal?.removeEventListener("abort", onAbort);
      reject(queueError());
    }, waitMs);
    const entry: SlotWaiter = {
      grant: () => {
        signal?.removeEventListener("abort", onAbort);
        resolve(release);
      },
      fail: reject,
      timer,
    };
    const onAbort = () => {
      const idx = waiters.indexOf(entry);
      if (idx >= 0) waiters.splice(idx, 1);
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    waiters.push(entry);
  });
}

export function queueError(): Error {
  return Object.assign(
    new Error("Lots of people are saving right now. Wait a few seconds and try again."),
    { code: "queue" as const },
  );
}

export function isQueueError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if ("code" in err && (err as { code?: string }).code === "queue") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /lots of people are saving|queue is full|download queue/i.test(msg);
}

export type FileHit = { path: string; filename: string; size: number };

type CacheRow = FileHit & { key: string; at: number };

const cacheIndex: CacheRow[] = [];
/**
 * The least time a shared job outlives its last client, so a reload or a retry
 * can rejoin it. Longer than the 25s BotGuard wait that can sit between a
 * failed builder save and its /api/ytdlp fallback.
 */
export const ABANDON_GRACE_MS = 30_000;

type SharedJob = {
  promise: Promise<FileHit>;
  abort: AbortController;
  clients: number;
  startedAt: number;
  abandon?: ReturnType<typeof setTimeout>;
};

const coalesced = new Map<string, SharedJob>();

function cacheKey(id: string, itag: number, variant = ""): string {
  return variant ? `${id}.${itag}.${variant}` : `${id}.${itag}`;
}

async function peekZip(path: string): Promise<boolean> {
  try {
    const fh = await open(path, "r");
    try {
      const buf = Buffer.alloc(4);
      const { bytesRead } = await fh.read(buf, 0, 4, 0);
      return bytesRead === 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

function isZipName(name: string): boolean {
  return name.toLowerCase().endsWith(".zip");
}

async function peekMedia(path: string): Promise<boolean> {
  try {
    const fh = await open(path, "r");
    try {
      const buf = Buffer.alloc(512);
      const { bytesRead } = await fh.read(buf, 0, 512, 0);
      if (bytesRead < 8) return false;
      return looksLikeFragment(buf.subarray(0, bytesRead)) !== null;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

async function evictIfNeeded(incoming: number) {
  const now = Date.now();
  for (let i = cacheIndex.length - 1; i >= 0; i--) {
    const row = cacheIndex[i]!;
    if (now - row.at > CACHE_TTL_MS) {
      cacheIndex.splice(i, 1);
      await unlink(row.path).catch(() => undefined);
    }
  }
  let total = cacheIndex.reduce((sum, row) => sum + row.size, 0) + incoming;
  while (cacheIndex.length >= CACHE_MAX_ITEMS || total > CACHE_MAX_BYTES) {
    const oldest = cacheIndex.sort((a, b) => a.at - b.at).shift();
    if (!oldest) break;
    total -= oldest.size;
    await unlink(oldest.path).catch(() => undefined);
  }
}

/**
 * Drop `row` from the cache index, located by its stable identity (key +
 * path) rather than `indexOf(row)`. `muxCacheGet` holds a row reference
 * across disk awaits, and a concurrent muxCachePut / evictIfNeeded can
 * remove that row (and unlink its file) in the meantime; `indexOf` then
 * returned -1 and `splice(-1, 1)` silently deleted the LAST, healthy entry
 * while leaving its file orphaned on disk. Matching on path as well as key
 * means a stale reference can never target a same-key replacement row.
 * Returns the removed row, or null when another path already dropped (and
 * unlinked) it — in which case there is nothing left to do.
 */
function dropCacheRow(row: CacheRow): CacheRow | null {
  const idx = cacheIndex.findIndex((item) => item.key === row.key && item.path === row.path);
  if (idx < 0) return null;
  return cacheIndex.splice(idx, 1)[0] ?? null;
}

export async function muxCacheGet(id: string, itag: number, variant = ""): Promise<FileHit | null> {
  const key = cacheKey(id, itag, variant);
  const row = cacheIndex.find((item) => item.key === key);
  if (!row) return null;
  if (Date.now() - row.at > CACHE_TTL_MS) {
    const dropped = dropCacheRow(row);
    if (dropped) await unlink(dropped.path).catch(() => undefined);
    return null;
  }
  try {
    const info = await stat(row.path);
    if (info.size < 2048) return null;
    row.size = info.size;
    row.at = Date.now();
    if (!(isZipName(row.filename) ? await peekZip(row.path) : await peekMedia(row.path))) return null;
    return { path: row.path, filename: row.filename, size: info.size };
  } catch {
    const dropped = dropCacheRow(row);
    if (dropped) await unlink(dropped.path).catch(() => undefined);
    return null;
  }
}

export async function ensureMuxCacheDir(dir = CACHE_DIR): Promise<void> {
  try {
    await mkdir(dir, { recursive: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[velo] mux cache mkdir failed (${dir}): ${message}`);
    throw err;
  }
}

/** Rename when both paths share a filesystem, so caching a file costs no I/O; copy when they do not. */
export async function moveFile(src: string, dest: string, renameFile = rename): Promise<void> {
  try {
    await renameFile(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await copyFile(src, dest);
    await unlink(src).catch(() => undefined);
  }
}

/** Takes ownership of `srcPath`: the file is moved into the cache. */
export async function muxCachePut(
  id: string,
  itag: number,
  srcPath: string,
  filename: string,
  variant = "",
): Promise<FileHit> {
  await ensureMuxCacheDir();
  const info = await stat(srcPath);
  // Drop our own previous row BEFORE evicting: re-saving an already-cached
  // video is a replacement, and counting it as an insert evicted an unrelated
  // video that then had to be re-muxed from scratch.
  const key = cacheKey(id, itag, variant);
  const prev = cacheIndex.find((item) => item.key === key);
  if (prev) {
    cacheIndex.splice(cacheIndex.indexOf(prev), 1);
    await unlink(prev.path).catch(() => undefined);
  }
  await evictIfNeeded(info.size);
  const dest = join(CACHE_DIR, `${key}-${Date.now()}${extOf(filename)}`);
  await moveFile(srcPath, dest);
  const hit: FileHit = { path: dest, filename, size: info.size };
  cacheIndex.push({ ...hit, key, at: Date.now() });
  return hit;
}

function extOf(filename: string): string {
  const ext = filename.includes(".") ? filename.slice(filename.lastIndexOf(".")) : ".mp4";
  return /^\.[a-z0-9]{1,5}$/i.test(ext) ? ext : ".mp4";
}

/**
 * One job per key, shared by every client that asks while it runs. A client
 * that disconnects stops waiting at once. When the last one stays away, the
 * job's signal aborts, so yt-dlp stops holding a slot for a file nobody will
 * receive.
 *
 * The job waits as long as it has already run, and at least `graceMs`. The
 * browser gives up on a request after 180s, so with a fixed short grace a save
 * slower than that would be killed and restarted on every retry, forever.
 */
export function coalesceFile(
  key: string,
  produce: (signal: AbortSignal) => Promise<FileHit>,
  client?: AbortSignal,
  graceMs = ABANDON_GRACE_MS,
): Promise<FileHit> {
  if (client?.aborted) return Promise.reject(new Error("aborted"));
  let job = coalesced.get(key);
  // An aborting job is already lost: joining it would fail a live client.
  if (!job || job.abort.signal.aborted) {
    const abort = new AbortController();
    const started: SharedJob = { abort, clients: 0, startedAt: Date.now(), promise: produce(abort.signal) };
    started.promise = started.promise.finally(() => {
      clearTimeout(started.abandon);
      if (coalesced.get(key) === started) coalesced.delete(key);
    });
    // Every client may be gone by the time this settles.
    started.promise.catch(() => undefined);
    coalesced.set(key, started);
    job = started;
  }
  return joinJob(job, client, graceMs);
}

function joinJob(job: SharedJob, client: AbortSignal | undefined, graceMs: number): Promise<FileHit> {
  job.clients += 1;
  clearTimeout(job.abandon);
  if (!client) return job.promise;
  return new Promise((resolve, reject) => {
    const leave = () => {
      job.clients -= 1;
      if (job.clients === 0) {
        const grace = Math.max(graceMs, Date.now() - job.startedAt);
        job.abandon = setTimeout(() => job.abort.abort(), grace);
      }
      reject(new Error("aborted"));
    };
    client.addEventListener("abort", leave, { once: true });
    job.promise.then(resolve, reject).finally(() => client.removeEventListener("abort", leave));
  });
}

export async function looksLikeMediaFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    if (info.size < 2048) return false;
    return isZipName(path) ? peekZip(path) : peekMedia(path);
  } catch {
    return false;
  }
}

const MEDIA_MIME: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  zip: "application/zip",
};

export function mediaFileResponse(
  path: string,
  filename: string,
  client: string,
  auth: string,
  size: number,
  onClose?: () => void,
): Response {
  const stream = createReadStream(path, { highWaterMark: 64 * 1024 });
  const ext = (filename.split(".").pop()?.toLowerCase() || "mp4").replace(/[^a-z0-9]/g, "") || "mp4";
  // yt-dlp merges VP9+AAC / H.264+Opus into Matroska (`--merge-output-format
  // mp4/mkv`); the real container has to reach the client or it names the
  // save after the preset it asked for.
  const mime = MEDIA_MIME[ext] ?? "video/mp4";
  let closed = false;
  const done = () => {
    if (closed) return;
    closed = true;
    onClose?.();
  };
  stream.on("close", done);
  stream.on("error", done);
  const body = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(size),
      "Content-Disposition": `attachment; filename="media.${ext}"`,
      "Cache-Control": "no-store",
      "X-Velo-Client": client,
      "X-Velo-Auth": auth,
    },
  });
}

export async function wipeMuxCache(): Promise<void> {
  cacheIndex.length = 0;
  coalesced.clear();
  await rm(CACHE_DIR, { recursive: true, force: true }).catch(() => undefined);
}
