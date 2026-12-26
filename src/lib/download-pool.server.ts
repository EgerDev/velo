/**
 * Caps yt-dlp/ffmpeg so one process cannot OOM when many people Save at once.
 * MAX_YTDLP is per process (one sandbox, or one Nitro isolate), not a cap
 * across instances. Quota is the limit that is shared, and it lives in the database.
 * Same video:itag is coalesced and served from a short disk cache in tmpdir.
 */
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, open, readdir, rename, rm, stat, unlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { SelectedFormat } from "./media-output.server.ts";
import { looksLikeFragment } from "./iso-bmff.ts";

export const MAX_YTDLP = 4;
export const MAX_QUEUE = 32;
export const SLOT_WAIT_MS = 45_000;
const CACHE_ROOT = join(tmpdir(), "velo-mux-cache");
// Capacity limits apply per worker. Only the response leases for files that
// could not be admitted or were evicted while in use live outside this cap.
const CACHE_DIR = join(CACHE_ROOT, `worker-${randomUUID()}`);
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

export type FileHit = {
  path: string;
  filename: string;
  size: number;
  format?: SelectedFormat;
  retain?: () => FileHit;
  release?: () => void;
};

type CacheRow = { file: FileHit; key: string; at: number; readers: number; retired: boolean };
const cacheIndex: CacheRow[] = [];

// Hold the reservation through the move and the index update. No byte or
// item snapshot can go stale between two overlapping admissions.
let cacheTail = Promise.resolve();
function serializeCache<T>(work: () => Promise<T>): Promise<T> {
  const result = cacheTail.then(work);
  cacheTail = result.then(() => undefined, () => undefined);
  return result;
}

// A temporary unlink failure must not strand an unmanaged file in our own
// (live) directory. Stop admitting new entries until cleanup succeeds.
const pendingRemovals = new Set<string>();
async function removeFile(path: string) {
  pendingRemovals.add(path);
  try {
    await unlink(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return;
  }
  pendingRemovals.delete(path);
}

function lease(row: CacheRow): FileHit {
  row.readers++;
  let released = false;
  return {
    ...row.file,
    retain: () => lease(row),
    release() {
      if (released) return;
      released = true;
      if (--row.readers === 0 && row.retired) void removeFile(row.file.path);
    },
  };
}

async function retire(row: CacheRow) {
  const index = cacheIndex.indexOf(row);
  if (index !== -1) cacheIndex.splice(index, 1);
  row.retired = true;
  if (!row.readers) await removeFile(row.file.path);
}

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

async function expireRows() {
  const now = Date.now();
  for (const row of [...cacheIndex]) {
    if (now - row.at >= CACHE_TTL_MS) await retire(row);
  }
}

// Active workers refresh their own directory every sweep. Only remove a
// different worker after several missed heartbeats. Legacy flat cache files
// have no heartbeat and can be removed after the same grace period.
export async function sweepMuxCache(root = CACHE_ROOT, now = Date.now()) {
  await serializeCache(async () => {
    await utimes(CACHE_DIR, new Date(), new Date()).catch(() => undefined);
    for (const path of [...pendingRemovals]) await removeFile(path);
    await expireRows();
  });
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (path === CACHE_DIR) continue;
    const worker = entry.isDirectory() && /^worker-[a-f0-9-]{36}$/.test(entry.name);
    const legacy = entry.isFile() && /-\d{13}\.[a-z0-9]{1,5}$/i.test(entry.name);
    if (!worker && !legacy) continue;
    try {
      const info = await stat(path);
      if (now - info.mtimeMs >= 3 * CACHE_TTL_MS) await rm(path, { recursive: worker, force: true });
    } catch {
      // Another worker may already have swept it. Retry I/O failures next time.
    }
  }
}

