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
          Saved KKPhim movies
        </h2>
        <span className="ml-auto text-xs text-sf-text-muted">{items.length} movies</span>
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
            <RotateCw size={15} /> Try again
          </button>
        </div>
      )}
      {loading && items.length === 0 ? (
        <FeedbackState kind="loading" title="Loading saved KKPhim movies" />
      ) : error && items.length === 0 ? (
        <FeedbackState
          kind="error"
          title="Couldn't load saved KKPhim movies"
          message={error}
          action={
            <button
              type="button"
              className="button-secondary inline-flex items-center gap-2"
              onClick={onRetry}
            >
              <RotateCw size={15} /> Try again
            </button>
          }
        />
      ) : items.length === 0 ? (
        <FeedbackState
          kind="empty"
          title="No KKPhim movies saved"
          message="Your KKPhim list is empty."
          action={
            <Link href="/kkphim" className="button-secondary">
              Browse KKPhim
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-x-6 gap-y-5">
          {items.map((item) => (
            <article
              key={`${item.provider}:${item.movieId}`}
              className="overflow-hidden rounded-md border border-white/10 bg-sf-surface"
            >
              <Link
                href={`/kkphim/${encodeURIComponent(item.slug)}?resume=1`}
                className="group block"
                aria-label={
                  item.progress
                    ? `Resume ${item.title}, episode ${item.progress.episodeName}`
                    : `Open ${item.title}`
                }
              >
                <div className="relative aspect-[2/3] overflow-hidden bg-sf-elevated">
                  {item.posterUrl ? (
                    <img
                      src={item.posterUrl}
                      alt={`Poster for ${item.title}`}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform group-hover:scale-[1.03]"
                    />
                  ) : (
                    <MediaArtwork title={item.title} type="VIDEO" className="h-full w-full" />
                  )}
                  <span className="absolute bottom-2 right-2 inline-flex size-9 items-center justify-center rounded-full bg-black/75 text-white">
                    <Play size={17} fill="currentColor" />
                  </span>
                </div>
              </Link>
              <div className="flex items-start gap-3 p-4">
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
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded border border-white/15 text-sf-text-muted hover:text-white disabled:opacity-50"
                  aria-label={`Remove ${item.title} from saved movies`}
                  title="Remove from saved movies"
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
        setError(result.error ?? "Your saved KKPhim movies could not be loaded.");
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
      setError(result.error ?? "This movie could not be removed. Please try again.");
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
