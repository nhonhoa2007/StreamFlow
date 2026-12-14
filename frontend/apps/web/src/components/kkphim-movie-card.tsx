import type { KkphimMovie } from "@streamflow/contracts";
import Link from "next/link";
import { LinkProgress } from "./link-progress";
import { MediaArtwork } from "./media-artwork";

export function KkphimMovieCard({ movie }: { movie: KkphimMovie }) {
  return (
    <Link
      prefetch={false}
      href={`/kkphim/${encodeURIComponent(movie.slug)}`}
      className="provider-card group"
    >
      <div className="provider-poster">
        <MediaArtwork
          title={movie.title}
          type="VIDEO"
          imageUrl={movie.posterUrl ?? movie.thumbnailUrl}
          className="h-full w-full"
        />
        {(movie.quality || movie.currentEpisode) && (
          <span className="provider-badge">
            {[movie.quality, movie.currentEpisode].filter(Boolean).join(" · ")}
          </span>
        )}
        <LinkProgress message="Đang mở phim…" />
      </div>
      <h3>{movie.title}</h3>
      <p>
        {[movie.year, movie.language || movie.originalTitle].filter(Boolean).join(" · ") ||
          "KKPhim"}
      </p>
    </Link>
  );
}
