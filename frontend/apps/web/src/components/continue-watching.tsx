"use client";
import type { ContinueItem } from "@streamflow/contracts";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { fetchContinueWatching } from "../lib/media-api";
import { usePlayback } from "../lib/playback-context";
import { FeedbackState } from "./feedback-state";
import { MediaCard } from "./media-card";
import { MediaRail } from "./media-rail";

export function ContinueWatching({
  title = "Tiếp tục câu chuyện của bạn",
}: { title?: string } = {}) {
  const { user, accessToken } = useAuth();
  if (!user || !accessToken) return null;
  return <OwnedContinueWatching key={user.id} token={accessToken} title={title} />;
}
function OwnedContinueWatching({ token, title }: { token: string; title: string }) {
  const { resume, state } = usePlayback();
  const [items, setItems] = useState<ContinueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const router = useRouter();
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh history when the current title changes.
  useEffect(() => {
    let active = true;
    setLoading(true);
    void fetchContinueWatching(token).then((result) => {
      if (active) {
        setItems(result.items);
        setError(result.error ?? "");
        setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [token, state.currentItem?.id]);
  if (loading) return <FeedbackState kind="loading" title="Đang tìm vị trí bạn đã dừng" />;
  if (error) return <FeedbackState kind="error" title="Chưa tải được lịch sử" message={error} />;
  if (!items.length) return null;
  return (
    <MediaRail
      title={title}
      items={items.map((item) => item.media)}
      viewAllHref="/library?tab=history"
      renderItem={(media) => {
        const progress = items.find((item) => item.mediaId === media.id);
        return progress ? (
          <MediaCard
            item={media}
            variant="continue"
            progressPercent={
              media.durationMs ? Math.round((progress.positionMs / media.durationMs) * 100) : 0
            }
            onPlay={() => void resume(media, progress.positionMs)}
            onOpenDetails={() => router.push(`/media/${media.id}`)}
          />
        ) : null;
      }}
    />
  );
}
