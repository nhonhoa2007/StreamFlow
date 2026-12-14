"use client";

import type { MediaItem, PaginatedMediaResponse } from "@streamflow/contracts";
import { Heart, ListPlus, Play } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLibrary } from "../lib/library-context";
import { fetchMedia } from "../lib/media-api";
import { usePlayback } from "../lib/playback-context";
import { useInfiniteMedia } from "../lib/use-infinite-media";
import { usePageRetry } from "../lib/use-page-retry";
import { FeedbackState } from "./feedback-state";
import { InfiniteLoadingStatus } from "./infinite-loading-status";
import { MediaArtwork } from "./media-artwork";
import { MediaCard } from "./media-card";
import { formatMediaDuration } from "./media-primitives";

export function AudioSurface({
  initialItems,
  initialNextCursor = null,
  initialHasMore = false,
  error,
}: {
  initialItems: MediaItem[];
  initialNextCursor?: string | null;
  initialHasMore?: boolean;
  error?: string;
}) {
  const { data, loading, retry } = usePageRetry("/audio", (signal) =>
    fetchMedia(undefined, { type: "AUDIO", signal }),
  );
  if (error && !data) {
    return (
      <div className="page-content audio-page">
        <h1 className="page-title">Audio</h1>
        {loading ? (
          <FeedbackState kind="loading" title="Đang tải lại audio" />
        ) : (
          <FeedbackState
            kind="error"
            title="Chưa tải được audio"
            message="Dịch vụ âm thanh đang tạm gián đoạn. Vui lòng thử lại sau."
            action={
              <button type="button" className="button-secondary" onClick={retry}>
                Thử lại
              </button>
            }
          />
        )}
      </div>
    );
  }
  return (
    <AudioContent
      initial={
        data ?? { items: initialItems, nextCursor: initialNextCursor, hasMore: initialHasMore }
      }
    />
  );
}

function AudioContent({ initial }: { initial: PaginatedMediaResponse }) {
  const router = useRouter();
  const { play, enqueue } = usePlayback();
  const { savedIds, pendingIds, toggle } = useLibrary();
  const pagination = useInfiniteMedia(
    { ...initial, items: initial.items.filter((item) => item.type === "AUDIO") },
    (cursor, signal) => fetchMedia(undefined, { type: "AUDIO", cursor, signal, limit: 20 }),
  );
  const tracks = pagination.items.filter((item) => item.type === "AUDIO");
  const feature = tracks[0];
  return (
    <div className="page-content audio-page">
      {feature ? (
        <section className="audio-feature" aria-label="Audio nổi bật">
          <MediaArtwork
            title={feature.title}
            type="AUDIO"
            variant="square"
            className="audio-feature-cover"
          />
          <div>
            <h1 className="page-title">
              Những âm thanh
              <br />
              để trở về với mình.
            </h1>
            <p>Không cần chọn một câu chuyện. Chỉ cần nhấn phát.</p>
            <button type="button" className="button-primary" onClick={() => void play(feature)}>
              <Play aria-hidden="true" size={24} />
              Nghe {feature.title}
            </button>
          </div>
        </section>
      ) : (
        <h1 className="page-title">Audio</h1>
      )}
      {!tracks.length && (
        <FeedbackState
          kind="empty"
          title="Chưa có bản audio nào"
          message="Audio mới sẽ xuất hiện khi được thêm vào bộ sưu tập."
          action={
            <Link href="/search" className="button-secondary">
              Khám phá StreamFlow
            </Link>
          }
        />
      )}
      {tracks.length > 0 && (
        <>
          <section className="space-y-6" aria-labelledby="audio-collection-heading">
            <h2 id="audio-collection-heading" className="section-title">
              Bật một nhịp mới
            </h2>
            <div className="audio-collection">
              {tracks.slice(0, 5).map((item) => (
                <MediaCard
                  key={item.id}
                  item={item}
                  fluid
                  variant="square"
                  onPlay={(track) => void play(track)}
                  onOpenDetails={(track) => router.push(`/media/${track.id}`)}
                  onToggleFavorite={(track) => void toggle(track.id)}
                  isFavorited={savedIds.has(item.id)}
                />
              ))}
            </div>
          </section>
          <section aria-labelledby="audio-tracks-heading" className="space-y-6">
            <h2 id="audio-tracks-heading" className="section-title">
              Danh sách phát
            </h2>
            <ol className="audio-tracks">
              {tracks.map((item, index) => (
                <li key={item.id} className="audio-track">
                  <span className="track-number" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Nghe ${item.title}`}
                    onClick={() => void play(item)}
                  >
                    <Play aria-hidden="true" size={24} />
                  </button>
                  <Link href={`/media/${item.id}`} className="track-title">
                    {item.title}
                  </Link>
                  <span className="track-duration">
                    {item.durationMs ? formatMediaDuration(item.durationMs) : "Audio"}
                  </span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Thêm ${item.title} vào hàng đợi`}
                    onClick={() => enqueue(item)}
                  >
                    <ListPlus aria-hidden="true" size={24} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={
                      savedIds.has(item.id) ? `Bỏ lưu ${item.title}` : `Lưu ${item.title}`
                    }
                    aria-pressed={savedIds.has(item.id)}
                    disabled={pendingIds.has(item.id)}
                    onClick={() => void toggle(item.id)}
                  >
                    <Heart
                      aria-hidden="true"
                      size={20}
                      fill={savedIds.has(item.id) ? "currentColor" : "none"}
                    />
                  </button>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
      <InfiniteLoadingStatus {...pagination} hasItems={tracks.length > 0} />
    </div>
  );
}
