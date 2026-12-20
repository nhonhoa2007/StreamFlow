"use client";

import type { PlaylistDetail as PlaylistDetailType } from "@streamflow/contracts";
import { ArrowDown, ArrowLeft, ArrowUp, Trash2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { fetchPlaylistDetail, removePlaylistItem, reorderPlaylistItems } from "../lib/media-api";
import { FeedbackState } from "./feedback-state";
import { MediaArtwork } from "./media-artwork";

export function PlaylistDetail({ id }: { id: string }) {
  const { user, accessToken, isLoading, openAuthModal } = useAuth();
  if (isLoading) return <FeedbackState kind="loading" title="Đang mở playlist" />;
  if (!accessToken || !user)
    return (
      <FeedbackState
        kind="empty"
        title="Đăng nhập để xem playlist này."
        action={
          <button type="button" className="button-primary" onClick={openAuthModal}>
            Đăng nhập
          </button>
        }
      />
    );
  return <OwnedPlaylist key={`${user.id}:${id}`} id={id} token={accessToken} />;
}

function OwnedPlaylist({ id, token }: { id: string; token: string }) {
  const [playlist, setPlaylist] = useState<PlaylistDetailType>();
  const [error, setError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  const loadRequestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadRequestRef.current += 1;
    };
  }, []);

  const load = useCallback(async () => {
    const request = ++loadRequestRef.current;
    const result = await fetchPlaylistDetail(token, id);
    if (!mountedRef.current || request !== loadRequestRef.current) return;
    setPlaylist(result.data);
    setError(result.error);
  }, [token, id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!playlist)
    return error ? (
      <FeedbackState
        kind="error"
        title="Chưa mở được playlist"
        message={error}
        action={
          <button type="button" className="button-secondary" onClick={() => void load()}>
            Thử lại
          </button>
        }
      />
    ) : (
      <FeedbackState kind="loading" title="Đang mở playlist" />
    );
  const currentPlaylist = playlist;

  async function move(index: number, direction: number) {
    const itemIds = currentPlaylist.items.map((item) => item.id);
    const target = index + direction;
    if (target < 0 || target >= itemIds.length) return;
    [itemIds[index], itemIds[target]] = [itemIds[target], itemIds[index]];
    setBusy(true);
    setActionError(undefined);
    try {
      const result = await reorderPlaylistItems(token, id, currentPlaylist.version, itemIds);
      if (!mountedRef.current) return;
      if (result.status === 409) {
        await load();
        if (!mountedRef.current) return;
        setActionError("Playlist đã thay đổi trong phiên khác. Kiểm tra thứ tự mới rồi thử lại.");
      } else if (result.error) {
        setActionError(result.error);
      } else {
        await load();
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function remove(itemId: string) {
    setBusy(true);
    setActionError(undefined);
    try {
      const result = await removePlaylistItem(token, id, itemId);
      if (!mountedRef.current) return;
      if (result.error) setActionError(result.error);
      else await load();
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  return (
    <section className="space-y-6" aria-busy={busy}>
      <Link
        href="/playlists"
        className="inline-flex min-h-11 items-center gap-2 text-sm text-sf-text-secondary"
      >
        <ArrowLeft size={18} aria-hidden="true" /> Quản lý playlist
      </Link>
      <header className="space-y-2">
        <h1 className="page-title">{playlist.name}</h1>
        {playlist.description && (
          <p className="wrap-anywhere text-sf-text-secondary">{playlist.description}</p>
        )}
        <p className="text-sm text-sf-text-muted">{playlist.items.length} nội dung</p>
      </header>
      {(actionError || error) && (
        <p role="alert" className="text-sm text-rose-200">
          {actionError ?? error}
        </p>
      )}
      {playlist.items.length ? (
        <ol className="divide-y divide-white/10 rounded-lg bg-sf-surface">
          {playlist.items.map((item, index) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2 p-4">
              <Link
                href={`/media/${item.media.id}`}
                className="flex min-w-0 flex-[1_1_15rem] items-center gap-4 font-semibold hover:underline"
              >
                <MediaArtwork
                  className="h-14 w-20 shrink-0 rounded-md"
                  mediaId={item.media.id}
                  type={item.media.type}
                  title={item.media.title}
                />
                <span className="wrap-anywhere">{item.media.title}</span>
              </Link>
              <div className="ml-auto flex gap-1">
                <button
                  type="button"
                  className="icon-button disabled:opacity-30"
                  onClick={() => void move(index, -1)}
                  aria-label={`Di chuyển ${item.media.title} lên`}
                  disabled={busy || index === 0}
                >
                  <ArrowUp size={18} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-button disabled:opacity-30"
                  onClick={() => void move(index, 1)}
                  aria-label={`Di chuyển ${item.media.title} xuống`}
                  disabled={busy || index === playlist.items.length - 1}
                >
                  <ArrowDown size={18} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Xóa ${item.media.title} khỏi playlist`}
                  onClick={() => void remove(item.id)}
                  disabled={busy}
                >
                  <Trash2 size={18} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <FeedbackState
          kind="empty"
          title="Playlist đang trống"
          message="Chọn Playlist trên trang chi tiết để thêm phim hoặc audio."
        />
      )}
      <Link href="/search" className="button-secondary">
        Khám phá nội dung
      </Link>
    </section>
  );
}
