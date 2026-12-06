/**
 * ffmpeg copy-remux args, plus a narrative of the hops Save actually runs.
 * The narrative is built from `socksClientsForItag` and `ytdlpFormatSelector`
 * so a client-list edit cannot leave this file naming a hop the ladder dropped.
 *
 * Muxed 22 / 18 is offered as a fallback prompt after the selector fails.
 * It is never substituted silently.
 */
import { socksClientsForItag, ytdlpFormatSelector } from "./ytdlp-auth.ts";

export const FFMPEG_MUX_ARGS = [
  "-c",
  "copy",
  "-map",
  "0:v:0",
  "-map",
  "1:a:0",
  "-movflags",
  "+faststart",
] as const;

export function formatFallbackChain(itag: number): string[] {
  return ytdlpFormatSelector(itag).split("/");
}

function socksStep(itag: number): string {
  return `SOCKS ${socksClientsForItag(itag).join(" → ")} (${ytdlpFormatSelector(itag)})`;
}

export const BUILDER_FALLBACK_STEPS = [
  "innertube on this host (often 403 — IPv6/IPv4 bind)",
  socksStep(137),
  socksStep(96),
  socksStep(18),
];
