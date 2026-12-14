"use client";

import { Library } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { useLibrary } from "../lib/library-context";
import { createPlaylist, fetchHistory } from "../lib/media-api";
import { usePlayback } from "../lib/playback-context";
import { ContinueWatching } from "./continue-watching";
import { FeedbackState } from "./feedback-state";
import { KkphimSavedMovies } from "./kkphim-saved-movies";
import { MediaCard } from "./media-card";
import { PlaylistDialog } from "./playlist-dialog";
import { PlaylistList } from "./playlist-list";

export type LibraryTab = "all" | "saved" | "history" | "playlists";
export function LibrarySurface({ tab = "all" }: { tab?: LibraryTab }) {
  const { user, accessToken, isLoading, openAuthModal } = useAuth();
  if (!user || !accessToken || isLoading)
    return (
      <div className="page-content library-page">
        <h1 className="page-title">Không gian của bạn.</h1>
        {isLoading ? (
          <FeedbackState kind="loading" title="Đang mở thư viện" />
        ) : (
          <div className="library-guest">
            <Library aria-hidden="true" size={34} />
            <h2 className="section-title">Giữ những câu chuyện bạn yêu thích.</h2>
            <p>Đăng nhập để lưu nội dung, tạo playlist và tiếp tục từ nơi bạn đã dừng.</p>
            <button type="button" onClick={openAuthModal} className="button-primary">
              Đăng nhập
            </button>
          </div>
        )}
      </div>
    );
  return <OwnedLibrary key={user.id} ownerId={user.id} token={accessToken} tab={tab} />;
}

function OwnedLibrary({
  ownerId,
  token,
  tab,
}: { ownerId: string; token: string; tab: LibraryTab }) {
  const { favorites, loading, error, toggle, refresh } = useLibrary();
  const { play } = usePlayback();
  const router = useRouter();
  const [historyResult, setHistoryResult] = useState<
    (Awaited<ReturnType<typeof fetchHistory>> & { ownerId: string }) | undefined
  >();
  const [playlistRevision, setPlaylistRevision] = useState(0);
  const showHistory = tab === "all" || tab === "history";
  const showSaved = tab === "all" || tab === "saved";
  const showPlaylists = tab === "all" || tab === "playlists";
  useEffect(() => {
    if (!showHistory) return;
    let active = true;
    setHistoryResult(undefined);
    void fetchHistory(token).then((result) => {
      if (active) setHistoryResult({ ...result, ownerId });
    });
    return () => {
      active = false;
    };
  }, [ownerId, token, showHistory]);
  const currentHistory = historyResult?.ownerId === ownerId ? historyResult : undefined;
  const history = currentHistory?.items ?? [];
  return (
    <div className="page-content library-page">
      <div className="section-heading">
        <h1 className="page-title">Không gian của bạn.</h1>
        {tab !== "playlists" && (
          <PlaylistDialog
            onCreate={async (name) => {
              const result = await createPlaylist(token, { name });
              if (!result.data) return false;
              setPlaylistRevision((revision) => revision + 1);
              return true;
            }}
          />
        )}
      </div>
      <nav aria-label="Bộ lọc thư viện" className="browse-filters">
        {(
          [
            ["all", "Tất cả"],
            ["saved", "Đã lưu"],
            ["history", "Lịch sử"],
            ["playlists", "Playlist"],
          ] as const
        ).map(([value, label]) => (
          <Link
            key={value}
            className="pill"
            href={value === "all" ? "/library" : `/library?tab=${value}`}
            aria-current={tab === value ? "page" : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      {showHistory && <ContinueWatching title="Xem tiếp" />}
      {showSaved && (
        <>
          <KkphimSavedMovies />
          <section aria-label="Đã lưu trên StreamFlow" className="space-y-6">
            <div className="section-heading">
              <h2>Đã lưu trên StreamFlow</h2>
              <span className="text-sm text-sf-text-muted">{favorites.length} nội dung</span>
            </div>
            {loading ? (
              <FeedbackState kind="loading" title="Đang tải nội dung đã lưu" />
            ) : error ? (
              <FeedbackState
                kind="error"
                title="Chưa mở được nội dung đã lưu"
                message={error}
                action={
                  <button type="button" onClick={refresh} className="button-secondary">
                    Thử lại
                  </button>
                }
              />
            ) : favorites.length ? (
              <div className="local-media-grid">
                {favorites.map(({ media }) => (
                  <MediaCard
                    key={media.id}
                    item={media}
                    fluid
                    isFavorited
                    onPlay={(item) => void play(item)}
                    onOpenDetails={(item) => router.push(`/media/${item.id}`)}
                    onToggleFavorite={(item) => void toggle(item.id)}
                  />
                ))}
              </div>
            ) : (
              <FeedbackState
                kind="empty"
                title="Chưa có nội dung đã lưu"
                message="Lưu một nội dung để tìm lại ở đây."
                action={
                  <Link href="/search" className="button-secondary">
                    Khám phá nội dung
                  </Link>
                }
              />
            )}
          </section>
        </>
      )}
      {showHistory && (
        <section aria-label="Lịch sử" className="space-y-6">
          <div className="section-heading">
            <h2>Lịch sử</h2>
            {currentHistory && (
              <span className="text-sm text-sf-text-muted">{history.length} nội dung</span>
            )}
          </div>
          {!currentHistory ? (
            <FeedbackState kind="loading" title="Đang tải lịch sử" />
          ) : currentHistory.error ? (
            <FeedbackState
              kind="error"
              title="Chưa mở được lịch sử"
              message={currentHistory.error}
            />
          ) : history.length ? (
            <div className="local-media-grid">
              {history.map(({ media }) => (
                <MediaCard
                  key={media.id}
                  item={media}
                  fluid
                  onPlay={(item) => void play(item)}
                  onOpenDetails={(item) => router.push(`/media/${item.id}`)}
                />
              ))}
            </div>
          ) : (
            <FeedbackState
              kind="empty"
              title="Lịch sử đang trống"
              message="Phát một nội dung và bạn sẽ tìm thấy ở đây."
            />
          )}
        </section>
      )}
      {showPlaylists && <PlaylistList key={playlistRevision} compact={tab !== "playlists"} />}
    </div>
  );
}
