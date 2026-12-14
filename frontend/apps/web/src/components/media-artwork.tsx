"use client";

import type { MediaType } from "@streamflow/contracts";
import { useEffect, useState } from "react";
import { fetchMediaThumbnail, safeImageUrl } from "../lib/media-thumbnail";
import { getArtworkTheme, getMediaInitials } from "./media-primitives";

const frequencies = [18, 34, 68, 108, 84, 120, 66, 96, 44, 26, 14];

export function MediaArtwork({
  title,
  type,
  variant = "landscape",
  className = "",
  mediaId,
  imageUrl,
  priority = false,
}: {
  title: string;
  type: MediaType;
  variant?: "hero" | "landscape" | "square";
  className?: string;
  mediaId?: string;
  imageUrl?: string | null;
  priority?: boolean;
}) {
  const supplied = safeImageUrl(imageUrl);
  const [loaded, setLoaded] = useState<{ id: string; url: string | null } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const source = supplied ?? (loaded?.id === mediaId ? loaded?.url : undefined);
  const image = source && failed !== source ? source : undefined;
  const theme = getArtworkTheme(title, type);

  useEffect(() => {
    if (supplied || !mediaId || type === "AUDIO") return;
    let active = true;
    void fetchMediaThumbnail(mediaId).then((url) => {
      if (active) setLoaded({ id: mediaId, url });
    });
    return () => {
      active = false;
    };
  }, [mediaId, supplied, type]);

  return (
    <div
      aria-hidden="true"
      className={`media-artwork ${className}`}
      data-artwork-type={type.toLowerCase()}
      style={{ background: type === "AUDIO" ? "var(--color-sf-elevated)" : theme.from }}
    >
      {image ? (
        <img
          src={image}
          alt=""
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : "auto"}
          referrerPolicy="no-referrer"
          className="artwork-image"
          onError={() => setFailed(image)}
        />
      ) : type === "AUDIO" ? (
        <div className="audio-artwork">
          <div className="audio-frequency">
            {frequencies.map((height, index) => (
              <span key={`${index}-${height}`} style={{ height: `${height / 1.2}%` }} />
            ))}
          </div>
          <span className="audio-artwork-label">{title}</span>
        </div>
      ) : (
        <>
          <svg
            aria-hidden="true"
            viewBox="0 0 600 400"
            preserveAspectRatio="xMidYMid slice"
            className="absolute inset-0 h-full w-full"
          >
            <rect x="235" y="85" width="290" height="230" rx="4" fill="none" stroke={theme.to} />
            <rect x="270" y="120" width="220" height="160" rx="2" fill="none" stroke={theme.to} />
            <path d="M365 177L365 223L404 200Z" fill={theme.accent} />
          </svg>
          <span className={`artwork-initials ${variant === "hero" ? "artwork-initials-hero" : ""}`}>
            {getMediaInitials(title)}
          </span>
        </>
      )}
    </div>
  );
}