export function muxCacheGet(id: string, itag: number, variant = "", pin = false): Promise<FileHit | null> {
  return serializeCache(async () => {
    const key = cacheKey(id, itag, variant);
    const row = cacheIndex.find((item) => item.key === key);
    if (!row) return null;
    const info = await stat(row.file.path).catch(() => null);
    if (Date.now() - row.at >= CACHE_TTL_MS || info?.size !== row.file.size || !(await looksLikeMediaFile(row.file.path))) {
      await retire(row);
      return null;
    }
    row.at = Date.now();
    return pin ? lease(row) : { ...row.file };
  });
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

/** Move the completed output out of the job's temporary directory.
 * Oversized files only live until the last response releases its lease. */
export function muxCachePut(
  id: string,
  itag: number,
  srcPath: string,
  filename: string,
  variant = "",
  options: { pin?: boolean; format?: SelectedFormat } = {},
): Promise<FileHit> {
  return serializeCache(async () => {
    await ensureMuxCacheDir();
    const { size } = await stat(srcPath);
    const key = cacheKey(id, itag, variant);
    let cacheable = size <= CACHE_MAX_BYTES && !pendingRemovals.size;
    if (cacheable) {
      await expireRows();
      const previous = cacheIndex.find((row) => row.key === key);
      if (previous) await retire(previous);
      let bytes = cacheIndex.reduce((sum, row) => sum + row.file.size, size);
      while (!pendingRemovals.size && (cacheIndex.length >= CACHE_MAX_ITEMS || bytes > CACHE_MAX_BYTES)) {
        const oldest = cacheIndex.reduce((a, b) => a.at <= b.at ? a : b);
        bytes -= oldest.file.size;
        await retire(oldest);
      }
      cacheable = !pendingRemovals.size;
    }
    const dest = join(CACHE_DIR, `${cacheable ? "cached" : "stream"}-${randomUUID()}${extOf(filename)}`);
    try {
      await moveFile(srcPath, dest);
    } catch (err) {
      await removeFile(dest);
      throw err;
    }
    const file: FileHit = { path: dest, filename, size, format: options.format };
    const row: CacheRow = { file, key, at: Date.now(), readers: 0, retired: !cacheable };
    if (cacheable) cacheIndex.push(row);
    return options.pin || !cacheable ? lease(row) : { ...file };
  });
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
  return new Promise((resolve, reject) => {
    const leave = () => {
      job.clients -= 1;
      if (job.clients === 0) {
        const grace = Math.max(graceMs, Date.now() - job.startedAt);
        job.abandon = setTimeout(() => job.abort.abort(), grace);
      }
      reject(new Error("aborted"));
    };
    client?.addEventListener("abort", leave, { once: true });
    job.promise.then((hit) => {
      client?.removeEventListener("abort", leave);
      if (!client?.aborted) {
        job.clients--;
        resolve(hit.retain?.() ?? hit);
      }
      // The producer held the first lease. Release it even if all clients
      // disappeared while the producer was finishing.
      if (!job.clients) hit.release?.();
    }, (err) => {
      client?.removeEventListener("abort", leave);
      reject(err);
    });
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
  mov: "video/quicktime",
  opus: "audio/opus",
  flac: "audio/flac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  zip: "application/zip",
};

export function mediaFileResponse(
  path: string,
  filename: string,
  client: string,
  auth: string,
  size: number,
  onClose?: () => void,
  format?: SelectedFormat,
  signal?: AbortSignal,
): Response {
  const stream = createReadStream(path, { highWaterMark: 64 * 1024, signal });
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
  // The Web adapter counts chunks by default. Preserve byte backpressure so
  // a stalled reader cannot pull a multi-GB uncached file into the heap.
  const body = Readable.toWeb(stream, {
    strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
  }) as ReadableStream<Uint8Array>;
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(size),
      "Content-Disposition": `attachment; filename="media.${ext}"`,
      "Cache-Control": "no-store",
      "X-Velo-Client": client,
      "X-Velo-Auth": auth,
      ...(format ? { "X-Velo-Itag": String(format.itag) } : {}),
      ...(format?.height ? { "X-Velo-Height": String(format.height) } : {}),
      ...(format?.fps ? { "X-Velo-Fps": String(format.fps) } : {}),
      ...(format?.audioItag ? { "X-Velo-Audio-Itag": String(format.audioItag) } : {}),
    },
  });
}

export async function wipeMuxCache(): Promise<void> {
  cacheIndex.length = 0;
  pendingRemovals.clear();
  coalesced.clear();
  await rm(CACHE_DIR, { recursive: true, force: true }).catch(() => undefined);
}
