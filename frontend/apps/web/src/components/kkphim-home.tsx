import type { KkphimMovie } from "@streamflow/contracts";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { fetchKkphimMovies } from "../lib/kkphim-api";
import { FeedbackState } from "./feedback-state";
import { KkphimHero } from "./hero-banner";
import { KkphimMovieCard } from "./kkphim-movie-card";

export async function KkphimHomeSection({ featured = false }: { featured?: boolean } = {}) {
  const { data, error } = await fetchKkphimMovies();
  return <KkphimHome items={data?.items ?? []} error={error} featured={featured} />;
}
export function KkphimHomeLoading({ featured = false }: { featured?: boolean } = {}) {
  return <KkphimHome items={[]} loading featured={featured} />;
}
export function KkphimHome({
  items,
  error,
  loading = false,
  featured = false,
}: {
  items: KkphimMovie[];
  error?: string;
  loading?: boolean;
  featured?: boolean;
}) {
  return (
    <>
      {featured && !error && !loading && items[0] && <KkphimHero movie={items[0]} />}
      <section
        className={`${featured ? "page-content " : ""}space-y-6`}
        aria-labelledby="kkphim-home-heading"
      >
        <div className="section-heading">
          <h2 id="kkphim-home-heading">Phim mới từ KKPhim</h2>
          <Link href="/kkphim">
            Khám phá thêm <ChevronRight aria-hidden="true" size={24} />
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
          <div className="provider-grid">
            {items.slice(0, 6).map((movie) => (
              <KkphimMovieCard key={movie.slug} movie={movie} />
            ))}
          </div>
        )}
      </section>
    </>
  );
}
