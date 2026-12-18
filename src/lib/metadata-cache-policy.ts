import type { MetadataSessionOptions } from "./ytdlp-auth.ts";

/**
 * Shared metadata caches are anonymous-only. A private/member response must
 * never become visible to a later signed-out or different-user lookup, so an
 * authenticated session gets no shared key at all (and therefore no shared
 * cache entry or inflight join).
 */
export function sharedMetadataCacheKey(
  parts: readonly string[],
  session: MetadataSessionOptions | undefined,
): string | null {
  if (session) return null;
  return parts.join(":");
}
