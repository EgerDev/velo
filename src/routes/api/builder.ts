import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { parseVideoId } from "@/lib/youtube";
import { mediaSectionsFromRange } from "@/lib/clip-range";
import type { MediaSections } from "@/lib/ytdlp-auth";

const bodySchema = z.object({
  id: z.string(),
  itag: z.number().int().positive(),
  cookies: z.string().max(400_000).optional(),
  pot: z.string().max(4000).optional(),
  start: z.number().finite().nonnegative().optional(),
  end: z.number().finite().nonnegative().optional(),
});

async function handleBuilder(
  request: Request,
  id: string,
  itag: number,
  cookies?: string,
  pot?: string,
  sections?: MediaSections,
) {
  const { cookiesNeedSession, downloadQuotaResponse, downloadQuotaRefund } = await import("@/lib/guest-limit.server");
  const blocked = await cookiesNeedSession(request, cookies);
  if (blocked) return blocked;

  const limited = await downloadQuotaResponse(request, 1);
  if (limited) return limited;

  try {
    const { streamBuilderDownload } = await import("@/lib/builder.server");
    return await streamBuilderDownload({ id, itag, cookies, pot, sections, signal: request.signal });
  } catch (err) {
    await downloadQuotaRefund(request);
    const { isQueueError } = await import("@/lib/download-pool.server");
    if (isQueueError(err)) {
      const message = err instanceof Error ? err.message : "Lots of people are saving right now.";
      return Response.json(
        { error: message, code: "queue" },
        { status: 503, headers: { "Retry-After": "8" } },
      );
    }
    const message = err instanceof Error ? err.message : "Builder failed.";
    return Response.json({ error: message }, { status: 502 });
  }
}

export const Route = createFileRoute("/api/builder")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { crossSiteResponse } = await import("@/lib/auth/isolation.server");
        const crossSite = crossSiteResponse(request);
        if (crossSite) return crossSite;
        return Response.json(
          { error: "POST /api/builder with { id, itag, cookies, pot }. GET cannot carry a YouTube session." },
          { status: 405, headers: { Allow: "POST" } },
        );
      },
      POST: async ({ request }) => {
        const { crossSiteResponse } = await import("@/lib/auth/isolation.server");
        const crossSite = crossSiteResponse(request);
        if (crossSite) return crossSite;
        let json: unknown;
        try {
          json = await request.json();
        } catch {
          return Response.json({ error: "Invalid JSON." }, { status: 400 });
        }
        const parsed = bodySchema.safeParse(json);
        if (!parsed.success) {
          return Response.json({ error: "Need a video id and quality." }, { status: 400 });
        }
        const id = parseVideoId(parsed.data.id);
        if (!id) return Response.json({ error: "Bad video id." }, { status: 400 });
        let sections: MediaSections | undefined;
        try {
          sections = mediaSectionsFromRange(parsed.data.start, parsed.data.end);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Invalid clip range.";
          return Response.json({ error: message }, { status: 400 });
        }
        return handleBuilder(request, id, parsed.data.itag, parsed.data.cookies, parsed.data.pot, sections);
      },
    },
  },
});
