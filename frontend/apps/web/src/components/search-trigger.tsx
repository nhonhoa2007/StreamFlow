"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function SearchTrigger() {
  const router = useRouter();
  const [query, setQuery] = useState("");

  function submitSearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    router.push(trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : "/search");
  }

  return (
    <search className="header-search">
      <form onSubmit={submitSearch}>
        <label>
          <span className="sr-only">Tìm phim, nghệ sĩ</span>
          <Search aria-hidden="true" size={18} />
          <input
            type="search"
            maxLength={100}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Tìm phim, nghệ sĩ…"
          />
        </label>
      </form>
    </search>
  );
}
