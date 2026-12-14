"use client";

import type {
  MediaItem,
  RecommendationFeedResponse,
  TrendingFeedResponse,
} from "@streamflow/contracts";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "../lib/auth-context";
import {
  fetchRecommendationFeed,
  fetchTrendingFeed,
  recordDiscoveryInteraction,
} from "../lib/discovery-api";
import { discoveryDetailsHref } from "../lib/discovery-attribution";
import { useLibrary } from "../lib/library-context";
import { usePlayback } from "../lib/playback-context";
import { MediaCard } from "./media-card";
import { MediaRail } from "./media-rail";

export function TrendingRail() {
  const { user, accessToken, isLoading } = useAuth();
  if (isLoading || (user && !accessToken)) return null;
  return <DiscoveryRailLoader key={user?.id ?? "guest"} accessToken={accessToken} />;
}

type DiscoveryFeed = TrendingFeedResponse | RecommendationFeedResponse;

function DiscoveryRailLoader({ accessToken }: { accessToken: string | null }) {
  // Account identity owns this component. A refresh of that account's credentials
  // does not create another view or restart an in-flight feed request.
  const tokenAtMount = useRef(accessToken).current;
  const [feed, setFeed] = useState<DiscoveryFeed>();
  useEffect(() => {
    const controller = new AbortController();
    // Strict Mode replays newly mounted effects. Let its cleanup cancel the
    // discarded mount before sending a request that records a pilot feed view.
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      const result = tokenAtMount
        ? await fetchRecommendationFeed(tokenAtMount, undefined, { signal: controller.signal })
        : await fetchTrendingFeed(undefined, { signal: controller.signal });
      if (!controller.signal.aborted) setFeed(result.data);
    });
    return () => controller.abort();
  }, [tokenAtMount]);
  return feed ? <TrendingRailView key={feed.trackingToken ?? "empty"} feed={feed} /> : null;
}

export function TrendingRailView({ feed }: { feed: DiscoveryFeed }) {
  const rail = useRef<HTMLDivElement>(null);
  const impressionSent = useRef(false);
  const { play } = usePlayback();
  const { savedIds, toggle } = useLibrary();
  const router = useRouter();
  const visible = feed.source !== "disabled" && feed.items.length > 0;
  const token = visible ? feed.trackingToken : null;

  useEffect(() => {
    const element = rail.current;
    if (!element || !token || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          impressionSent.current ||
          !entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.25)
        )
          return;
        impressionSent.current = true;
        observer.disconnect();
        void recordDiscoveryInteraction({
          eventId: crypto.randomUUID(),
          token,
          type: "impression",
        });
      },
      { threshold: 0.25 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [token]);

  if (!visible) return null;

  function select(item: MediaItem) {
    if (token)
      void recordDiscoveryInteraction({
        eventId: crypto.randomUUID(),
        token,
        type: "selection",
        mediaId: item.id,
      });
  }

  return (
    <div ref={rail} data-testid="trending-rail">
      <MediaRail
        title={
          feed.source === "personalized"
            ? "Dành cho bạn"
            : feed.source === "trending"
              ? "Đang thịnh hành"
              : "Vừa phát hành"
        }
        items={feed.items.slice(0, 10)}
        renderItem={(item) => (
          <MediaCard
            item={item}
            variant={item.type === "AUDIO" ? "square" : "landscape"}
            isFavorited={savedIds.has(item.id)}
            onToggleFavorite={(item) => void toggle(item.id)}
            onPlay={(item) => {
              select(item);
              void play(item, undefined, token ? { token } : undefined);
            }}
            onOpenDetails={(item) => {
              select(item);
              router.push(discoveryDetailsHref(item.id, token ? { token } : undefined));
            }}
          />
        )}
      />
    </div>
  );
}
