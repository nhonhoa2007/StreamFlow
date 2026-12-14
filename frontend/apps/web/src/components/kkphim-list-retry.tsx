"use client";

import { fetchKkphimMovies, searchKkphimMovies } from "../lib/kkphim-api";
import { kkphimHref } from "../lib/kkphim-state";
import { usePageRetry } from "../lib/use-page-retry";
import { FeedbackState } from "./feedback-state";
import { KkphimResults } from "./kkphim-results";

export function KkphimListRetry({
  query,
  page,
  error,
}: { query: string; page: number; error?: string }) {
  const result = usePageRetry(kkphimHref(query, page), () =>
    query ? searchKkphimMovies(query, page) : fetchKkphimMovies(page),
  );
  if (result.data) return <KkphimResults query={query} data={result.data} />;
  if (result.loading) return <FeedbackState kind="loading" title="Đang tải lại phim từ KKPhim" />;
  return (
    <FeedbackState
      kind="error"
      title="KKPhim tạm thời chưa sẵn sàng"
      message={result.error ?? error}
      action={
        <button type="button" className="button-secondary" onClick={result.retry}>
          Thử lại
        </button>
      }
    />
  );
}
