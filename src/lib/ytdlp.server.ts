import { run } from "@/lib/ytdlp-proc.server";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withRetry } from "@/lib/retry";
import {
  readCookieSession,
  socksClientsForItag,
  ytdlpArgv,
  ytdlpClients,
  ytdlpRunTimeoutMs,
  mapYtdlpExit,
  formatYtdlpFailure,
  isAudioItag,
  pythonBin,
  type MediaSections,
  type YtdlpFailure,
} from "@/lib/ytdlp-auth";
import { markSocksDead, markSocksGood, releaseSocks, takeSocks } from "@/lib/socks-pool.server";
import {
  requirePython,
  ensurePySocks,
  ensureImpersonate,
  directYtdlpOpen,
  markDirectYtdlpBlocked,
  TMP_PREFIX,
} from "@/lib/ytdlp-python.server";
import type { ArchivePostprocessOptions } from "@/lib/archive-postprocess";
import { muxOutputFilename } from "@/lib/split-chapters.server";
import { downloadCacheVariant, type AudioTrackSelection } from "@/lib/download-variant";
import { selectDownloadedMedia, selectedFormat, type SelectedFormat } from "@/lib/media-output.server";
import {
  acquireYtdlpSlot,
  coalesceFile,
  looksLikeMediaFile,
  mediaFileResponse,
  muxCacheGet,
  muxCachePut,
  type FileHit,
} from "@/lib/download-pool.server";

export { ensurePython, resetPythonProbe } from "@/lib/ytdlp-python.server";
export { fetchSubtitlesViaYtdlp, listYtdlpFormats } from "@/lib/ytdlp-meta.server";

async function runClient(opts: {
  dir: string;
  id: string;
  itag: number;
  exact?: boolean;
  audioItag?: number;
  client: string;
  cookiePath?: string;
  pot?: string;
  playerPot?: string;
  visitorData?: string | null;
  dataSyncId?: string | null;
  proxy?: string;
  /** Set for a user-configured proxy: it MAY carry the session (cookies). */
  trustedProxy?: boolean;
  impersonate?: boolean;
  sections?: MediaSections;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: AudioTrackSelection | null;
  signal?: AbortSignal;
}): Promise<{ media: string; format: SelectedFormat }> {
  let processProxy = opts.proxy;
  if (opts.proxy) {
    const { resolvePinnedProxyUrl } = await import("@/lib/proxy-transport.server");
    const resolved = await resolvePinnedProxyUrl(opts.proxy);
    if (!resolved.ok) throw new Error(resolved.error.safeMessage);
    processProxy = resolved.value;
  }
  const args = ytdlpArgv({ ...opts, proxy: processProxy });
  return withRetry(
    async () => {
      const leftovers = (await readdir(opts.dir)).filter((name) =>
        name.startsWith("media.") || name.startsWith("chapter-"),
      );
      await Promise.all(leftovers.map((name) => rm(join(opts.dir, name), { force: true })));
      let result = await run(pythonBin(), args, ytdlpRunTimeoutMs(opts), opts.signal);
      // The availability-widening fallback chain ends in bare `bestaudio` /
      // `+ba` — the ORIGINAL language. For an exact-track download that is a
      // silently-wrong file, so the honest "format not available" error stands.
      if (result.code !== 0 && !opts.exact && !opts.audioTrack && /requested format is not available/i.test(result.stderr)) {
        const altArgs = [...args];
        const fIdx = altArgs.indexOf("-f");
        if (fIdx >= 0) {
          const { wideningAudioFallback, wideningVideoFallback } = await import("@/lib/ytdlp-auth");
          const widening = isAudioItag(opts.itag) ? wideningAudioFallback(opts.itag) : wideningVideoFallback(opts.itag);
          altArgs[fIdx + 1] = `${altArgs[fIdx + 1]}/${widening}`;
          result = await run(pythonBin(), altArgs, ytdlpRunTimeoutMs(opts), opts.signal);
        }
      }
      if (result.code !== 0 || result.timedOut) {
        const fail = mapYtdlpExit(result.code, result.stderr, {
          signal: result.signal,
          timedOut: result.timedOut,
        });
        throw Object.assign(new Error(formatYtdlpFailure(opts.client, fail)), { ytdlp: fail });
      }
      const files = await readdir(opts.dir);
      const media = selectDownloadedMedia(files);
      if (!media) throw new Error(`${opts.client}: produced no file.`);
      const format = selectedFormat(await readFile(join(opts.dir, "media.format"), "utf8"));
      if (opts.exact && (format.itag !== opts.itag || format.audioItag !== opts.audioItag)) {
        throw new Error("The requested format was not delivered.");
      }
      return { media, format };
    },
    {
      attempts: 2,
      baseMs: 600,
      maxMs: 2000,
      retryOn: (err) => {
        const text = String(err);
        if (opts.signal?.aborted || /abort/i.test(text)) return false;
        const fail = (err as { ytdlp?: YtdlpFailure }).ytdlp;
        if (fail) return fail.retryable;
        return false;
      },
    },
  );
}


