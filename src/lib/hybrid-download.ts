import { mintPoToken, resolvePlayback } from "@/lib/resolve-video";
import { isBuilderPreview, isSandboxHost } from "@/lib/builder-env";
import { saveMediaBlob, type PendingSave } from "@/lib/builder-save";
import { mediaCacheScope } from "@/lib/media-cache-owner";
import { downloadCacheVariant } from "@/lib/download-variant";
import { nameForBlob, validateMediaContainer, type DeliveredFile } from "@/lib/media-name";
import { isAudioItag, isVideoOnlyItag } from "@/lib/ytdlp-auth";
import { patchStep, raceMedia, runAttempt } from "@/lib/hybrid-race";
import { isImaUrl } from "@/lib/ima";
import { downloadHeaders } from "@/lib/guest-id";
import {
  type HybridStep,
  type StepHandler,
  assertMedia,
  proxyFetch,
  readBlob,
  stampClientPot,
  withTimeout,
} from "@/lib/hybrid-net";
import { ytdlpBlob } from "@/lib/hybrid-ytdlp";
import { withCookies } from "@/lib/metadata-payload";

export type { HybridStep } from "@/lib/hybrid-net";

async function blobFromResponse(
  response: Response,
  onBytes?: (loaded: number, total: number) => void,
): Promise<Blob> {
  return assertMedia(await readBlob(response, onBytes), response.headers.get("content-type"));
}

const INITIAL_STEPS: HybridStep[] = [
  { id: "server", label: "Server + PO token", status: "pending" },
  { id: "botguard", label: "BotGuard / PO token", status: "pending" },
  { id: "bypass", label: "Velo unlock (nsig + dual POT + same-hop + HLS)", status: "pending" },
  { id: "ytdlp", label: "yt-dlp web_embedded over SOCKS", status: "pending" },
  { id: "relay", label: "CORS relays (corsfix / allorigins / Velo)", status: "pending" },
];

export async function hybridFetchBlob(opts: {
  videoId: string;
  itag: number;
  audioItag?: number;
  expectedMuxAudio?: number;
  fallbackUrl?: string;
  cookies?: string;
  signal?: AbortSignal;
  onProgress?: (label: string, percent: number) => void;
  onSteps?: StepHandler;
}): Promise<Blob> {
  const { videoId, itag, fallbackUrl, cookies, signal, onProgress, onSteps } = opts;
  const steps = INITIAL_STEPS.map((step) => ({ ...step }));
  onSteps?.(steps.slice());
  let lastPct = -1;
  const onBytes = (loaded: number, total: number) => {
    const pct = total > 0 ? Math.min(92, 40 + Math.round((loaded / total) * 50)) : 60;
    // Every network chunk lands here and each emit re-renders the page; only
    // report when the bar would actually move.
    if (pct === lastPct) return;
    lastPct = pct;
    onProgress?.("Downloading", pct);
  };

  onProgress?.("Racing download paths", 5);
  const builderFirst =
    isBuilderPreview() || (typeof window !== "undefined" && isSandboxHost(window.location.hostname));
  patchStep(steps, "server", { status: "skip", detail: "Save already tried the builder hop" }, onSteps);
  const potPromise = runAttempt(steps, onSteps, "botguard", async () => {
    const info = await withTimeout(mintPoToken({ data: { id: videoId } }), 25_000, "BotGuard", signal);
    if (!info?.token) throw new Error(info?.error || "No PO token.");
    return info;
  }, signal);
  const potInfo = await potPromise;
  const pot = potInfo?.token ?? null;
  if (potInfo?.method === "cold-start") {
    patchStep(
      steps,
      "botguard",
      { status: "ok", detail: potInfo.error ? `cold-start · ${potInfo.error}` : "cold-start fallback" },
      onSteps,
    );
  }

  onProgress?.("Racing same-hop bypass, yt-dlp, relays", 18);
  const muxPlan = isAudioItag(itag) || Boolean(opts.audioItag);
  const silentVideo = isVideoOnlyItag(itag) && !muxPlan;
  const muxLeg = isVideoOnlyItag(itag) && Boolean(opts.audioItag);
  const attempts: { id: string; run: (signal: AbortSignal) => Promise<Blob> }[] = [];
  if (!silentVideo) {
    attempts.push({
      id: "bypass",
      run: async (signal) => {
        const { fetchSameHopBlob } = await import("@/lib/bypass");
        return fetchSameHopBlob({
          allowHlsFallback: false,
          videoId,
          itag,
          pot,
          signal,
          onProgress: (label, percent) => onProgress?.(label, percent),
        });
      },
    });
  } else {
    patchStep(steps, "bypass", { status: "skip", detail: "video-only — yt-dlp muxes audio" }, onSteps);
  }
  if (!muxLeg) {
    attempts.push({ id: "ytdlp", run: (signal) => ytdlpBlob(videoId, itag, cookies, pot, signal, opts.expectedMuxAudio) });
  } else {
    patchStep(steps, "ytdlp", { status: "skip", detail: "caller muxes — exact itag, not 137+140/18" }, onSteps);
  }
  if (!silentVideo && !builderFirst) {
    attempts.push({
      id: "relay",
      run: async (signal) => {
        const media = await resolvePlayback({ data: withCookies(cookies, { id: videoId, itag }) });
        const urls = [media.directUrl, media.url, fallbackUrl].filter(
          (value, index, all): value is string => Boolean(value) && all.indexOf(value) === index && !isImaUrl(value),
        );
        const errors: string[] = [];
        for (const url of urls) {
          try {
            const blob = await blobFromResponse(await proxyFetch(stampClientPot(url, pot), { signal }), onBytes);
            return await validateMediaContainer(blob);
          } catch (err) {
            errors.push(err instanceof Error ? err.message : "relay failed");
          }
        }
        const bypass = await fetch(`/api/bypass?id=${encodeURIComponent(videoId)}&itag=${itag}`, {
          headers: downloadHeaders(),
          signal,
        });
        if (bypass.ok) return blobFromResponse(bypass, onBytes);
        throw new Error(errors[0] || "Relays blocked.");
      },
    });
  } else if (silentVideo) {
    patchStep(steps, "relay", { status: "skip", detail: "video-only — yt-dlp muxes audio" }, onSteps);
  } else {
    patchStep(steps, "relay", { status: "skip", detail: "skipped in Grok preview — CDN links navigate the iframe" }, onSteps);
  }
  return raceMedia(steps, onSteps, attempts, signal);
}

export async function downloadViaHybrid(opts: {
  videoId: string;
  itag: number;
  audioItag?: number;
  expectedMuxAudio?: number;
  filename: string;
  fallbackUrl?: string;
  cookies?: string;
  signal?: AbortSignal;
  pendingSave?: PendingSave;
  onProgress?: (label: string, percent: number) => void;
  onSteps?: StepHandler;
}): Promise<DeliveredFile> {
  const scope = opts.pendingSave?.scope ?? mediaCacheScope();
  scope.signal.throwIfAborted();
  const blob = await hybridFetchBlob(opts);
  if (opts.signal?.aborted) throw new Error("aborted");
  opts.onProgress?.("Saving file", 100);
  const name = nameForBlob(opts.filename, blob);
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  await saveMediaBlob(blob, name, opts.pendingSave, {
    videoId: opts.videoId, itag: opts.itag, scope, cacheVariant: downloadCacheVariant({ ext, audioItag: opts.expectedMuxAudio }),
  }, opts.signal);
  return { itag: opts.itag, audioItag: opts.expectedMuxAudio, ext };
}

export { downloadViaHybrid as downloadViaBypass };