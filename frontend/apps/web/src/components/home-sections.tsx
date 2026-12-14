"use client";
import type { MediaItem } from "@streamflow/contracts";
import { useRouter } from "next/navigation";
import { useLibrary } from "../lib/library-context";
import { usePlayback } from "../lib/playback-context";
import { buildHomeSections } from "./home-content";
import { MediaCard } from "./media-card";
import { MediaRail } from "./media-rail";
export function HomeSections({ items }: { items: MediaItem[] }) {
  const { videos, audio, recent } = buildHomeSections(items);
  const { play } = usePlayback();
  const { toggle, savedIds } = useLibrary();
  const router = useRouter();
  const render = (item: MediaItem) => (
    <MediaCard
      item={item}
      variant={item.type === "AUDIO" ? "square" : "landscape"}
      onPlay={(media) => void play(media)}
      onOpenDetails={(media) => router.push(`/media/${media.id}`)}
      onToggleFavorite={(media) => void toggle(media.id)}
      isFavorited={savedIds.has(item.id)}
    />
  );
  return (
    <div className="space-y-10">
      <MediaRail
        title="Phim"
        items={videos}
        renderItem={render}
        viewAllHref="/search?type=VIDEO"
        emptyMessage="Phim mới sẽ sớm có mặt"
      />
      <MediaRail
        title="Audio"
        items={audio}
        renderItem={render}
        viewAllHref="/audio"
        emptyMessage="Chưa có bản audio nào"
      />
      <MediaRail title="Mới thêm" items={recent} renderItem={render} viewAllHref="/search" />
    </div>
  );
}