type MuxResult = FileHit & { client: string; auth: string; tmpDir: string };

/**
 * One budget for the whole ladder (saved routes × clients × retries, SOCKS
 * hops, direct): a worst-case walk of failing routes could hold a download
 * slot for tens of minutes. It stops *starting* attempts; one that is moving
 * bytes runs to completion (a stalled one dies at its idle limit in `run`), so
 * a long 4K save is never cut mid-transfer. The message contains "abort" so
 * every ladder catch rethrows it untouched, yet it is not the bare "aborted"
 * isUserAbort treats as a cancel.
 */
const LADDER_BUDGET_MS = 8 * 60_000;
const BUDGET_MSG = "Save aborted: every route was tried for 8 minutes without a file.";

async function muxOne(opts: {
  id: string;
  itag: number;
  exact?: boolean;
  audioItag?: number;
  cookies?: string;
  pot?: string;
  sections?: MediaSections;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: AudioTrackSelection | null;
  signal?: AbortSignal;
}): Promise<MuxResult> {
  // Before the tmpdir, the client ladder and the SOCKS hops: none of that can
  // succeed if the interpreter cannot run yt-dlp, and the reason is knowable now.
  await requirePython();
  const dir = await mkdtemp(join(tmpdir(), TMP_PREFIX));
  const errors: string[] = [];
  const deadline = Date.now() + LADDER_BUDGET_MS;
  const checkLadder = () => {
    if (opts.signal?.aborted) throw new Error("aborted");
    if (Date.now() >= deadline) throw new Error(BUDGET_MSG);
  };
  try {
    const session = (() => {
      try {
        return readCookieSession(opts.cookies);
      } catch {
        return null;
      }
    })();
    let cookiePath: string | undefined;
    if (session?.loggedIn) {
      cookiePath = join(dir, "cookies.txt");
      await writeFile(cookiePath, session.netscape, "utf8");
    }

    const loggedIn = Boolean(session?.loggedIn);
    // Guests: clients proven to carry this itag first (socksClientsForItag), then
    // the rest. GUEST_CLIENTS leads with visionos, which lacks muxed itag 18 — the
    // "format not available" retry then widened to bv+ba and a "360p MP4" save
    // came back as AV1/Opus MKV. Sessions keep the cookie-capable list.
    const clients = loggedIn
      ? ytdlpClients(true)
      : [...new Set([...socksClientsForItag(opts.itag), ...ytdlpClients(false)])];
    const impersonate = await ensureImpersonate().catch(() => false);
    let gvsPot = opts.pot;
    let playerPot = opts.pot;
    try {
      const { mintDualPoTokens } = await import("@/lib/po-token.server");
      const dual = await mintDualPoTokens({ visitor: session?.visitorData, videoId: opts.id });
      gvsPot = dual.gvs || opts.pot;
      playerPot = dual.player || opts.pot;
    } catch {
      /* yt-dlp still runs without POT */
    }

    const attempt = async (client: string, proxy?: string, trustedProxy = false): Promise<MuxResult> => {
      checkLadder();
      const { media: filename, format } = await runClient({
        dir,
        id: opts.id,
        itag: opts.itag,
        exact: opts.exact,
        audioItag: opts.audioItag,
        client,
        // A user-configured (trusted) proxy may carry the session — it is the
        // operator's own hop. Pool-SOCKS hops keep the strict no-cookie rule.
        cookiePath: proxy && !trustedProxy ? undefined : cookiePath,
        pot: gvsPot,
        playerPot,
        visitorData: session?.visitorData,
        dataSyncId: session?.dataSyncId,
        proxy,
        trustedProxy,
        impersonate,
        sections: opts.sections,
        postprocess: opts.postprocess,
        audioTrack: opts.audioTrack,
        signal: opts.signal,
      });
      const filePath = join(dir, filename);
      if (!(await looksLikeMediaFile(filePath))) throw new Error(`${client}: not a media file.`);
      const size = (await stat(filePath)).size;
      return {
        path: filePath,
        format,
        filename,
        size,
        client,
        auth: proxy ? "socks" : session?.loggedIn ? "cookies" : session ? "visitor" : "anon",
        tmpDir: dir,
      };
    };

    // The operator's own proxy, before any free hop. It is a trusted hop: the
    // session MAY ride it (that is the point on a datacenter origin IP), and a
    // healthy-proxy "stop" verdict (private video) must not poison it — same
    // rule as the pool loop below. Its own stage, outside `!loggedIn`, so a
    // logged-in session also gets the proxy hop.
    const [{ userProxyLadder }, { attemptSelectedRoutes }] = await Promise.all([
      import("@/lib/user-proxy.server"), import("@/lib/proxy-selector.server"),
    ]);
    let userProxies: Awaited<ReturnType<typeof userProxyLadder>> = [];
    try {
      userProxies = await userProxyLadder("ytdlp");
    } catch (error) {
      if (loggedIn) {
        throw new Error(
          "Saved proxies could not be loaded. The YouTube session stays off a direct connection.",
        );
      }
      errors.push(error instanceof Error ? error.message : "proxy list unavailable");
    }
    const savedRoutes = userProxies.map((route) => ({ kind: "proxy", id: route.id, protocol: route.protocol, trusted: true } as const));
    const savedOutcome = await attemptSelectedRoutes<MuxResult>(savedRoutes, async (selected) => {
      if (selected.kind !== "proxy") return { ok: false };
      const userProxy = userProxies.find((route) => route.id === selected.id);
      if (userProxy === undefined) return { ok: false };
      const result = await userProxy.run(async (url): Promise<MuxResult | null> => {
        for (const client of clients) {
          checkLadder();
          try {
            const completed = await attempt(client, url, true);
            await userProxy.mark({ ok: true, exitIp: null });
            return completed;
          } catch (err) {
            const fail = (err as { ytdlp?: YtdlpFailure }).ytdlp;
            const message = err instanceof Error ? err.message : String(err);
            if (/abort/i.test(message)) throw err;
            errors.push(`${client}@proxy: ${message}`.slice(0, 180));
            if (fail?.next === "stop") throw err;
            if (!fail || fail.next === "next-socks") {
              await userProxy.mark({ ok: false, exitIp: null });
              break;
            }
          }
        }
        return null;
      });
      return result === null ? { ok: false } : { ok: true, value: result };
    }, { allowDirectFallback: false });
    if (savedOutcome.result !== null) return savedOutcome.result;

    // The client already tried direct; the final direct loop skips it.
    let probed: string | null = null;
    if (!loggedIn && directYtdlpOpen() && clients[0]) {
      probed = clients[0];
      try {
        return await attempt(probed);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/abort/i.test(message)) throw err;
        errors.push(message);
        if ((err as { ytdlp?: YtdlpFailure }).ytdlp?.next === "stop") throw err;
        markDirectYtdlpBlocked();
      }
    }

    if (!loggedIn) {
      await ensurePySocks().catch(() => undefined);
      const hopClients = socksClientsForItag(opts.itag);
      for (let hop = 0; hop < 3; hop++) {
        checkLadder();
        const socks = await takeSocks(1);
        const proxy = socks[0];
        if (!proxy) break;
        try {
          for (const client of hopClients) {
            checkLadder();
            try {
              const result = await attempt(client, proxy);
              void markSocksGood(proxy);
              return result;
            } catch (err) {
              const fail = (err as { ytdlp?: YtdlpFailure }).ytdlp;
              const message = err instanceof Error ? err.message : "failed";
              if (/abort/i.test(message)) throw err;
              errors.push(`${client}@socks: ${message}`.slice(0, 180));
              // "stop" is a permanent per-video verdict, not this hop's fault —
              // marking the proxy dead would poison a healthy proxy for every
              // user (persisted 15 min) and the outer loop would repeat it on
              // two more proxies. Abort the ladder without touching the proxy.
              if (fail?.next === "stop") throw err;
              if (!fail || fail.next === "next-socks") {
                markSocksDead(proxy);
                break;
              }
            }
          }
        } finally {
          releaseSocks(socks);
        }
      }
    }

    // A configured proxy that failed must not be replaced by this server's
    // address while the YouTube session file is still on the command.
    if (loggedIn && userProxies.length > 0) {
      throw new Error(
        "Saved proxies did not finish this save. The YouTube session stays off a direct connection.",
      );
    }

    // Direct is the final fallback, after every configured and free route.
    for (const client of clients) {
      checkLadder();
      if (client === probed) continue;
      try { return await attempt(client); }
      catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/abort/i.test(message)) throw err;
        errors.push(message);
        if ((err as { ytdlp?: YtdlpFailure }).ytdlp?.next === "stop") throw err;
      }
    }

    throw new Error(errors.slice(0, 4).join(" · ") || "All yt-dlp clients failed.");
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

