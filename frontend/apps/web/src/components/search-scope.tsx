import Link from "next/link";
import { kkphimHref } from "../lib/kkphim-state";
import { searchHref } from "../lib/search-state";

export function SearchScope({ query, active }: { query: string; active: "streamflow" | "kkphim" }) {
  return (
    <nav aria-label="Nguồn tìm kiếm" className="search-scope">
      <Link
        href={searchHref(query)}
        className="pill"
        aria-current={active === "streamflow" ? "page" : undefined}
      >
        StreamFlow
      </Link>
      <Link
        href={kkphimHref(query.trim().slice(0, 100))}
        className="pill"
        aria-current={active === "kkphim" ? "page" : undefined}
      >
        KKPhim
      </Link>
    </nav>
  );
}
