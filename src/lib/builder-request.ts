import { z } from "zod";

export const builderRequestSchema = z.object({
  id: z.string(),
  itag: z.number().int().positive(),
  cookies: z.string().max(400_000).optional(),
  pot: z.string().max(4000).optional(),
  start: z.number().finite().nonnegative().optional(),
  end: z.number().finite().nonnegative().optional(),
  postprocess: z.object({
    embedMetadata: z.boolean().optional(),
    embedChapters: z.boolean().optional(),
    embedThumbnail: z.boolean().optional(),
    embedSubtitles: z.boolean().optional(),
    subtitleLang: z.string().max(40).optional(),
    subtitleAuto: z.boolean().optional(),
    removeSponsorblock: z.boolean().optional(),
    splitChapters: z.boolean().optional(),
  }).optional(),
});
