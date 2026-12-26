import { z } from "zod";

export const builderRequestSchema = z.object({
  id: z.string(),
  itag: z.number().int().positive(),
  exact: z.boolean().optional(),
  audioItag: z.number().int().positive().max(9999).optional(),
  cookies: z.string().max(400_000).optional(),
  pot: z.string().max(4000).optional(),
  start: z.number().finite().nonnegative().optional(),
  end: z.number().finite().nonnegative().optional(),
  audioTrack: z.object({
    language: z.string().max(20).nullable(),
    ids: z.record(
      z.string().regex(/^\d{1,4}$/),
      z.string().regex(/^\d{1,4}(-[a-z0-9]{1,8})?$/i),
    ).refine((ids) => Object.keys(ids).length > 0, { message: "empty track" }),
  }).optional(),
  postprocess: z.object({
    embedMetadata: z.boolean().optional(),
    embedChapters: z.boolean().optional(),
    embedThumbnail: z.boolean().optional(),
    embedSubtitles: z.boolean().optional(),
    subtitleLang: z.string().max(40).nullable().optional(),
    subtitleAuto: z.boolean().optional(),
    removeSponsorblock: z.boolean().optional(),
    splitChapters: z.boolean().optional(),
  }).optional(),
});

export type BuilderRequest = z.input<typeof builderRequestSchema>;
