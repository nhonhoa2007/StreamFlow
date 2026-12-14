"use client";
import type { KkphimLibraryItem } from "@streamflow/contracts";
import { Bookmark, CircleAlert, LoaderCircle, Play, RotateCw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { fetchKkphimLibrary, removeKkphimMovie } from "../lib/kkphim-library-api";
import { FeedbackState } from "./feedback-state";
import { MediaArtwork } from "./media-artwork";

function formatPosition(positionMs: number) {
  const seconds = Math.floor(positionMs / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function KkphimSavedMoviesView({
  items,
  loading,
  error,
  pendingIds,
  onRemove,
  onRetry,
}: {
  items: KkphimLibraryItem[];
  loading: boolean;
  error: string;
  pendingIds: Set<string>;
  onRemove: (movieId: string) => void;
  onRetry: () => void;
}) {
  return (
    <section aria-labelledby="kkphim-library-heading">
      <div className="mb-5 flex items-center gap-3">
        <Bookmark size={19} className="text-sf-focus" />
        <h2 id="kkphim-library-heading" className="text-xl font-semibold">
          Phim KKPhim đã lưu
        </h2>
        <span className="ml-auto text-xs text-sf-text-muted">{items.length} phim</span>
      </div>
      {error && items.length > 0 && (
        <div role="alert" className="mb-4 flex items-center gap-2 text-sm text-sf-text-secondary">
          <CircleAlert size={16} />
          <span>{error}</span>
          <button
            type="button"
            className="ml-auto inline-flex min-h-9 items-center gap-2 px-2 text-sf-focus"
            onClick={onRetry}
          >
            <RotateCw size={15} /> Thử lại
          </button>
        </div>
      )}
      {loading && items.length === 0 ? (
        <FeedbackState kind="loading" title="Đang tải phim KKPhim đã lưu" />
      ) : error && items.length === 0 ? (
        <FeedbackState
          kind="error"
          title="Chưa tải được phim KKPhim đã lưu"
          message={error}
          action={
            <button
              type="button"
              className="button-secondary inline-flex items-center gap-2"
              onClick={onRetry}
            >
              <RotateCw size={15} /> Thử lại
            </button>
          }
        />
      ) : items.length === 0 ? (
        <FeedbackState
          kind="empty"
          title="Chưa có phim KKPhim đã lưu"
          message="Lưu một bộ phim để tìm lại ở đây."
          action={
            <Link href="/kkphim" className="button-secondary">
              Khám phá KKPhim
            </Link>
          }
        />
      ) : (
        <div className="provider-grid">
          {items.map((item) => (
            <article key={`${item.provider}:${item.movieId}`} className="provider-card">
              <Link
                href={`/kkphim/${encodeURIComponent(item.slug)}?resume=1`}
                className="group block"
                aria-label={
                  item.progress
                    ? `Xem tiếp ${item.title}, tập ${item.progress.episodeName}`
                    : `Chi tiết ${item.title}`
                }
              >
                <div className="provider-poster">
                  <MediaArtwork
                    title={item.title}
                    type="VIDEO"
                    imageUrl={item.posterUrl}
                    className="h-full w-full"
                  />
                  <span className="absolute bottom-2 right-2 inline-flex size-9 items-center justify-center rounded-full bg-black/75 text-white">
                    <Play size={17} fill="currentColor" />
                  </span>
                </div>
              </Link>
              <div className="flex items-start gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/kkphim/${encodeURIComponent(item.slug)}?resume=1`}
                    className="line-clamp-2 text-sm font-semibold hover:text-sf-focus"
                  >
                    {item.title}
                  </Link>
                  {item.progress ? (
                    <p className="mt-2 text-xs text-sf-text-muted">
                      Tập {item.progress.episodeName} · {formatPosition(item.progress.positionMs)}
                    </p>
                  ) : (
                    <p className="mt-2 text-xs text-sf-text-muted">Chưa bắt đầu xem</p>
                  )}
                </div>
                <button
                  type="button"
                  className="icon-button shrink-0 disabled:opacity-50"
                  aria-label={`Bỏ lưu ${item.title}`}
                  title="Bỏ lưu phim"
                  disabled={pendingIds.has(item.movieId)}
                  onClick={() => onRemove(item.movieId)}
                >
                  {pendingIds.has(item.movieId) ? (
                    <LoaderCircle size={16} className="animate-spin" />
                  ) : (
                    <Trash2 size={16} />
                  )}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export function KkphimSavedMovies() {
  const { user, accessToken } = useAuth();
  const ownerId = user?.id ?? null;
  const [loaded, setLoaded] = useState<{ ownerId: string | null; items: KkphimLibraryItem[] }>({
    ownerId: null,
    items: [],
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const items = loaded.ownerId === ownerId ? loaded.items : [];

  const load = useCallback(
    async (isActive: () => boolean = () => true) => {
      if (!ownerId || !accessToken) {
        setLoaded({ ownerId, items: [] });
        setLoading(false);
        setError("");
        return;
      }
      setLoading(true);
      const result = await fetchKkphimLibrary(accessToken);
      if (!isActive()) return;
      if (result.data) {
        setLoaded({ ownerId, items: result.data.items });
        setError("");
      } else {
        setLoaded((current) => (current.ownerId === ownerId ? current : { ownerId, items: [] }));
        setError(result.error ?? "Chưa tải được phim KKPhim đã lưu.");
      }
      setLoading(false);
    },
    [ownerId, accessToken],
  );

  useEffect(() => {
    let active = true;
    void load(() => active);
    return () => {
      active = false;
    };
  }, [load]);

  async function remove(movieId: string) {
    if (!accessToken || !ownerId) return;
    setPendingIds((current) => new Set(current).add(movieId));
    const result = await removeKkphimMovie(accessToken, movieId);
    setPendingIds((current) => {
      const next = new Set(current);
      next.delete(movieId);
      return next;
    });
    if (result.data?.saved === false) {
      setLoaded((current) => ({
        ownerId,
        items:
          current.ownerId === ownerId
            ? current.items.filter((item) => item.movieId !== movieId)
            : [],
      }));
      setError("");
    } else {
      setError(result.error ?? "Chưa bỏ lưu được phim này. Vui lòng thử lại.");
    }
  }

  return (
    <KkphimSavedMoviesView
      items={items}
      loading={loading}
      error={error}
      pendingIds={pendingIds}
      onRemove={(movieId) => void remove(movieId)}
      onRetry={() => void load()}
    />
  );
}
