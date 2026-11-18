import Link from "next/link";
import { FeedbackState } from "../../components/feedback-state";
import { KkphimMovieCard } from "../../components/kkphim-movie-card";
import { KkphimRetry } from "../../components/kkphim-retry";
import { fetchKkphimMovies, searchKkphimMovies } from "../../lib/kkphim-api";
import { kkphimHref, readKkphimQuery } from "../../lib/kkphim-state";

export const dynamic = "force-dynamic";

export default async function KkphimPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { query, page } = readKkphimQuery(await searchParams);
  const { data, error } = query
    ? await searchKkphimMovies(query, page)
    : await fetchKkphimMovies(page);
  const currentPage = data?.page ?? page;
  const totalPages = data?.totalPages ?? 0;
  const pages = [...new Set([1, currentPage - 1, currentPage, currentPage + 1, totalPages])]
    .filter((value) => value >= 1 && value <= totalPages)
    .sort((a, b) => a - b);
  return (
    <div className="page-content" lang="vi">
      <p className="eyebrow mb-2">Kho phim trực tuyến</p>
      <h1 className="page-title">Khám phá KKPhim</h1>
      <p className="mt-3 text-sm text-sf-text-secondary">
        Phim mới, phim bộ và những câu chuyện bạn yêu thích.
      </p>
      <form action="/kkphim" method="get" className="my-8 flex max-w-3xl flex-wrap gap-3">
        <label htmlFor="kkphim-search" className="sr-only">
          Tìm phim trên KKPhim
        </label>
        <input
          id="kkphim-search"
          name="q"
          type="search"
          defaultValue={query}
          maxLength={100}
          placeholder="Nhập tên phim…"
          className="min-h-12 min-w-0 flex-1 rounded-lg border border-white/15 bg-sf-surface px-4 text-sm"
        />
        <button className="button-primary" type="submit">
          Tìm phim
        </button>
        {query && (
          <Link href="/kkphim" className="button-secondary">
            Phim mới
          </Link>
        )}
      </form>
      {error ? (
        <FeedbackState
          kind="error"
          title="KKPhim tạm thời chưa sẵn sàng"
          message={error}
          action={<KkphimRetry />}
        />
      ) : !data?.items.length ? (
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
          <div className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {data.items.map((movie) => (
              <KkphimMovieCard key={movie.slug} movie={movie} />
            ))}
          </div>
        </>
      )}
      {!error && totalPages > 1 && (
        <nav
          aria-label="Phân trang KKPhim"
          className="mt-10 flex flex-wrap items-center justify-center gap-2"
        >
          {currentPage > 1 && (
            <Link className="pill" href={kkphimHref(query, currentPage - 1)}>
              Trước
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
                className="pill"
                href={kkphimHref(query, value)}
                aria-label={`Trang ${value}`}
                aria-current={value === currentPage ? "page" : undefined}
              >
                {value}
              </Link>
            </span>
          ))}
          {data?.hasMore && (
            <Link className="pill" href={kkphimHref(query, currentPage + 1)}>
              Sau
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
