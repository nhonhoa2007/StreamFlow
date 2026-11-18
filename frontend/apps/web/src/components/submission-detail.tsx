"use client";

import type { SubmissionDetail } from "@streamflow/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { approveReview, getReview, rejectReview, retryReviewPublication } from "../lib/reviews-api";
import {
  type ModerationRequest,
  type ModerationResult,
  deleteMyMedia,
  getMyMedia,
  resubmitMyMedia,
  retryMyProcessing,
  updateMyMedia,
} from "../lib/submissions-api";
import { FeedbackState } from "./feedback-state";
import {
  ModerationNotice,
  ReloadButton,
  SubmissionStatus,
  canEditSubmission,
  canPreviewSubmission,
  isActiveSubmission,
  moderationField,
} from "./moderation-ui";
import { PrivatePreview } from "./private-preview";

type Action = (request: ModerationRequest) => Promise<ModerationResult<SubmissionDetail | true>>;

function useSubmissionDetail(token: string, id: string, review: boolean) {
  const [item, setItem] = useState<SubmissionDetail>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const tokenRef = useRef(token);
  const read = useRef<AbortController>(null);
  const write = useRef<AbortController>(null);
  const get = review ? getReview : getMyMedia;

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  const load = useCallback(
    async (background = false) => {
      if (background && (write.current || read.current)) return false;
      read.current?.abort();
      const controller = new AbortController();
      read.current = controller;
      if (!background) {
        setLoading(true);
        setLoadError("");
      }
      const result = await get({ token: tokenRef.current, signal: controller.signal }, id);
      if (controller.signal.aborted) return false;
      read.current = null;
      if (result.data) {
        setItem(result.data);
        setLoadError("");
      } else if (!background || result.status === 404 || result.status === 403) {
        if (result.status === 404 || result.status === 403) setItem(undefined);
        setLoadError(result.error);
      }
      setLoading(false);
      return Boolean(result.data);
    },
    [get, id],
  );

  useEffect(() => {
    void load();
    return () => {
      read.current?.abort();
      write.current?.abort();
    };
  }, [load]);

  const active = item && isActiveSubmission(item);
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let delay = 3000;
    let timer: number;
    async function poll() {
      const ok = await load(true);
      if (stopped) return;
      delay = ok ? 3000 : Math.min(delay * 2, 12000);
      timer = window.setTimeout(poll, delay);
    }
    timer = window.setTimeout(poll, delay);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      // Any in-flight response is superseded by a mutation or cancelled when the detail unmounts.
    };
  }, [active, load]);

  async function perform(action: Action) {
    if (write.current) return;
    read.current?.abort();
    read.current = null;
    const controller = new AbortController();
    write.current = controller;
    setBusy(true);
    setActionError("");
    const result = await action({ token: tokenRef.current, signal: controller.signal });
    if (controller.signal.aborted) return;
    write.current = null;
    setBusy(false);
    if (result.data) {
      if (result.data !== true) setItem(result.data);
      return result.data;
    }
    if (result.status === 409) {
      setActionError(`${result.error}. Refreshing the latest submission.`);
      await load();
    } else {
      setActionError(result.error);
      if (result.status === 404 || result.status === 403) await load();
    }
  }

  return { item, loading, busy, loadError, actionError, load, perform };
}

