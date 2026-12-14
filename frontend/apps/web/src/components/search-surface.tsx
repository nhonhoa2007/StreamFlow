"use client";

import type { MediaItem } from "@streamflow/contracts";
import { AudioLines, Film, Search, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { fetchMedia, searchMedia } from "../lib/media-api";
import {
  type ClassificationFilter,
  type MediaFilter,
  type SearchSort,
  searchHref,
} from "../lib/search-state";
import { usePageRetry } from "../lib/use-page-retry";
import { FeedbackState } from "./feedback-state";
import { InfiniteMediaGrid } from "./infinite-media-grid";
import { LinkProgress } from "./link-progress";
import { SearchScope } from "./search-scope";

export function SearchSurface({
  query,
  type,
  classification,
  items: initialItems,
  error: initialError,
  nextCursor: initialNextCursor = null,
  hasMore: initialHasMore = false,
  sort,
  minDurationMs,
  maxDurationMs,
  publishedAfter,
  publishedBefore,
}: {
  query: string;
  type?: MediaFilter;
  classification?: ClassificationFilter;
  items: MediaItem[];
  error?: string;
  nextCursor?: string | null;
  hasMore?: boolean;
  sort?: SearchSort;
  minDurationMs?: number;
  maxDurationMs?: number;
  publishedAfter?: string;
  publishedBefore?: string;
}) {
  const router = useRouter();
  const searchInput = useRef<HTMLInputElement>(null);
  const [input, setInput] = useState(query);
  const [classificationInput, setClassificationInput] = useState(classification ?? "");
  const [sortInput, setSortInput] = useState<SearchSort>(sort ?? "recent");
  const [minDurationInput, setMinDurationInput] = useState(
    minDurationMs ? String(minDurationMs / 60000) : "",
  );
  const [maxDurationInput, setMaxDurationInput] = useState(
    maxDurationMs ? String(maxDurationMs / 60000) : "",
  );
  const [publishedAfterInput, setPublishedAfterInput] = useState(publishedAfter ?? "");
  const [publishedBeforeInput, setPublishedBeforeInput] = useState(publishedBefore ?? "");
  const filters = [
    classification,
    sort,
    minDurationMs,
    maxDurationMs,
    publishedAfter,
    publishedBefore,
  ] as const;
  const appliedHref = searchHref(query, type, ...filters);
  function loadPage(cursor: string | undefined, signal: AbortSignal) {
    const options = {
      classification,
      cursor,
      limit: 20,
      signal,
      sort,
      minDurationMs,
      maxDurationMs,
      publishedAfter,
      publishedBefore,
    };
    return query
      ? searchMedia(query, type, undefined, options)
      : fetchMedia(undefined, { ...options, type });
  }
  const { data, loading, retry } = usePageRetry(initialError ? appliedHref : "", (signal) =>
    loadPage(undefined, signal),
  );
  const error = !data && initialError;
  const { items, nextCursor, hasMore } = data ?? {
    items: initialItems,
    nextCursor: initialNextCursor,
    hasMore: initialHasMore,
  };
  const classificationOptions = Array.from(
    new Set(items.flatMap((item) => item.classificationLabels ?? [])),
  ).sort();
  if (classification && !classificationOptions.includes(classification))
    classificationOptions.unshift(classification);
  const submitted = useRef<string | null>(null);
  const [pending, startTransition] = useTransition();
  // Keep only this page's last successful snapshot, including appended pages.
  const [loadedItems, setLoadedItems] = useState(items);
  useEffect(() => {
    if (!error && !items.length) setLoadedItems(items);
  }, [error, items]);
  const draftHref = searchHref(
    input,
    type,
    classificationInput,
    sortInput,
    Number(minDurationInput || 0) * 60000 || undefined,
    Number(maxDurationInput || 0) * 60000 || undefined,
    publishedAfterInput || undefined,
    publishedBeforeInput || undefined,
  );
  useEffect(() => {
    const ownChange = submitted.current === appliedHref;
    submitted.current = null;
    if (!ownChange) {
      setInput(query);
      setClassificationInput(classification ?? "");
      setSortInput(sort ?? "recent");
      setMinDurationInput(minDurationMs ? String(minDurationMs / 60000) : "");
      setMaxDurationInput(maxDurationMs ? String(maxDurationMs / 60000) : "");
      setPublishedAfterInput(publishedAfter ?? "");
      setPublishedBeforeInput(publishedBefore ?? "");
    }
  }, [
    appliedHref,
    query,
    classification,
    sort,
    minDurationMs,
    maxDurationMs,
    publishedAfter,
    publishedBefore,
  ]);
  const navigate = useCallback(
    (method: "push" | "replace") => {
      if (submitted.current === draftHref) return;
      submitted.current = draftHref;
      startTransition(() => {
        // Prime the exact query so concurrent searches don't share a partial route response.
        router.prefetch(draftHref);
        if (method === "push") router.push(draftHref);
        else router.replace(draftHref, { scroll: false });
      });
    },
    [draftHref, router],
  );
  useEffect(() => {
    if (draftHref === (submitted.current ?? appliedHref)) return;
    if (draftHref === appliedHref) {
      // Restore the current entry to supersede the in-flight search without
      // requesting the same results again or adding a Back step.
      submitted.current = null;
      window.history.replaceState(null, "", window.location.href);
      return;
    }
    const timer = setTimeout(() => navigate("replace"), 450);
    return () => clearTimeout(timer);
  }, [appliedHref, draftHref, navigate]);
  return (
    <div className="page-content search-page">
      <h1 className="page-title">Tìm một câu chuyện mới.</h1>
      <SearchScope query={input} active="streamflow" />
      <form
        className="search-form"
        onSubmit={(event) => {
          event.preventDefault();
          navigate("push");
        }}
      >
        <Search aria-hidden="true" size={24} />
        <input
          ref={searchInput}
          aria-label="Tìm trong StreamFlow"
          type="search"
          maxLength={100}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Tìm phim, audio, nghệ sĩ…"
        />
        {input && (
          <button
            type="button"
            onClick={() => {
              setInput("");
              searchInput.current?.focus();
            }}
            aria-label="Xóa tìm kiếm"
            className="icon-button"
          >
            <X aria-hidden="true" size={24} />
          </button>
        )}
      </form>
      <div className="search-filters">
        <label>
          <span>Phân loại</span>
          <select
            aria-label="Lọc phân loại"
            value={classificationInput}
            onChange={(event) => setClassificationInput(event.target.value)}
          >
            <option value="">Tất cả phân loại</option>
            {classificationOptions.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Sắp xếp</span>
          <select
            aria-label="Sắp xếp kết quả"
            value={sortInput}
            onChange={(event) => setSortInput(event.target.value as SearchSort)}
          >
            <option value="recent">Mới nhất</option>
            <option value="title_asc">Tên A–Z</option>
          </select>
        </label>
        <label>
          <span>Từ phút</span>
          <input
            aria-label="Thời lượng tối thiểu"
            inputMode="numeric"
            value={minDurationInput}
            onChange={(event) => setMinDurationInput(event.target.value.replace(/\D/g, ""))}
          />
        </label>
        <label>
          <span>Đến phút</span>
          <input
            aria-label="Thời lượng tối đa"
            inputMode="numeric"
            value={maxDurationInput}
            onChange={(event) => setMaxDurationInput(event.target.value.replace(/\D/g, ""))}
          />
        </label>
        <label>
          <span>Đăng từ ngày</span>
          <input
            aria-label="Đăng từ ngày"
            type="date"
            value={publishedAfterInput}
            onChange={(event) => setPublishedAfterInput(event.target.value)}
          />
        </label>
        <label>
          <span>Đăng trước ngày</span>
          <input
            aria-label="Đăng trước ngày"
            type="date"
            value={publishedBeforeInput}
            onChange={(event) => setPublishedBeforeInput(event.target.value)}
          />
        </label>
      </div>
      <div className="section-heading">
        <nav aria-label="Loại nội dung" className="browse-filters">
          <Link
            href={searchHref(query, undefined, ...filters)}
            className="pill relative"
            aria-current={!type ? "page" : undefined}
          >
            Tất cả
            <LinkProgress message="Đang lọc…" />
          </Link>
          <Link
            href={searchHref(query, "VIDEO", ...filters)}
            className="pill relative"
            aria-current={type === "VIDEO" ? "page" : undefined}
          >
            <Film aria-hidden="true" size={18} />
            Phim
            <LinkProgress message="Đang lọc…" />
          </Link>
          <Link
            href={searchHref(query, "AUDIO", ...filters)}
            className="pill relative"
            aria-current={type === "AUDIO" ? "page" : undefined}
          >
            <AudioLines aria-hidden="true" size={18} />
            Audio
            <LinkProgress message="Đang lọc…" />
          </Link>
        </nav>
        <p aria-live="polite" className="text-sm text-sf-text-muted">
          {pending
            ? "Đang tìm…"
            : error
              ? loadedItems.length
                ? `Kết quả trước đó: ${loadedItems.length} nội dung`
                : null
              : query
                ? `${items.length ? loadedItems.length : 0} nội dung đã tải`
                : "Khám phá bộ sưu tập"}
        </p>
      </div>
      {loading ? (
        <FeedbackState kind="loading" title="Đang tải lại kết quả" />
      ) : (
        error && (
          <FeedbackState
            kind="error"
            title="Chưa tìm được nội dung"
            message="Kiểm tra kết nối rồi thử lại."
            action={
              <button type="button" onClick={retry} className="button-secondary">
                Thử lại
              </button>
            }
          />
        )
      )}
      {!error && items.length === 0 && (
        <FeedbackState
          kind="empty"
          title={query ? `Không tìm thấy nội dung cho “${query}”` : "Nội dung mới sẽ sớm có mặt"}
          message="Thử tên khác hoặc tìm trong bộ sưu tập khác."
          action={
            <Link href="/search" className="button-secondary">
              Khám phá tất cả
            </Link>
          }
        />
      )}
      {(error ? loadedItems.length : items.length) > 0 && (
        <div className={pending ? "opacity-50" : ""} aria-busy={pending}>
          <InfiniteMediaGrid
            key={error ? "previous" : JSON.stringify([appliedHref, items, nextCursor, hasMore])}
            initial={
              error
                ? { items: loadedItems, nextCursor: null, hasMore: false }
                : { items, nextCursor, hasMore }
            }
            enabled={!pending && !error}
            onItemsChange={error ? undefined : setLoadedItems}
            loadPage={loadPage}
          />
        </div>
      )}
      <aside className="surface-note">
        <h2>Tìm trong đúng bộ sưu tập</h2>
        <p>
          Chọn StreamFlow để tìm video, audio và nghệ sĩ. Chọn KKPhim để tìm phim từ nhà cung cấp.
        </p>
      </aside>
    </div>
  );
}
