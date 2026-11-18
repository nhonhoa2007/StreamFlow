import { describe, expect, it } from "vitest";
import {
  ModerationStatusSchema,
  ProcessingStatusSchema,
  PublicationStatusSchema,
  SubmissionDetailSchema,
} from "./submission.js";

describe("submission contracts", () => {
  it("defines all lifecycle states", () => {
    expect(ProcessingStatusSchema.options).toEqual([
      "AWAITING_UPLOAD",
      "QUEUED",
      "PROCESSING",
      "READY",
      "FAILED",
    ]);
    expect(ModerationStatusSchema.options).toEqual([
      "DRAFT",
      "PENDING_REVIEW",
      "APPROVED",
      "REJECTED",
    ]);
    expect(PublicationStatusSchema.options).toEqual([
      "UNPUBLISHED",
      "PUBLISHING",
      "PUBLISHED",
      "FAILED",
      "REMOVING",
      "REMOVED",
    ]);
  });

  it("never includes source keys or permanent preview URLs in owner details", () => {
    const parsed = SubmissionDetailSchema.parse({
      id: "4d0fcd4c-5efb-45c1-b0b4-7a9e0bfb1dc7",
      type: "AUDIO",
      title: "New track",
      description: null,
      ownerId: "f84d8766-35bf-498b-a16c-a9443e9f6258",
      version: 1,
      processingStatus: "AWAITING_UPLOAD",
      moderationStatus: "DRAFT",
      publicationStatus: "UNPUBLISHED",
      progressPercent: 0,
      errorMessage: null,
      rejectionReason: null,
      durationMs: null,
      submittedAt: null,
      createdAt: "2026-11-02T00:00:00.000Z",
      updatedAt: "2026-11-02T00:00:00.000Z",
      processingRunId: null,
    });
    expect(parsed).not.toHaveProperty("objectKey");
    expect(parsed).not.toHaveProperty("previewUrl");
  });
});
