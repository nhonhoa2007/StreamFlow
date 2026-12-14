import { Search } from "lucide-react";
import Link from "next/link";
import { KkphimListRetry } from "../../components/kkphim-list-retry";
import { KkphimResults } from "../../components/kkphim-results";
import { SearchScope } from "../../components/search-scope";
import { fetchKkphimMovies, searchKkphimMovies } from "../../lib/kkphim-api";
import { readKkphimQuery } from "../../lib/kkphim-state";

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
  return (
    <div className="page-content search-page" lang="vi">
      <h1 className="page-title">Tìm một câu chuyện mới.</h1>
      <SearchScope query={query} active="kkphim" />
      <form action="/kkphim" method="get" className="search-form">
        <Search aria-hidden="true" size={24} />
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
          className="min-w-0 flex-1"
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
      {data ? (
        <KkphimResults query={query} data={data} />
      ) : (
        <KkphimListRetry query={query} page={page} error={error} />
      )}
    </div>
  );
}
