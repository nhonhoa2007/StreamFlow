"use client";

import type { SubmissionDetail } from "@streamflow/contracts";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useAuth } from "../lib/auth-context";
import { FeedbackState } from "./feedback-state";

export const moderationField =
  "mt-1.5 w-full rounded-md border border-white/15 bg-sf-base px-3 py-2 text-sm text-sf-text-primary disabled:opacity-60";

export function ModerationNotice({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-md border border-rose-400/30 bg-rose-400/5 p-3 text-sm text-rose-200"
    >
      {children}
    </p>
  );
}

export function ModerationPage({
  admin,
  back,
  title,
  children,
}: {
  admin?: boolean;
  back?: { href: string; label: string };
  title: string;
  children: (token: string, userId: string) => ReactNode;
}) {
  const { user, accessToken, isLoading, openAuthModal } = useAuth();
  let content: ReactNode;
  if (isLoading) {
    content = <FeedbackState kind="loading" title="Loading account" />;
  } else if (!user || !accessToken) {
    content = (
      <FeedbackState
        kind="empty"
        title={admin ? "Sign in to review uploads" : "Sign in to manage uploads"}
        action={
          <button type="button" className="button-primary" onClick={openAuthModal}>
            Sign in
          </button>
        }
      />
    );
  } else if (admin && user.role !== "ADMIN") {
    content = (
      <FeedbackState
        kind="empty"
        title="Administrator access required"
        action={
          <Link href="/my-uploads" className="button-secondary">
            My uploads
          </Link>
        }
      />
    );
  } else {
    content = children(accessToken, user.id);
  }

  return (
    <div lang="en" className="page-content mx-auto max-w-5xl">
      {back && (
        <Link
          href={back.href}
          className="mb-5 inline-flex items-center gap-2 py-2 text-sm text-sf-text-secondary hover:text-white"
        >
          <ArrowLeft aria-hidden="true" size={16} />
          {back.label}
        </Link>
      )}
      <h1 className="page-title mb-6">{title}</h1>
      {content}
    </div>
  );
}

export function isActiveSubmission(item: SubmissionDetail) {
  return (
    item.processingStatus === "QUEUED" ||
    item.processingStatus === "PROCESSING" ||
    item.publicationStatus === "PUBLISHING" ||
    item.publicationStatus === "REMOVING"
  );
}

export function canEditSubmission(item: SubmissionDetail) {
  return (
    item.publicationStatus === "UNPUBLISHED" &&
    (item.moderationStatus === "DRAFT" || item.moderationStatus === "REJECTED") &&
    ["AWAITING_UPLOAD", "FAILED", "READY"].includes(item.processingStatus)
  );
}

export function canPreviewSubmission(item: SubmissionDetail) {
  return (
    item.processingStatus === "READY" &&
    Boolean(item.processingRunId) &&
    item.publicationStatus !== "REMOVING" &&
    item.publicationStatus !== "REMOVED"
  );
}

export function submissionStatus(item: SubmissionDetail) {
  if (item.publicationStatus === "PUBLISHED") return "Published";
  if (item.publicationStatus === "PUBLISHING") return "Publishing";
  if (item.publicationStatus === "FAILED") return "Publication failed";
  if (item.publicationStatus === "REMOVING") return "Removing";
  if (item.publicationStatus === "REMOVED") return "Removed";
  if (item.moderationStatus === "PENDING_REVIEW") return "Pending review";
  if (item.moderationStatus === "REJECTED") return "Rejected";
  if (item.moderationStatus === "APPROVED") return "Approved";
  return {
    AWAITING_UPLOAD: "Waiting for upload",
    QUEUED: "Queued for processing",
    PROCESSING: "Processing",
    READY: "Ready for review",
    FAILED: "Processing failed",
  }[item.processingStatus];
}

export function SubmissionStatus({ item }: { item: SubmissionDetail }) {
  const label = submissionStatus(item);
  return (
    <span className="pill">
      {item.processingStatus === "PROCESSING" ? `${label} · ${item.progressPercent}%` : label}
    </span>
  );
}

export function SubmissionRow({
  item,
  href,
  review,
}: { item: SubmissionDetail; href: string; review?: boolean }) {
  return (
    <li>
      <Link
        href={href}
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 hover:bg-white/5 sm:px-5"
      >
        <div className="min-w-0">
          <h3 className="break-words font-semibold">{item.title}</h3>
          <p className="mt-1 text-xs text-sf-text-muted">
            {item.type === "AUDIO" ? "Audio" : "Video"}
            {review && item.ownerEmail && ` · ${item.ownerEmail}`}
          </p>
        </div>
        <SubmissionStatus item={item} />
      </Link>
    </li>
  );
}

export function ReloadButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="button-secondary" onClick={onClick} disabled={disabled}>
      Refresh
    </button>
  );
}
