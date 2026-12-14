import { PlaylistList } from "../../components/playlist-list";

export default function PlaylistsPage() {
  return (
    <div className="page-content">
      <p className="eyebrow mb-3">Thư viện</p>
      <h1 className="page-title">Playlist</h1>
      <p className="mb-9 mt-4 text-sm text-sf-text-muted">
        Sắp xếp phim và audio theo cách của bạn.
      </p>
      <PlaylistList />
    </div>
  );
}