function SubmissionSummary({ item, review }: { item: SubmissionDetail; review: boolean }) {
  const duration = item.durationMs === null ? null : Math.floor(item.durationMs / 1000);
  return (
    <section
      aria-labelledby="submission-title"
      className="space-y-4 rounded-lg border border-white/10 bg-sf-surface p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="mb-1 text-xs text-sf-text-muted">
            {item.type === "AUDIO" ? "Audio" : "Video"}
          </p>
          <h2 id="submission-title" className="break-words text-xl font-semibold">
            {item.title}
          </h2>
        </div>
        <SubmissionStatus item={item} />
      </div>
      {item.description && (
        <p className="whitespace-pre-wrap break-words text-sm text-sf-text-secondary">
          {item.description}
        </p>
      )}
      <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
        {review && (
          <div>
            <dt className="text-xs text-sf-text-muted">Creator</dt>
            <dd className="break-all">{item.ownerEmail ?? "Unknown creator"}</dd>
          </div>
        )}
        {duration !== null && (
          <div>
            <dt className="text-xs text-sf-text-muted">Duration</dt>
            <dd>
              {Math.floor(duration / 60)}:{String(duration % 60).padStart(2, "0")}
            </dd>
          </div>
        )}
        {item.submittedAt && (
          <div>
            <dt className="text-xs text-sf-text-muted">Submitted</dt>
            <dd>
              <time dateTime={item.submittedAt}>{new Date(item.submittedAt).toLocaleString()}</time>
            </dd>
          </div>
        )}
      </dl>
      {item.processingStatus === "PROCESSING" && (
        <progress
          aria-label="Processing progress"
          className="w-full accent-sf-accent"
          value={item.progressPercent}
          max={100}
        />
      )}
      {item.rejectionReason && item.moderationStatus === "REJECTED" && (
        <div className="rounded-md border border-white/10 bg-sf-base p-3">
          <h3 className="mb-1 text-sm font-semibold">Rejection reason</h3>
          <p className="whitespace-pre-wrap break-words text-sm text-sf-text-secondary">
            {item.rejectionReason}
          </p>
        </div>
      )}
      {(item.processingStatus === "FAILED" || item.publicationStatus === "FAILED") && (
        <ModerationNotice>
          {item.errorMessage ??
            (item.processingStatus === "FAILED"
              ? "Processing could not be completed."
              : "The media could not be published.")}
        </ModerationNotice>
      )}
      {item.publicationStatus === "PUBLISHED" && (
        <Link href={`/media/${item.id}`} className="button-secondary">
          Open public page
        </Link>
      )}
    </section>
  );
}

