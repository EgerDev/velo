import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { metadataCookiesSchema, metadataSessionFromCookies } from "./metadata-session.ts";
import { PLAYLIST_MAX_LIMIT, collectionMetadataCost } from "./playlist-pagination.ts";

async function assertMetadataBudget(cost = 1): Promise<void> {
  const { getRequest } = await import("@tanstack/react-start/server");
  const { assertSameSite } = await import("@/lib/auth/isolation.server");
  const { metadataBackstopResponse } = await import("@/lib/guest-limit.server");
  let request: Request | undefined;
  try {
    request = getRequest();
  } catch {
    request = undefined;
  }
  // No request context means we cannot name a network or see Fetch Metadata.
  // Charging nobody, or skipping the check, would leave the lookup uncapped.
  if (!request) throw new Error("Lookup is unavailable right now.");
  assertSameSite(request);
  const limited = await metadataBackstopResponse(request, cost);
  if (limited) throw new Error("Too many lookups from this network. Wait a moment, then retry.");
}

const urlSchema = z.object({
  url: z.string().min(1).max(500),
  cookies: metadataCookiesSchema,
});

const querySchema = z.object({
  query: z.string().min(1).max(200),
  cookies: metadataCookiesSchema,
});

const playbackSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{11}$/),
  itag: z.number().int().positive(),
  cookies: metadataCookiesSchema,
});

const collectionLimitSchema = z.number().int().min(1).max(PLAYLIST_MAX_LIMIT).optional();

const collectionSchema = urlSchema.extend({
  limit: collectionLimitSchema,
});

const cipherSchema = z.object({
  url: z.string().max(16_000).optional(),
  signatureCipher: z.string().max(16_000).optional(),
  cipher: z.string().max(16_000).optional(),
});

export const resolveVideo = createServerFn({ method: "POST" })
  .validator((input: unknown) => urlSchema.parse(input))
  .handler(async ({ data }) => {
    await assertMetadataBudget();
    const { resolveYoutubeVideo } = await import("@/lib/youtube.server");
    return resolveYoutubeVideo(data.url, { session: metadataSessionFromCookies(data.cookies) });
  });

export const searchVideos = createServerFn({ method: "POST" })
  .validator((input: unknown) => querySchema.parse(input))
  .handler(async ({ data }) => {
    await assertMetadataBudget();
    const { searchYoutubeVideos } = await import("@/lib/youtube.server");
    return searchYoutubeVideos(data.query, metadataSessionFromCookies(data.cookies));
  });

export const decipherCipher = createServerFn({ method: "POST" })
  .validator((input: unknown) => cipherSchema.parse(input))
  .handler(async ({ data }) => {
    await assertMetadataBudget();
    const { decipherRawFormat } = await import("@/lib/youtube.server");
    return decipherRawFormat(data);
  });

export const mintPoToken = createServerFn({ method: "POST" })
  .validator((input: unknown) => z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{11}$/) }).parse(input))
  .handler(async ({ data }) => {
    await assertMetadataBudget();
    const { mintPoTokenDetailed } = await import("@/lib/po-token.server");
    return mintPoTokenDetailed(data.id);
  });

export const resolvePlayback = createServerFn({ method: "POST" })
  .validator((input: unknown) => playbackSchema.parse(input))
  .handler(async ({ data }) => {
    await assertMetadataBudget();
    const { getPlaybackUrl } = await import("@/lib/youtube.server");
    return getPlaybackUrl(data.id, data.itag, metadataSessionFromCookies(data.cookies));
  });

export const resolvePlaylist = createServerFn({ method: "POST" })
  .validator((input: unknown) => collectionSchema.parse(input))
  .handler(async ({ data }) => {
    await assertMetadataBudget(collectionMetadataCost(data.limit));
    const { resolveYoutubePlaylist } = await import("@/lib/youtube.server");
    return resolveYoutubePlaylist(data.url, metadataSessionFromCookies(data.cookies), data.limit);
  });

export const resolveChannel = createServerFn({ method: "POST" })
  .validator((input: unknown) => collectionSchema.parse(input))
  .handler(async ({ data }) => {
    await assertMetadataBudget(collectionMetadataCost(data.limit));
    const { resolveYoutubeChannel } = await import("@/lib/youtube.server");
    return resolveYoutubeChannel(data.url, metadataSessionFromCookies(data.cookies), data.limit);
  });

export const fetchTranscript = createServerFn({ method: "POST" })
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().regex(/^[a-zA-Z0-9_-]{11}$/),
        languageCode: z.string().max(20).optional(),
        vssId: z.string().max(50).optional(),
        tlang: z.string().regex(/^[a-zA-Z0-9-]{2,20}$/).optional(),
        cookies: metadataCookiesSchema,
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    await assertMetadataBudget();
    const { getTranscriptText } = await import("@/lib/youtube.server");
    return getTranscriptText(
      data.id,
      data.languageCode,
      data.vssId,
      data.tlang,
      metadataSessionFromCookies(data.cookies),
    );
  });

export const resolveBulkVideos = createServerFn({ method: "POST" })
  .validator((input: unknown) =>
    z
      .object({
        ids: z.array(z.string().regex(/^[a-zA-Z0-9_-]{11}$/)).min(1).max(50),
        cookies: metadataCookiesSchema,
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    await assertMetadataBudget(data.ids.length);
    const { resolveBulkMetadata } = await import("@/lib/youtube.server");
    return resolveBulkMetadata(data.ids, metadataSessionFromCookies(data.cookies));
  });

