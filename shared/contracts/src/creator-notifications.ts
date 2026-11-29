import { z } from "zod";

export const CreatorNotificationKindSchema = z.enum([
  "REVIEW_APPROVED",
  "REVIEW_REJECTED",
  "PUBLISHED",
]);

export const CreatorNotificationSchema = z.object({
  id: z.string().uuid(),
  mediaId: z.string().uuid().nullable(),
  mediaVersion: z.number().int().positive(),
  kind: CreatorNotificationKindSchema,
  mediaTitle: z.string().min(1),
  message: z.string().nullable(),
  createdAt: z.string().datetime(),
  readAt: z.string().datetime().nullable(),
});

export const CreatorNotificationListSchema = z.object({
  items: z.array(CreatorNotificationSchema),
});

export type CreatorNotificationKind = z.infer<typeof CreatorNotificationKindSchema>;
export type CreatorNotification = z.infer<typeof CreatorNotificationSchema>;
export type CreatorNotificationList = z.infer<typeof CreatorNotificationListSchema>;
