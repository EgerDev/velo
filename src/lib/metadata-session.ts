import { z } from "zod";
import { metadataSessionOptions, type MetadataSessionOptions } from "./ytdlp-auth.ts";

/** Same body bound as the media download endpoints: cookie jars can be large,
 * but an unbounded metadata payload is a memory/amplification vector. */
export const METADATA_COOKIES_MAX = 400_000;

export const metadataCookiesSchema = z.string().max(METADATA_COOKIES_MAX).optional();

export function metadataSessionFromCookies(
  cookies: string | undefined,
): MetadataSessionOptions | undefined {
  if (!cookies?.trim()) return undefined;
  return metadataSessionOptions(cookies);
}
