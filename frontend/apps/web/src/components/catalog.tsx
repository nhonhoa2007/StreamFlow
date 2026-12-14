"use client";

import type { MediaItem, PaginatedMediaResponse } from "@streamflow/contracts";
import { Headphones } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useLibrary } from "../lib/library-context";
import { fetchMedia } from "../lib/media-api";
import { usePlayback } from "../lib/playback-context";
import { useInfiniteMedia } from "../lib/use-infinite-media";
import { ContinueWatching } from "./continue-watching";
import { FeedbackState } from "./feedback-state";
import { HeroBanner, LocalFeatureContext } from "./hero-banner";
import { buildHomeSections } from "./home-content";
import { HomeSections } from "./home-sections";
import { InfiniteLoadingStatus } from "./infinite-loading-status";
import { MediaCard } from "./media-card";
import { TrendingRail } from "./trending-rail";
export { formatMediaDuration as formatDuration } from "./media-primitives";

type CatalogProps = {
  initialItems?: MediaItem[];
  initialNextCursor?: string | null;
  initialHasMore?: boolean;
  error?: string;
  children?: ReactNode;
};

export function CatalogView(props: CatalogProps) {
  const [recovered, setRecovered] = useState<PaginatedMediaResponse>();
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function retry() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    const result = await fetchMedia(undefined, { signal: controller.signal });
    if (controller.signal.aborted) return;
    request.current = null;
    setLoading(false);
    if (result.data) setRecovered(result.data);
  }

  // A successful retry seeds a fresh pagination store, leaving the app player mounted.
  return (
    <CatalogContent
      key={recovered ? "recovered" : "initial"}
      initialItems={recovered?.items ?? props.initialItems}
      initialNextCursor={recovered ? recovered.nextCursor : props.initialNextCursor}
      initialHasMore={recovered?.hasMore ?? props.initialHasMore}
      error={recovered ? undefined : props.error}
      loading={loading}
      retry={retry}
    >
      {props.children}
    </CatalogContent>
  );
}

function CatalogContent({
  initialItems = [],
  initialNextCursor = null,
  initialHasMore = false,
  error,
  children,
  loading,
  retry,
}: CatalogProps & { loading: boolean; retry: () => void }) {
  const pagination = useInfiniteMedia(
    { items: initialItems, nextCursor: initialNextCursor, hasMore: initialHasMore },
    (cursor, signal) => fetchMedia(undefined, { cursor, limit: 20, signal }),
  );
  const { items } = pagination;
  const router = useRouter();
  const { play } = usePlayback();
  const { savedIds, toggle } = useLibrary();
  const feature = buildHomeSections(initialItems).featured;
  return (
    <div className="home-discovery">
      {feature ? <HeroBanner item={feature} /> : children}
      <div className="page-content home-content">
        {loading ? (
          <FeedbackState kind="loading" title="Đang tải lại nội dung StreamFlow" />
        ) : error ? (
          <FeedbackState
            kind="error"
            title="Chưa tải được nội dung StreamFlow"
            message="Danh mục phim và audio hiện chưa khả dụng. Bạn vẫn có thể khám phá phim từ KKPhim."
            action={
              <button type="button" className="button-secondary" onClick={retry}>
                Thử lại
              </button>
            }
          />
        ) : !feature ? (
          <FeedbackState
            kind="empty"
            title="Chưa có nội dung StreamFlow"
            message="Phim và audio mới sẽ xuất hiện khi được thêm vào. Khám phá KKPhim trong lúc chờ."
            action={
              <Link href="/kkphim" className="button-secondary">
                Khám phá KKPhim
              </Link>
            }
          />
        ) : null}
        <ContinueWatching />
        <nav aria-label="Khám phá nội dung" className="browse-filters">
          <Link href="/search" className="pill" aria-current="page">
            Tất cả
          </Link>
          <Link href="/search?type=VIDEO" className="pill">
            Phim
          </Link>
          <Link href="/kkphim" className="pill">
            Phim KKPhim
          </Link>
          <Link href="/audio" className="pill">
            Audio
          </Link>
        </nav>
        <TrendingRail />
        {feature && (
          <LocalFeatureContext.Provider value={true}>{children}</LocalFeatureContext.Provider>
        )}
        {feature && <HomeSections items={initialItems} />}
        <section className="audio-invitation">
          <div>
            <h2>Đổi nhịp, bật âm nhạc.</h2>
            <p>Những âm thanh dành riêng cho khoảng nghỉ của bạn.</p>
          </div>
          <Link href="/audio" className="button-secondary">
            <Headphones aria-hidden="true" size={24} />
            Khám phá audio
          </Link>
        </section>
        {items.length > initialItems.length && (
          <section className="space-y-6">
            <h2 className="section-title">Tiếp tục khám phá</h2>
            <div className="local-media-grid" aria-busy={pagination.loading}>
              {items.slice(initialItems.length).map((item) => (
                <MediaCard
                  key={item.id}
                  item={item}
                  fluid
                  isFavorited={savedIds.has(item.id)}
                  onToggleFavorite={(media) => void toggle(media.id)}
                  onPlay={(media) => void play(media)}
                  onOpenDetails={(media) => router.push(`/media/${media.id}`)}
                />
              ))}
            </div>
          </section>
        )}
        {!error && <InfiniteLoadingStatus {...pagination} hasItems={items.length > 0} />}
      </div>
    </div>
  );
}