export async function downloadWithYtdlp(opts: {
  id: string;
  itag: number;
  exact?: boolean;
  audioItag?: number;
  cookies?: string;
  pot?: string;
  sections?: MediaSections;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: AudioTrackSelection | null;
  signal?: AbortSignal;
}): Promise<Response> {
  const privateMux = Boolean(opts.cookies?.trim());
  const uncachedMux = privateMux || Boolean(opts.sections);
  const postprocessVariant = downloadCacheVariant(opts);

  const runMux = async (signal?: AbortSignal) => {
    const release = await acquireYtdlpSlot(signal);
    try {
      const output = await muxOne({ ...opts, signal });
      // ZIP packaging is local work. Keep the slot until it settles, but run
      // it outside all transport retry loops and route health accounting.
      try {
        signal?.throwIfAborted();
        const filename = await muxOutputFilename(output.tmpDir, output.filename, opts.postprocess, signal);
        if (filename === output.filename) return output;
        const path = join(output.tmpDir, filename);
        return { ...output, filename, path, size: (await stat(path)).size };
      } catch (err) {
        await rm(output.tmpDir, { recursive: true, force: true }).catch(() => undefined);
        throw err;
      }
    } finally {
      release();
    }
  };

  if (uncachedMux) {
    const produced = await runMux(opts.signal);
    return mediaFileResponse(
      produced.path,
      produced.filename,
      produced.client,
      produced.auth,
      produced.size,
      () => {
        void rm(produced.tmpDir, { recursive: true, force: true }).catch(() => undefined);
      },
      produced.format,
      opts.signal,
    );
  }

  const stored = await coalesceFile(`${opts.id}.${opts.itag}${postprocessVariant ? `.${postprocessVariant}` : ""}`, async (signal) => {
    const cached = await muxCacheGet(opts.id, opts.itag, postprocessVariant, true);
    if (cached) return cached;
    const produced = await runMux(signal);
    try {
      return await muxCachePut(opts.id, opts.itag, produced.path, produced.filename, postprocessVariant, {
        pin: true, format: produced.format,
      });
    } finally {
      void rm(produced.tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, opts.signal);
  if (opts.signal?.aborted) {
    stored.release?.();
    throw new Error("aborted");
  }
  return mediaFileResponse(
    stored.path, stored.filename, "cache", "anon", stored.size, stored.release, stored.format, opts.signal,
  );
}

/**
 * Fetch a caption track through yt-dlp over SOCKS — bypasses IP-based 429
 * throttling on YouTube's timedtext endpoint because the request comes from a
 * different IP. Returns the VTT text, or null if yt-dlp can't fetch it.
 *
 * For `tlang` (auto-translate): yt-dlp lists translated tracks under
 * `automatic_captions` with language codes like "af", "sq", etc. We ask for
 * `--sub-langs <lang>` which picks up the auto-translated version when the
 * original track supports translation.
 */
