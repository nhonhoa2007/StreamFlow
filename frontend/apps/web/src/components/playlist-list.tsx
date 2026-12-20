"use client";

import type { PlaylistSummary } from "@streamflow/contracts";
import { ListMusic, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { createPlaylist, deletePlaylist, fetchPlaylists, updatePlaylist } from "../lib/media-api";
import { FeedbackState } from "./feedback-state";
import { PlaylistDialog } from "./playlist-dialog";

export function PlaylistList({ compact = false }: { compact?: boolean } = {}) {
  const { user, accessToken, openAuthModal, isLoading } = useAuth();
  if (isLoading) return <FeedbackState kind="loading" title="Đang tải playlist" />;
  if (!user || !accessToken)
    return (
      <FeedbackState
        kind="empty"
        title="Playlist dành riêng cho bạn"
        message="Đăng nhập để tạo và quản lý playlist."
        action={
          <button type="button" className="button-primary" onClick={openAuthModal}>
            Đăng nhập
          </button>
        }
      />
    );
  return <OwnedPlaylistList key={user.id} token={accessToken} compact={compact} />;
}

function OwnedPlaylistList({ token, compact }: { token: string; compact: boolean }) {
  const [items, setItems] = useState<PlaylistSummary[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry the same request on demand.
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(undefined);
    void fetchPlaylists(token).then((result) => {
      if (!active) return;
      if (result.data) setItems(result.data);
      setError(result.error);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [token, revision]);
  async function create(name: string) {
    const result = await createPlaylist(token, { name });
    if (!mountedRef.current || !result.data) return false;
    setItems((current) => [result.data as PlaylistSummary, ...current]);
    setError(undefined);
    return true;
  }
  async function rename(playlist: PlaylistSummary) {
    const name = window.prompt("Tên playlist", playlist.name)?.trim();
    if (!name || name === playlist.name || pendingId) return;
    setPendingId(playlist.id);
    const result = await updatePlaylist(token, playlist.id, { name });
    if (!mountedRef.current) return;
    if (result.data)
      setItems((current) =>
        current.map((item) => (item.id === playlist.id ? (result.data as PlaylistSummary) : item)),
      );
    setError(result.error);
    setPendingId(null);
  }
  async function remove(playlist: PlaylistSummary) {
    if (pendingId || !window.confirm("Xóa playlist này?")) return;
    setPendingId(playlist.id);
    const result = await deletePlaylist(token, playlist.id);
    if (!mountedRef.current) return;
    if (!result.error) setItems((current) => current.filter((item) => item.id !== playlist.id));
    setError(result.error);
    setPendingId(null);
  }
  return (
    <section aria-label="Playlist của bạn" className="space-y-6">
      <div className="section-heading">
        <h2>Playlist của bạn</h2>
        {compact ? (
          <Link href="/playlists">Quản lý playlist</Link>
        ) : (
          <PlaylistDialog onCreate={create} />
        )}
      </div>
      {error && items.length > 0 && (
        <p role="alert" className="text-sm text-sf-text-secondary">
          {error}
        </p>
      )}
      {loading && !items.length ? (
        <FeedbackState kind="loading" title="Đang tải playlist" />
      ) : error && !items.length ? (
        <FeedbackState
          kind="error"
          title="Chưa tải được playlist"
          message={error}
          action={
            <button
              type="button"
              className="button-secondary"
              onClick={() => setRevision((current) => current + 1)}
            >
              Thử lại
            </button>
          }
        />
      ) : !items.length ? (
        <FeedbackState
          kind="empty"
          title="Chưa có playlist nào"
          message="Tạo một playlist để giữ những nội dung bạn muốn phát cùng nhau."
        />
      ) : (
        <ul className="playlist-grid">
          {(compact ? items.slice(0, 3) : items).map((playlist) => (
            <li key={playlist.id} className="playlist-card">
              <div className="playlist-card-link relative">
                <span className="playlist-cover">
                  <ListMusic aria-hidden="true" size={28} />
                </span>
                <div className="min-w-0">
                  <Link
                    href={`/playlists/${playlist.id}`}
                    className="block wrap-anywhere text-base font-semibold hover:underline after:absolute after:inset-0"
                    aria-describedby={`count-${playlist.id}`}
                  >
                    {playlist.name}
                  </Link>
                  <p id={`count-${playlist.id}`} className="mt-1 text-xs text-sf-text-muted">
                    {playlist.itemCount} nội dung
                  </p>
                </div>
              </div>
              {!compact && (
                <div className="flex gap-1">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Đổi tên ${playlist.name}`}
                    disabled={Boolean(pendingId)}
                    onClick={() => void rename(playlist)}
                  >
                    <Pencil aria-hidden="true" size={18} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Xóa ${playlist.name}`}
                    disabled={Boolean(pendingId)}
                    onClick={() => void remove(playlist)}
                  >
                    <Trash2 aria-hidden="true" size={18} />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
