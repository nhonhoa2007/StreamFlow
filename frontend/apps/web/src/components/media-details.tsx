"use client";
import type { MediaDetail, MediaItem } from "@streamflow/contracts";
import { ArrowLeft, Check, ListPlus, Play, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { consumeDiscoverySelection } from "../lib/discovery-attribution";
import { useLibrary } from "../lib/library-context";
import { addPlaylistItem, fetchPlaylists } from "../lib/media-api";
import { usePlayback } from "../lib/playback-context";
import { FeedbackState } from "./feedback-state";
import { MediaArtwork } from "./media-artwork";
import { ClassificationLabels, MediaCard } from "./media-card";
import { formatMediaDuration } from "./media-primitives";
import { MediaRail } from "./media-rail";
export function MediaDetails({
  item,
  related,
  error,
  railSelection,
}: { item?: MediaDetail; related: MediaItem[]; error?: string; railSelection?: string }) {
  const { play, enqueue } = usePlayback();
  const { toggle, savedIds, pendingIds } = useLibrary();
  const { user } = useAuth();
  const router = useRouter();
  if (!item)
    return (
      <div className="page-content">
        <Link
          href="/"
          className="mb-7 inline-flex items-center gap-2 text-xs text-sf-text-secondary"
        >
          <ArrowLeft size={16} />
          Trở về khám phá
        </Link>
        <FeedbackState
          kind="error"
          title="Chưa tìm thấy nội dung này"
          message={
            error
              ? "Nội dung có thể đã được chuyển hoặc danh mục đang tạm thời gián đoạn."
              : "Khám phá danh mục để tìm nội dung khác."
          }
          action={
            <Link href="/search" className="button-secondary">
              Khám phá nội dung
            </Link>
          }
        />
      </div>
    );
  return (
    <div className="local-details">
      <Link href="/" className="detail-back">
        <ArrowLeft aria-hidden="true" size={20} />
        Trở về khám phá
      </Link>
      <section className="cinematic-feature detail-feature">
        <MediaArtwork
          mediaId={item.id}
          title={item.title}
          type={item.type}
          variant="hero"
          className="feature-art"
          priority
        />
        <div className="feature-scrim" />
        <div className="feature-copy">
          <p className="feature-kicker">
            {item.type === "AUDIO" ? "Audio StreamFlow" : "Phim StreamFlow"}
          </p>
          <h1>{item.title}</h1>
          <div className="feature-metadata flex flex-wrap gap-3">
            <span>{item.type === "AUDIO" ? "Audio" : "Phim"}</span>
            {item.durationMs ? <span>{formatMediaDuration(item.durationMs)}</span> : null}
          </div>
          <ClassificationLabels labels={item.classificationLabels} />
          <p className="feature-description">
            {item.type === "AUDIO"
              ? "Một âm thanh cho khoảng nghỉ của bạn. Nhấn phát và lắng nghe."
              : "Khám phá một câu chuyện trong bộ sưu tập StreamFlow."}
          </p>
          {item.artists.length > 0 && (
            <p className="mt-4 text-xs text-sf-text-secondary">
              Nghệ sĩ: {item.artists.map((artist) => artist.name).join(", ")}
            </p>
          )}
          {item.album && (
            <p className="mt-2 text-xs text-sf-text-muted">Album: {item.album.title}</p>
          )}
          <div className="feature-actions">
            <button
              type="button"
              className="button-primary"
              onClick={() =>
                void play(item, undefined, consumeDiscoverySelection(railSelection, item.id))
              }
            >
              <Play size={16} fill="currentColor" />
              {item.type === "AUDIO" ? "Nghe ngay" : "Xem ngay"}
            </button>
            <button
              type="button"
              className="button-secondary"
              onClick={() => void toggle(item.id)}
              aria-pressed={savedIds.has(item.id)}
              disabled={pendingIds.has(item.id)}
            >
              {savedIds.has(item.id) ? <Check size={17} /> : <Plus size={17} />}
              {savedIds.has(item.id) ? "Đã lưu" : "Thêm vào thư viện"}
            </button>
            <button
              type="button"
              aria-label="Thêm vào hàng đợi"
              title="Thêm vào hàng đợi"
              className="button-secondary"
              onClick={() => enqueue(item)}
            >
              <ListPlus size={18} />
              Thêm vào hàng đợi
            </button>
            <PlaylistPicker key={`${user?.id}:${item.id}`} mediaId={item.id} />
          </div>
        </div>
      </section>
      {related.length > 0 && (
        <div className="page-content">
          <MediaRail
            title="Có thể bạn cũng thích"
            items={related}
            viewAllHref="/search"
            renderItem={(item) => (
              <MediaCard
                item={item}
                onPlay={(item) => void play(item)}
                onOpenDetails={(item) => router.push(`/media/${item.id}`)}
              />
            )}
          />
        </div>
      )}
    </div>
  );
}

function PlaylistPicker({ mediaId }: { mediaId: string }) {
  const { accessToken, openAuthModal } = useAuth();
  const dialog = useRef<HTMLDialogElement>(null);
  const [playlists, setPlaylists] = useState<{ id: string; name: string }[]>();
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  async function open() {
    if (!accessToken) return openAuthModal();
    if (!dialog.current?.open) dialog.current?.showModal();
    setError(undefined);
    setMessage(undefined);
    setPlaylists(undefined);
    setPending(true);
    const result = await fetchPlaylists(accessToken);
    setPlaylists(result.data);
    setError(result.error);
    setPending(false);
  }
  async function add(playlistId: string) {
    if (!accessToken || pending) return;
    setPending(true);
    setMessage(undefined);
    const result = await addPlaylistItem(accessToken, playlistId, mediaId);
    setError(result.error);
    if (!result.error) setMessage("Đã thêm vào playlist.");
    setPending(false);
  }

  return (
    <>
      <button
        type="button"
        className="button-secondary"
        aria-haspopup="dialog"
        disabled={pending}
        onClick={() => void open()}
      >
        <ListPlus size={18} aria-hidden="true" /> Playlist
      </button>
      <dialog ref={dialog} aria-labelledby="playlist-picker-title" className="auth-dialog">
        <div className="space-y-5 p-5" aria-busy={pending}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold" id="playlist-picker-title">
              Thêm vào playlist
            </h2>
            <button
              type="button"
              className="button-secondary"
              onClick={() => dialog.current?.close()}
            >
              Đóng
            </button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-rose-200">
              {error}
            </p>
          )}
          {!playlists ? (
            pending ? (
              <output>Đang tải playlist…</output>
            ) : (
              <button type="button" className="button-secondary" onClick={() => void open()}>
                Thử lại
              </button>
            )
          ) : playlists.length === 0 ? (
            <Link
              href="/playlists"
              className="button-primary"
              onClick={() => dialog.current?.close()}
            >
              Tạo playlist trước
            </Link>
          ) : (
            <div className="grid min-w-0 gap-2">
              {playlists.map((playlist) => (
                <button
                  type="button"
                  className="pill playlist-choice"
                  key={playlist.id}
                  disabled={pending}
                  onClick={() => void add(playlist.id)}
                >
                  {playlist.name}
                </button>
              ))}
            </div>
          )}
          {message && <output className="block text-sm">{message}</output>}
        </div>
      </dialog>
    </>
  );
}
