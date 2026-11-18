import { z } from "zod";

export const TranscodeStatusSchema = z.enum(["QUEUED", "PROCESSING", "COMPLETED", "FAILED"]);
export type TranscodeStatus = z.infer<typeof TranscodeStatusSchema>;

export const TranscodeJobDetailSchema = z.object({
  id: z.string().uuid(),
  mediaId: z.string().uuid(),
  sourceAssetId: z.string().uuid(),
  profileVersion: z.number().int().positive(),
  status: TranscodeStatusSchema,
  progressPercent: z.number().int().min(0).max(100),
  attempts: z.number().int().nonnegative(),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TranscodeJobDetail = z.infer<typeof TranscodeJobDetailSchema>;

export const RenditionProfileSchema = z.object({
  name: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  videoBitrateKbps: z.number().int().positive(),
  audioBitrateKbps: z.number().int().positive(),
  playlistKey: z.string(),
});
export type RenditionProfile = z.infer<typeof RenditionProfileSchema>;

const PlaybackManifestMetadataSchema = z.object({
  mediaId: z.string().uuid(),
  title: z.string(),
  thumbnailUrl: z.string().url().optional(),
  subtitleUrl: z.string().url().optional(),
  renditions: z.array(RenditionProfileSchema),
});
export const PlaybackManifestResponseSchema = z
  .discriminatedUnion("type", [
    PlaybackManifestMetadataSchema.extend({
      type: z.literal("AUDIO"),
      sourceUrl: z.string().url().optional(),
      renditions: z.undefined().optional(),
      masterPlaylistUrl: z.string().url().optional(),
    }),
    PlaybackManifestMetadataSchema.extend({
      type: z.literal("VIDEO"),
      masterPlaylistUrl: z.string().url(),
      sourceUrl: z.undefined().optional(),
    }),
  ])
  .refine(
    (manifest) => Boolean(manifest.masterPlaylistUrl || manifest.sourceUrl),
    "A playable source is required",
  );
export type PlaybackManifestResponse = z.infer<typeof PlaybackManifestResponseSchema>;
