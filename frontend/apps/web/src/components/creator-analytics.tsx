"use client";

import type { CreatorAnalyticsResponse } from "@streamflow/contracts";
import { BarChart3, CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchCreatorAnalytics } from "../lib/creator-analytics-api";
import { FeedbackState } from "./feedback-state";

function formatDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, { timeZone: "UTC" });
}

export function CreatorAnalyticsView({
  report,
  loading,
  error,
}: {
  report: CreatorAnalyticsResponse | null;
  loading: boolean;
  error: string;
}) {
  return (
    <section aria-labelledby="creator-analytics-heading">
      <div className="mb-4 flex items-center gap-3">
        <BarChart3 size={19} className="text-sf-focus" />
        <h2 id="creator-analytics-heading" className="text-xl font-semibold">
          Content stats
        </h2>
      </div>
      {error && (
        <p role="alert" className="mb-4 flex items-center gap-2 text-sm text-sf-text-secondary">
          <CircleAlert size={16} /> {error}
        </p>
      )}
      {loading ? (
        <FeedbackState kind="loading" title="Loading content stats" />
      ) : !report ? (
        <FeedbackState kind="error" title="Content stats are unavailable" message={error} />
      ) : report.items.length === 0 ? (
        <FeedbackState kind="empty" title="No creator content yet" />
      ) : (
        <div>
          <p className="mb-3 text-sm text-sf-text-muted">
            Signed-in playback session starts are counted across UTC calendar days. Collection began
            on{" "}
            <time dateTime={report.collectionStartedAt}>
              {formatDate(report.collectionStartedAt)}
            </time>{" "}
            (UTC).
          </p>
          {[
            { days: 7, complete: report.completeSevenDayWindow },
            { days: 30, complete: report.completeThirtyDayWindow },
          ].map(
            ({ days, complete }) =>
              !complete && (
                <p key={days} className="mb-3 text-xs text-sf-text-muted">
                  The {days}-day window is still building; its total includes only collected days.
                </p>
              ),
          )}
          <div className="rounded-lg border border-white/10 bg-sf-surface">
            <table className="w-full table-fixed text-left text-sm">
              <thead className="border-b border-white/10 text-xs text-sf-text-muted">
                <tr>
                  <th scope="col" className="w-1/2 p-3 font-medium">
                    Title
                  </th>
                  <th
                    scope="col"
                    className="px-1 py-3 text-right wrap-anywhere sm:px-3 font-medium"
                  >
                    7 UTC days
                  </th>
                  <th
                    scope="col"
                    className="px-1 py-3 text-right wrap-anywhere sm:px-3 font-medium"
                  >
                    30 UTC days
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {report.items.map((item) => (
                  <tr key={item.mediaId}>
                    <th scope="row" className="wrap-anywhere p-3 font-medium">
                      {item.title}
                    </th>
                    <td className="px-1 py-3 text-right wrap-anywhere sm:px-3 tabular-nums">
                      {item.playbackStarts7d}
                    </td>
                    <td className="px-1 py-3 text-right wrap-anywhere sm:px-3 tabular-nums">
                      {item.playbackStarts30d}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

export function CreatorAnalytics({ token }: { token: string }) {
  const [state, setState] = useState<{
    token: string;
    report: CreatorAnalyticsResponse | null;
    error: string;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchCreatorAnalytics(token, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setState({
        token,
        report: result.data ?? null,
        error: result.data ? "" : (result.error ?? "Your playback statistics could not be loaded."),
      });
    });
    return () => controller.abort();
  }, [token]);

  const current = state?.token === token ? state : null;
  return (
    <CreatorAnalyticsView
      report={current?.report ?? null}
      loading={!current}
      error={current?.error ?? ""}
    />
  );
}
