import { z } from "zod";

export const CreatorAnalyticsItemSchema = z.object({
  mediaId: z.string().uuid(),
  title: z.string().min(1),
  playbackStarts7d: z.number().int().nonnegative(),
  playbackStarts30d: z.number().int().nonnegative(),
});

export const CreatorAnalyticsResponseSchema = z.object({
  collectionStartedAt: z.string().datetime(),
  sevenDayWindowStart: z.string().datetime(),
  thirtyDayWindowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
  completeSevenDayWindow: z.boolean(),
  completeThirtyDayWindow: z.boolean(),
  items: z.array(CreatorAnalyticsItemSchema),
});

export type CreatorAnalyticsItem = z.infer<typeof CreatorAnalyticsItemSchema>;
export type CreatorAnalyticsResponse = z.infer<typeof CreatorAnalyticsResponseSchema>;
