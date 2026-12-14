import { AudioSurface } from "../../components/audio-surface";
import { fetchMedia } from "../../lib/media-api";

export const dynamic = "force-dynamic";
export default async function AudioPage() {
  const { data, error } = await fetchMedia(undefined, { type: "AUDIO" });
  return (
    <AudioSurface
      key={JSON.stringify({ data, error })}
      initialItems={data?.items ?? []}
      initialNextCursor={data?.nextCursor}
      initialHasMore={data?.hasMore}
      error={error}
    />
  );
}
