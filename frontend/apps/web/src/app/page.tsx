import { Suspense } from "react";
import { CatalogView } from "../components/catalog";
import { KkphimHomeLoading, KkphimHomeSection } from "../components/kkphim-home";
import { fetchMedia } from "../lib/media-api";
export const dynamic = "force-dynamic";
export default async function HomePage() {
  const { data, error } = await fetchMedia();
  return (
    <CatalogView
      key={JSON.stringify({ data, error })}
      initialItems={data?.items}
      initialNextCursor={data?.nextCursor}
      initialHasMore={data?.hasMore}
      error={error}
    >
      <Suspense fallback={<KkphimHomeLoading featured={!data?.items.length} />}>
        <KkphimHomeSection featured={!data?.items.length} />
      </Suspense>
    </CatalogView>
  );
}