function MetadataForm({
  item,
  busy,
  save,
  close,
}: {
  item: SubmissionDetail;
  busy: boolean;
  save: (title: string, description: string | null) => void;
  close: () => void;
}) {
  const [title, setTitle] = useState(item.title);
  const [description, setDescription] = useState(item.description ?? "");
  return (
    <form
      className="space-y-4 rounded-lg border border-white/10 bg-sf-surface p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim()) save(title.trim(), description.trim() || null);
      }}
    >
      <h2 className="text-lg font-semibold">Edit details</h2>
      <label className="block text-sm">
        Title
        <input
          className={moderationField}
          value={title}
          required
          maxLength={255}
          disabled={busy}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <label className="block text-sm">
        Description
        <textarea
          className={moderationField}
          value={description}
          maxLength={5000}
          rows={3}
          disabled={busy}
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-3">
        <button type="submit" className="button-primary" disabled={busy || !title.trim()}>
          Save changes
        </button>
        <button type="button" className="button-secondary" onClick={close} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function CreatorActions({
  item,
  busy,
  perform,
}: {
  item: SubmissionDetail;
  busy: boolean;
  perform: (action: Action) => Promise<SubmissionDetail | true | undefined>;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<SubmissionDetail>();
  const editable = canEditSubmission(item);
  const canRetry =
    item.processingStatus === "FAILED" &&
    Boolean(item.processingRunId) &&
    item.moderationStatus !== "APPROVED" &&
    item.publicationStatus === "UNPUBLISHED";
  const canResubmit =
    item.processingStatus === "READY" &&
    item.moderationStatus === "REJECTED" &&
    item.publicationStatus === "UNPUBLISHED";
  const canDelete = item.publicationStatus !== "REMOVING" && item.publicationStatus !== "REMOVED";

  async function remove() {
    if (!window.confirm(`Delete “${item.title}”?`)) return;
    if (await perform((request) => deleteMyMedia(request, item.id, item.version)))
      router.push("/my-uploads");
  }

  return (
    <>
      {editable && editing?.version === item.version && (
        <MetadataForm
          item={editing}
          busy={busy}
          close={() => setEditing(undefined)}
          save={async (title, description) => {
            const result = await perform((request) =>
              updateMyMedia(request, item.id, {
                title,
                description,
                expectedVersion: editing.version,
              }),
            );
            if (result) setEditing(undefined);
          }}
        />
      )}
      <div className="flex flex-wrap gap-3">
        {editable && editing?.version !== item.version && (
          <button
            type="button"
            className="button-secondary"
            disabled={busy}
            onClick={() => setEditing(item)}
          >
            Edit details
          </button>
        )}
        {canResubmit && (
          <button
            type="button"
            className="button-primary"
            disabled={busy || editing?.version === item.version}
            onClick={() =>
              void perform((request) => resubmitMyMedia(request, item.id, item.version))
            }
          >
            Resubmit for review
          </button>
        )}
        {canRetry && (
          <button
            type="button"
            className="button-primary"
            disabled={busy || editing?.version === item.version}
            onClick={() =>
              void perform((request) => retryMyProcessing(request, item.id, item.version))
            }
          >
            Retry processing
          </button>
        )}
        {canDelete && (
          <button
            type="button"
            className="button-secondary text-rose-200"
            disabled={busy}
            onClick={() => void remove()}
          >
            Delete upload
          </button>
        )}
      </div>
    </>
  );
}

function ReviewActions({
  item,
  busy,
  perform,
}: {
  item: SubmissionDetail;
  busy: boolean;
  perform: (action: Action) => Promise<SubmissionDetail | true | undefined>;
}) {
  const [reason, setReason] = useState("");
  const canDecide =
    item.processingStatus === "READY" &&
    item.moderationStatus === "PENDING_REVIEW" &&
    item.publicationStatus === "UNPUBLISHED";
  const canRetry = item.moderationStatus === "APPROVED" && item.publicationStatus === "FAILED";

  function reject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reason.trim())
      void perform((request) => rejectReview(request, item.id, item.version, reason));
  }

  if (canRetry) {
    return (
      <button
        type="button"
        className="button-primary"
        disabled={busy}
        onClick={() =>
          void perform((request) => retryReviewPublication(request, item.id, item.version))
        }
      >
        Retry publication
      </button>
    );
  }
  if (!canDecide) return null;

  return (
    <section className="space-y-4 rounded-lg border border-white/10 bg-sf-surface p-5">
      <h2 className="text-lg font-semibold">Review decision</h2>
      <button
        type="button"
        className="button-primary"
        disabled={busy}
        onClick={() => void perform((request) => approveReview(request, item.id, item.version))}
      >
        Approve and publish
      </button>
      <form className="space-y-3 border-t border-white/10 pt-4" onSubmit={reject}>
        <label className="block text-sm">
          Rejection reason
          <textarea
            className={moderationField}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            required
            maxLength={5000}
            rows={3}
            disabled={busy}
          />
        </label>
        <button
          type="submit"
          className="button-secondary text-rose-200"
          disabled={busy || !reason.trim()}
        >
          Reject upload
        </button>
      </form>
    </section>
  );
}

export function SubmissionDetailView({
  token,
  id,
  review = false,
}: { token: string; id: string; review?: boolean }) {
  const { item, loading, busy, loadError, actionError, load, perform } = useSubmissionDetail(
    token,
    id,
    review,
  );
  return (
    <div className="space-y-5">
      {actionError && <ModerationNotice>{actionError}</ModerationNotice>}
      {loading && !item && (
        <FeedbackState kind="loading" title={review ? "Loading review" : "Loading upload"} />
      )}
      {loadError && (
        <FeedbackState
          kind="error"
          title={review ? "Could not load review" : "Could not load upload"}
          message={loadError}
          action={<ReloadButton onClick={() => void load()} />}
        />
      )}
      {item && (
        <>
          <SubmissionSummary item={item} review={review} />
          {canPreviewSubmission(item) && (
            <PrivatePreview
              key={`${item.id}:${item.version}:${item.processingRunId}`}
              token={token}
              id={id}
            />
          )}
          {review ? (
            <ReviewActions
              key={item.version}
              item={item}
              busy={busy || loading}
              perform={perform}
            />
          ) : (
            <CreatorActions item={item} busy={busy || loading} perform={perform} />
          )}
        </>
      )}
    </div>
  );
}
