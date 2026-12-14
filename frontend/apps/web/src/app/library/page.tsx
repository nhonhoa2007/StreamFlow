import { LibrarySurface, type LibraryTab } from "../../components/library-surface";

export default async function LibraryPage({
  searchParams,
}: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { tab: requested } = await searchParams;
  const tab: LibraryTab =
    requested === "saved" || requested === "history" || requested === "playlists"
      ? requested
      : "all";
  return <LibrarySurface tab={tab} />;
}
