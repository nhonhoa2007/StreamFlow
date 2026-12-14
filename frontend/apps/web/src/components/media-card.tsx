"use client";

import type { MediaItem } from "@streamflow/contracts";
import { ArrowUpRight, Heart, Play } from "lucide-react";
import { MediaArtwork } from "./media-artwork";
import { formatMediaDuration } from "./media-primitives";

export function ClassificationLabels({ labels }: { labels?: readonly string[] }) {
  if (!labels?.length) return null;
  const visibleLabels = labels.slice(0, 3);
  const overflowCount = labels.length - visibleLabels.length;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1" aria-label="Classifications">
      {visibleLabels.map((label) => (
        <span
          key={label}
          className="wrap-anywhere rounded border border-white/10 px-2 py-0.5 text-[10px] text-sf-text-secondary"
        >
          {label}
        </span>
      ))}
      {overflowCount > 0 && (
        <span
          aria-label={`${overflowCount} more classification${overflowCount === 1 ? "" : "s"}`}
          className="text-[10px] text-sf-text-muted"
        >
          +{overflowCount} more classification{overflowCount === 1 ? "" : "s"}
        </span>
      )}
    </div>
  );
}

export function MediaCard({
  item,
  variant = "landscape",
  progressPercent,
  isFavorited = false,
  fluid = false,
  onPlay,
  onOpenDetails,
  onToggleFavorite,
}: {
  item: MediaItem;
  variant?: "landscape" | "square" | "continue";
  progressPercent?: number;
  isFavorited?: boolean;
  fluid?: boolean;
  onPlay?: (item: MediaItem) => void;
  onOpenDetails?: (item: MediaItem) => void;
  onToggleFavorite?: (item: MediaItem) => void;
}) {
  const progress = Number.isFinite(progressPercent)
    ? Math.min(100, Math.max(0, progressPercent ?? 0))
    : 0;
  return (
    <article
      className={`media-card media-card-${variant} group ${fluid ? "media-card-fluid" : ""}`}
    >
      <div className="media-card-image">
        <MediaArtwork
          mediaId={item.id}
          title={item.title}
          type={item.type}
          variant={variant === "square" ? "square" : "landscape"}
          className="h-full w-full"
        />
        <button
          type="button"
          aria-label={`Phát ${item.title}`}
          onClick={() => onPlay?.(item)}
          disabled={!onPlay}
          className="media-card-play"
        >
          <span className="media-play-icon">
            <Play aria-hidden="true" size={24} />
          </span>
        </button>
        <div className="media-card-actions">
          {onToggleFavorite && (
            <button
              type="button"
              aria-label={isFavorited ? `Bỏ lưu ${item.title}` : `Lưu ${item.title}`}
              aria-pressed={isFavorited}
              onClick={() => onToggleFavorite(item)}
              className="icon-button"
            >
              <Heart aria-hidden="true" size={18} fill={isFavorited ? "currentColor" : "none"} />
            </button>
          )}
          {onOpenDetails && (
            <button
              type="button"
              aria-label={`Chi tiết ${item.title}`}
              onClick={() => onOpenDetails(item)}
              className="icon-button"
            >
              <ArrowUpRight aria-hidden="true" size={18} />
            </button>
          )}
        </div>
      </div>
      {typeof progressPercent === "number" && (
        // biome-ignore lint/a11y/useFocusableInteractive: progressbar is a labelled, read-only status; it is not an additional keyboard stop.
        <div
          className="media-progress"
          role="progressbar"
          aria-label={`Tiến độ ${item.title}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
        >
          <div style={{ width: `${progress}%` }} />
        </div>
      )}
      <h3 className="media-card-title">
        {onOpenDetails ? (
          <button type="button" onClick={() => onOpenDetails(item)}>
            {item.title}
          </button>
        ) : (
          item.title
        )}
      </h3>
      <p className="media-card-meta">
        {item.type === "AUDIO" ? "Audio" : "Phim"}
        {item.durationMs ? ` · ${formatMediaDuration(item.durationMs)}` : ""}
      </p>
      <ClassificationLabels labels={item.classificationLabels} />
    </article>
  );
}
