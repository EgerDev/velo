/**
 * Grok Builder media pipe: YouTube bytes never leave this origin.
 * The preview iframe cannot follow googlevideo.com (IP-bound, no download attr).
 *
 * InnerTube runs only for muxed itags 18 and 22, then yt-dlp. Bypass and CORS
 * relays are the browser hybrid escalation (`saveViaBuilderThenHybrid`), not a
 * third step in this function.
 */

import { DownloadError } from "./download-error.ts";
import type { MediaSections } from "@/lib/ytdlp-auth";
import { hasArchivePostprocess, type ArchivePostprocessOptions } from "./archive-postprocess.ts";

export type BuilderAttempt = "innertube" | "ytdlp";

export function builderAttemptPlan(
  itag: number,
  sections?: MediaSections,
  postprocess?: Partial<ArchivePostprocessOptions>,
  audioTrack?: unknown,
): readonly BuilderAttempt[] {
  if (sections || hasArchivePostprocess(postprocess) || audioTrack) return ["ytdlp"];
  return itag === 18 || itag === 22 ? ["innertube", "ytdlp"] : ["ytdlp"];
}

function isMediaResponse(response: Response): boolean {
  if (response.status !== 200 || !response.body) return false;
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  return !type.includes("application/json") && !type.includes("text/html") && !type.includes("text/plain");
}

function tag(response: Response, via: string): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Velo-Builder", via);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "no-store");
  if (!headers.get("Content-Disposition")) {
    headers.set("Content-Disposition", "attachment");
  }
  return new Response(response.body, { status: 200, headers });
}

export async function streamBuilderDownload(opts: {
  id: string;
  itag: number;
  exact?: boolean;
  audioItag?: number;
  cookies?: string;
  pot?: string;
  sections?: MediaSections;
  postprocess?: Partial<ArchivePostprocessOptions>;
  audioTrack?: import("./download-variant.ts").AudioTrackSelection;
  signal?: AbortSignal;
}): Promise<Response> {
  const errors: string[] = [];

  const tryInnertube = async () => {
    const { streamYoutubeDownload } = await import("@/lib/youtube.server");
    const { metadataSessionFromCookies } = await import("@/lib/metadata-session");
    const result = await streamYoutubeDownload(
      opts.id,
      opts.itag,
      opts.signal,
      metadataSessionFromCookies(opts.cookies),
    );
    if (isMediaResponse(result)) {
      const response = tag(result, "innertube");
      response.headers.set("X-Velo-Itag", String(opts.itag));
      return response;
    }
    let detail = `innertube ${result.status}`;
    try {
      const data = (await result.clone().json()) as { error?: string };
      if (data.error) detail = data.error;
    } catch {
      /* ignore */
    }
    await result.body?.cancel().catch(() => undefined);
    throw new Error(detail);
  };

  const tryYtdlp = async () => {
    const { downloadWithYtdlp } = await import("@/lib/ytdlp.server");
    const result = await downloadWithYtdlp({
      id: opts.id,
      itag: opts.itag,
      exact: opts.exact,
      audioItag: opts.audioItag,
      cookies: opts.cookies,
      pot: opts.pot,
      sections: opts.sections,
      postprocess: opts.postprocess,
      audioTrack: opts.audioTrack,
      signal: opts.signal,
    });
    if (isMediaResponse(result)) return tag(result, "ytdlp");
    await result.body?.cancel().catch(() => undefined);
    throw new Error(`yt-dlp ${result.status}`);
  };

  const steps = { innertube: tryInnertube, ytdlp: tryYtdlp };
  for (const name of builderAttemptPlan(opts.itag, opts.sections, opts.postprocess, opts.audioTrack)) {
    const step = steps[name];
    try {
      return await step();
    } catch (err) {
      if (err instanceof DownloadError && err.code === "archive") throw err;
      const msg = err instanceof Error ? err.message : "failed";
      if (opts.signal?.aborted || /^aborted$/i.test(msg)) throw err;
      errors.push(msg);
    }
  }

  throw new Error(
    errors.slice(0, 4).join(" · ") ||
      "YouTube blocked every Builder path. Sign in and import cookies, then try again.",
  );
}
