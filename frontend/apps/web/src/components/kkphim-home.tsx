import type { KkphimMovie } from "@streamflow/contracts";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { fetchKkphimMovies } from "../lib/kkphim-api";
import { FeedbackState } from "./feedback-state";
import { KkphimMovieCard } from "./kkphim-movie-card";

export async function KkphimHomeSection() {
  const { data, error } = await fetchKkphimMovies();
  return <KkphimHome items={data?.items ?? []} error={error} />;
}

export function KkphimHomeLoading() {
  return <KkphimHome items={[]} loading />;
}

export function KkphimHome({
  items,
  error,
  loading = false,
}: { items: KkphimMovie[]; error?: string; loading?: boolean }) {
  return (
    <section className="space-y-4" aria-labelledby="kkphim-home-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="kkphim-home-heading" className="text-xl font-semibold tracking-tight sm:text-2xl">
          Phim mới từ KKPhim
        </h2>
        <Link
          href="/kkphim"
          className="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-sf-text-secondary hover:text-white"
        >
          Xem tất cả <ArrowRight size={15} />
        </Link>
      </div>
      {loading || error || items.length === 0 ? (
        <FeedbackState
          kind={loading ? "loading" : error ? "error" : "empty"}
          title={
            loading
              ? "Đang tải phim từ KKPhim"
              : error
                ? "Chưa tải được phim từ KKPhim"
                : "Chưa có phim mới"
          }
          message={
            loading
              ? "Phim mới sẽ xuất hiện sau khi tải xong."
              : error
                ? "Bạn có thể mở danh mục KKPhim để thử lại."
                : "Khám phá danh mục KKPhim để tìm phim bạn muốn xem."
          }
          action={
            <Link href="/kkphim" className="button-secondary">
              Khám phá KKPhim
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 xl:grid-cols-6">
          {items.slice(0, 6).map((movie) => (
            <KkphimMovieCard key={movie.slug} movie={movie} />
          ))}
        </div>
      )}
    </section>
  );
}
