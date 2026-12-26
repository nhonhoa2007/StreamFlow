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

type StandardRendition = Omit<RenditionProfile, "playlistKey">;

export const STANDARD_VIDEO_RENDITIONS: readonly StandardRendition[] = [
  {
    name: "1080p",
    width: 1920,
    height: 1080,
    videoBitrateKbps: 4500,
    audioBitrateKbps: 192,
  },
  {
    name: "720p",
    width: 1280,
    height: 720,
    videoBitrateKbps: 2200,
    audioBitrateKbps: 128,
  },
  {
    name: "360p",
    width: 640,
    height: 360,
    videoBitrateKbps: 800,
    audioBitrateKbps: 96,
  },
];

export function fitPrivateRenditionDimensions(
  width: number,
  height: number,
  profile: Pick<StandardRendition, "width" | "height">,
): { width: number; height: number } {
  const portrait = width < height;
  const boxWidth = portrait ? profile.height : profile.width;
  const boxHeight = portrait ? profile.width : profile.height;
  const scale = Math.min(1, boxWidth / width, boxHeight / height);
  return {
    width: Math.max(2, Math.floor((width * scale) / 2) * 2),
    height: Math.max(2, Math.floor((height * scale) / 2) * 2),
  };
}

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
