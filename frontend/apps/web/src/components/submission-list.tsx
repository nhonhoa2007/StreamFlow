"use client";

import type { MediaType, SubmissionDetail } from "@streamflow/contracts";
import { useEffect, useRef, useState } from "react";
import { type ReviewQueue, listReviews } from "../lib/reviews-api";
import { getMyMedia, listMyMedia } from "../lib/submissions-api";
import { FeedbackState } from "./feedback-state";
import {
  ModerationNotice,
  ReloadButton,
  SubmissionRow,
  isActiveSubmission,
  moderationField,
} from "./moderation-ui";

const pageSize = 20;

export function SubmissionList({
  token,
  queue,
  type,
}: { token: string; queue?: ReviewQueue; type?: MediaType }) {
  const [items, setItems] = useState<SubmissionDetail[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const currentRequest = useRef<AbortController>(null);
  const tokenRef = useRef(token);
  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    void load(queue, type);
    return () => currentRequest.current?.abort();
  }, [queue, type]);

  async function load(queue: ReviewQueue | undefined, type: MediaType | undefined, next?: string) {
    currentRequest.current?.abort();
    const controller = new AbortController();
    currentRequest.current = controller;
    setLoading(true);
    setError("");
    const request = { token: tokenRef.current, signal: controller.signal };
    const query = { limit: pageSize, type, cursor: next };
    const result = queue
      ? await listReviews(request, queue, query)
      : await listMyMedia(request, query);
    if (controller.signal.aborted) return;
    if (result.data) {
      const nextPage = result.data;
      setItems((current) =>
        next
          ? [...new Map([...current, ...nextPage.items].map((item) => [item.id, item])).values()]
          : nextPage.items,
      );
      setCursor(nextPage.hasMore ? nextPage.nextCursor : null);
    } else {
      setError(result.error);
    }
    setLoading(false);
  }

  const activeIds = queue
    ? ""
    : items
        .filter(isActiveSubmission)
        .map(({ id }) => id)
        .join(",");
  useEffect(() => {
    if (!activeIds) return;
    const controller = new AbortController();
    let timer: number;
    let delay = 3000;
    async function poll() {
      const request = { token: tokenRef.current, signal: controller.signal };
      const result = await Promise.all(
        activeIds.split(",").map(async (id) => [id, await getMyMedia(request, id)] as const),
      );
      if (controller.signal.aborted) return;
      const updates = new Map(result);
      setItems((current) =>
        current.flatMap((item) => {
          const update = updates.get(item.id);
          if (update?.status === 404) return [];
          return [update?.data && update.data.version >= item.version ? update.data : item];
        }),
      );
      delay = result.some(([, item]) => !item.data && item.status !== 404)
        ? Math.min(delay * 2, 12000)
        : 3000;
      timer = window.setTimeout(poll, delay);
    }
    timer = window.setTimeout(poll, delay);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [activeIds]);

  const detailPath = queue ? "/admin/reviews" : "/my-uploads";
  const heading = queue
    ? queue === "pending"
      ? "Pending review"
      : "Failed publications"
    : "Your uploads";
  return (
    <section aria-label={heading}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{heading}</h2>
        <ReloadButton onClick={() => void load(queue, type)} disabled={loading} />
      </div>
      {error && <ModerationNotice>{error}</ModerationNotice>}
      {items.length ? (
        <ul className="divide-y divide-white/10 rounded-lg border border-white/10 bg-sf-surface">
          {items.map((item) => (
            <SubmissionRow
              key={item.id}
              item={item}
              href={`${detailPath}/${item.id}`}
              review={Boolean(queue)}
            />
          ))}
        </ul>
      ) : loading ? (
        <FeedbackState kind="loading" title={queue ? "Loading review queue" : "Loading uploads"} />
      ) : (
        !error && (
          <FeedbackState
            kind="empty"
            title={
              queue === "pending"
                ? "No uploads awaiting review"
                : queue
                  ? "No failed publications"
                  : "No uploads yet"
            }
          />
        )
      )}
      {cursor && (
        <button
          type="button"
          className="button-secondary mt-4"
          disabled={loading}
          onClick={() => void load(queue, type, cursor)}
        >
          {loading ? "Loading…" : "Load more"}
        </button>
      )}
    </section>
  );
}

export function ReviewQueueList({ token }: { token: string }) {
  const [queue, setQueue] = useState<ReviewQueue>("pending");
  const [type, setType] = useState<MediaType>();
  return (
    <>
      <div className="mb-6 flex flex-wrap items-end gap-4">
        <label className="text-sm">
          Status
          <select
            className={moderationField}
            value={queue}
            onChange={(event) => setQueue(event.target.value as ReviewQueue)}
          >
            <option value="pending">Pending review</option>
            <option value="failed-publications">Failed publications</option>
          </select>
        </label>
        <label className="text-sm">
          Media type
          <select
            className={moderationField}
            value={type ?? ""}
            onChange={(event) => setType((event.target.value as MediaType) || undefined)}
          >
            <option value="">All media</option>
            <option value="AUDIO">Audio</option>
            <option value="VIDEO">Video</option>
          </select>
        </label>
      </div>
      <SubmissionList key={`${queue}:${type}`} queue={queue} type={type} token={token} />
    </>
  );
}
