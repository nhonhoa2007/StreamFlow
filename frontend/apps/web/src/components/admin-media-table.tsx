"use client";
import type { AdminMediaRecord, TranscodeJobStatusResponse } from "@streamflow/contracts";
import { Pencil, Trash2 } from "lucide-react";
import { AdminJobStatus } from "./admin-job-status";
export function AdminMediaTable({
  items,
  jobs,
  filter,
  onFilter,
  onEdit,
  onDelete,
  onTranscode,
  retryingId,
}: {
  items: AdminMediaRecord[];
  jobs: Record<string, TranscodeJobStatusResponse | undefined>;
  filter: string;
  onFilter: (value: string) => void;
  onEdit: (item: AdminMediaRecord) => void;
  onDelete: (item: AdminMediaRecord) => void;
  onTranscode: (item: AdminMediaRecord) => void;
  retryingId?: string;
}) {
  const shown = items.filter(
    (item) =>
      filter === "all" ||
      (filter === "processing"
        ? ["QUEUED", "PROCESSING"].includes(jobs[item.id]?.status ?? "")
        : filter === "failed"
          ? jobs[item.id]?.status === "FAILED"
          : item.status === filter.toUpperCase()),
  );
  return (
    <div className="rounded-lg border border-white/10 bg-sf-surface p-5">
      <div className="mb-5 flex flex-wrap gap-2" role="tablist" aria-label="Media status">
        {["all", "draft", "ready", "processing", "failed"].map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={filter === value}
            onClick={() => onFilter(value)}
            className={filter === value ? "pill bg-white/15" : "pill"}
          >
            {value[0].toUpperCase() + value.slice(1)}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="py-8 text-center text-sm text-sf-text-muted">No titles in this view.</p>
      ) : (
        <div className="space-y-3">
          {shown.map((item) => {
            const job = jobs[item.id];
            const editable =
              (!item.moderationStatus || ["DRAFT", "REJECTED"].includes(item.moderationStatus)) &&
              (!item.processingStatus ||
                ["AWAITING_UPLOAD", "READY", "FAILED"].includes(item.processingStatus));
            const canRetry =
              job?.status === "FAILED" &&
              (!item.processingStatus || item.processingStatus === "FAILED") &&
              item.moderationStatus !== "APPROVED";
            return (
              <div
                key={item.id}
                className="flex flex-wrap items-center gap-3 border-t border-white/10 py-3"
              >
                <div className="min-w-0 basis-full wrap-anywhere sm:flex-1">
                  <p className="text-sm font-medium">{item.title}</p>
                  <p className="text-xs text-sf-text-muted">
                    {item.type} · {item.status} · {item.slug}
                  </p>
                </div>
                <AdminJobStatus
                  job={job}
                  onRetry={canRetry ? () => onTranscode(item) : undefined}
                  retrying={retryingId === item.id}
                />
                {editable && (
                  <button
                    type="button"
                    onClick={() => onEdit(item)}
                    className="icon-button"
                    aria-label={`Edit ${item.title}`}
                  >
                    <Pencil size={15} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onDelete(item)}
                  className="min-h-11 min-w-11 p-3 text-rose-300"
                  aria-label={`Delete ${item.title}`}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
