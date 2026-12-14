import type { KkphimMoviePage } from "@streamflow/contracts";
import Link from "next/link";
import { kkphimHref } from "../lib/kkphim-state";
import { FeedbackState } from "./feedback-state";
import { KkphimMovieCard } from "./kkphim-movie-card";
import { PageLinkProgress } from "./link-progress";

export function KkphimResults({ query, data }: { query: string; data: KkphimMoviePage }) {
  const currentPage = data.page;
  const totalPages = data.totalPages;
  const pages = [...new Set([1, currentPage - 1, currentPage, currentPage + 1, totalPages])]
    .filter((value) => value >= 1 && value <= totalPages)
    .sort((a, b) => a - b);
  return (
    <>
      {!data.items.length ? (
        <FeedbackState
          kind="empty"
          title={query ? `Không tìm thấy phim cho “${query}”` : "Chưa có phim ở trang này"}
          message="Thử một tên phim khác hoặc quay về danh sách phim mới."
          action={
            <Link href="/kkphim" className="button-secondary">
              Xem phim mới
            </Link>
          }
        />
      ) : (
        <>
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">
              {query ? `Kết quả cho “${query}”` : "Phim mới cập nhật"}
            </h2>
            <p className="text-xs text-sf-text-muted">
              {data.totalItems.toLocaleString("vi-VN")} phim · Trang {currentPage}/{totalPages}
            </p>
          </div>
          <div className="provider-search-grid">
            {data.items.map((movie) => (
              <KkphimMovieCard key={movie.slug} movie={movie} />
            ))}
          </div>
        </>
      )}
      {totalPages > 1 && (
        <nav
          aria-label="Phân trang KKPhim"
          className="mt-10 flex flex-wrap items-center justify-center gap-2"
        >
          {currentPage > 1 && (
            <Link
              className="pill relative"
              href={kkphimHref(query, currentPage - 1)}
              aria-label="Trước"
            >
              Trước
              <PageLinkProgress />
            </Link>
          )}
          {pages.map((value, index) => (
            <span key={value} className="flex items-center gap-2">
              {index > 0 && value - pages[index - 1] > 1 && (
                <span className="px-1 text-sf-text-muted" aria-hidden="true">
                  …
                </span>
              )}
              <Link
                className="pill relative"
                href={kkphimHref(query, value)}
                aria-label={`Trang ${value}`}
                aria-current={value === currentPage ? "page" : undefined}
              >
                {value}
                <PageLinkProgress page={value} current={currentPage} />
              </Link>
            </span>
          ))}
          {data.hasMore && (
            <Link
              className="pill relative"
              href={kkphimHref(query, currentPage + 1)}
              aria-label="Sau"
            >
              Sau
              <PageLinkProgress />
            </Link>
          )}
        </nav>
      )}
    </>
  );
}
