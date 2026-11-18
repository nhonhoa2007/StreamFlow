import {
  RejectReviewSchema,
  SubmissionDetailSchema,
  SubmissionPageSchema,
} from "@streamflow/contracts";
import {
  type ModerationRequest,
  type ModerationResult,
  type SubmissionQuery,
  moderationRequest,
  submissionQuery,
} from "./submissions-api";

const queuePath = "/v1/admin/reviews";
const reviewPath = (id: string) => `${queuePath}/${encodeURIComponent(id)}`;
export type ReviewQueue = "pending" | "failed-publications";

export function listReviews(
  request: ModerationRequest,
  queue: ReviewQueue,
  query: SubmissionQuery = {},
) {
  const path = queue === "pending" ? queuePath : `${queuePath}/failed-publications`;
  return moderationRequest(request, `${path}${submissionQuery(query)}`, SubmissionPageSchema);
}

export function getReview(request: ModerationRequest, id: string) {
  return moderationRequest(request, reviewPath(id), SubmissionDetailSchema);
}

export function approveReview(request: ModerationRequest, id: string, expectedVersion: number) {
  return moderationRequest(request, `${reviewPath(id)}/approve`, SubmissionDetailSchema, "POST", {
    expectedVersion,
  });
}

export function rejectReview(
  request: ModerationRequest,
  id: string,
  expectedVersion: number,
  reason: string,
) {
  const parsed = RejectReviewSchema.safeParse({ mediaId: id, expectedVersion, reason });
  if (!parsed.success) {
    return Promise.resolve<ModerationResult<never>>({
      status: 400,
      error: "Enter a reason for rejection.",
    });
  }
  return moderationRequest(request, `${reviewPath(id)}/reject`, SubmissionDetailSchema, "POST", {
    expectedVersion,
    reason: parsed.data.reason,
  });
}

export function retryReviewPublication(
  request: ModerationRequest,
  id: string,
  expectedVersion: number,
) {
  return moderationRequest(
    request,
    `${reviewPath(id)}/retry-publication`,
    SubmissionDetailSchema,
    "POST",
    { expectedVersion },
  );
}
