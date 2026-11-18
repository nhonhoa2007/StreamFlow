import type { KkphimMovie } from "@streamflow/contracts";
import Link from "next/link";
import { MediaArtwork } from "./media-artwork";

export function KkphimMovieCard({ movie }: { movie: KkphimMovie }) {
  const poster = movie.posterUrl ?? movie.thumbnailUrl;
  return (
    <Link
      href={`/kkphim/${encodeURIComponent(movie.slug)}`}
      className="group block min-w-0 rounded-lg"
    >
      <div className="relative aspect-[2/3] overflow-hidden rounded-lg border border-white/10 bg-sf-surface">
        {poster ? (
          <img
            src={poster}
            alt={movie.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover transition-transform group-hover:scale-[1.03]"
          />
        ) : (
          <MediaArtwork title={movie.title} type="VIDEO" className="h-full w-full" />
        )}
        {(movie.quality || movie.currentEpisode) && (
          <span className="absolute bottom-2 left-2 right-2 rounded bg-black/80 px-2 py-1 text-[11px] text-white">
            {[movie.quality, movie.currentEpisode].filter(Boolean).join(" · ")}
          </span>
        )}
      </div>
      <h3 className="mt-3 line-clamp-2 text-sm font-semibold group-hover:text-sf-focus">
        {movie.title}
      </h3>
      <p className="mt-1 truncate text-xs text-sf-text-muted">
        {[movie.year, movie.language || movie.originalTitle].filter(Boolean).join(" · ") ||
          "KKPhim"}
      </p>
    </Link>
  );
}
