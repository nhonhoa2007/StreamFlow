import {
  CompleteUploadResponseSchema,
  type InitUploadRequest,
  InitUploadRequestSchema,
  InitUploadResponseSchema,
  type MediaType,
  PreviewResponseSchema,
  SubmissionDetailSchema,
  SubmissionPageSchema,
  type UpdateSubmissionMetadata,
  UploadLimitsSchema,
} from "@streamflow/contracts";
import { authenticatedFetch } from "./auth-fetch";
import { getApiBaseUrl } from "./media-api";

export type ModerationRequest = { token: string; baseUrl?: string; signal?: AbortSignal };
export type ModerationResult<T> =
  | { status: number; data: T; error?: never }
  | { status: number; data?: never; error: string };

export type SubmissionQuery = { cursor?: string; limit?: number; type?: MediaType };

export function submissionQuery({ cursor, limit, type }: SubmissionQuery): string {
  const query = new URLSearchParams();
  if (cursor) query.set("cursor", cursor);
  if (limit !== undefined) query.set("limit", String(limit));
  if (type) query.set("type", type);
  return query.size ? `?${query}` : "";
}

export async function moderationRequest<T>(
  request: ModerationRequest,
  path: string,
  schema: { safeParse: (input: unknown) => { success: true; data: T } | { success: false } },
  method = "GET",
  body?: unknown,
): Promise<ModerationResult<T>> {
  const { token, baseUrl, signal } = request;
  try {
    const response = await authenticatedFetch(`${getApiBaseUrl(baseUrl)}${path}`, token, {
      method,
      signal,
      cache: "no-store",
      ...(body !== undefined
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : {}),
    });
    const json = response.status === 204 ? true : await response.json().catch(() => undefined);
    if (!response.ok) {
      const message = json?.message;
      return {
        status: response.status,
        error: typeof message === "string" ? message : "The request could not be completed.",
      };
    }
    const parsed = schema.safeParse(json);
    return parsed.success
      ? { status: response.status, data: parsed.data }
      : { status: response.status, error: "StreamFlow returned an unexpected response." };
  } catch {
    return { status: 0, error: "Check your connection and try again." };
  }
}

const ownerPath = "/v1/me/media";
const mediaPath = (id: string) => `${ownerPath}/${encodeURIComponent(id)}`;

export function getUploadLimits(request: ModerationRequest) {
  return moderationRequest(request, "/v1/uploads/limits", UploadLimitsSchema);
}

export function createCreatorUpload(request: ModerationRequest, input: InitUploadRequest) {
  const parsed = InitUploadRequestSchema.safeParse(input);
  if (!parsed.success) {
    return Promise.resolve<ModerationResult<never>>({
      status: 400,
      error: parsed.error.issues[0]?.message ?? "Check the title and file type.",
    });
  }
  return moderationRequest(
    request,
    "/v1/uploads/init",
    InitUploadResponseSchema,
    "POST",
    parsed.data,
  );
}

export function completeCreatorUpload(request: ModerationRequest, uploadId: string) {
  return moderationRequest(
    request,
    `/v1/uploads/${encodeURIComponent(uploadId)}/complete`,
    CompleteUploadResponseSchema,
    "POST",
  );
}

export function listMyMedia(request: ModerationRequest, query: SubmissionQuery = {}) {
  return moderationRequest(request, `${ownerPath}${submissionQuery(query)}`, SubmissionPageSchema);
}

export function getMyMedia(request: ModerationRequest, id: string) {
  return moderationRequest(request, mediaPath(id), SubmissionDetailSchema);
}

export function updateMyMedia(
  request: ModerationRequest,
  id: string,
  input: UpdateSubmissionMetadata,
) {
  return moderationRequest(request, mediaPath(id), SubmissionDetailSchema, "PATCH", input);
}

export function resubmitMyMedia(request: ModerationRequest, id: string, expectedVersion: number) {
  return moderationRequest(request, `${mediaPath(id)}/resubmit`, SubmissionDetailSchema, "POST", {
    expectedVersion,
  });
}

export function retryMyProcessing(request: ModerationRequest, id: string, expectedVersion: number) {
  return moderationRequest(
    request,
    `${mediaPath(id)}/retry-processing`,
    SubmissionDetailSchema,
    "POST",
    { expectedVersion },
  );
}

export function deleteMyMedia(request: ModerationRequest, id: string, expectedVersion: number) {
  return moderationRequest<true>(
    request,
    mediaPath(id),
    {
      safeParse: (value) =>
        value === true ? { success: true, data: true as const } : { success: false },
    },
    "DELETE",
    { expectedVersion },
  );
}

export function issueMyPreview(request: ModerationRequest, id: string) {
  return moderationRequest(request, `${mediaPath(id)}/preview`, PreviewResponseSchema, "POST");
}
