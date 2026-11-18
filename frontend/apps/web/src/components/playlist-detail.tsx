"use client";

import type { PlaylistDetail as PlaylistDetailType } from "@streamflow/contracts";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { fetchPlaylistDetail, removePlaylistItem, reorderPlaylistItems } from "../lib/media-api";

export function PlaylistDetail({ id }: { id: string }) {
  const { accessToken } = useAuth();
  const [playlist, setPlaylist] = useState<PlaylistDetailType>();
  const [error, setError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (!accessToken) return;
    const result = await fetchPlaylistDetail(accessToken, id);
    setPlaylist(result.data);
    setError(result.error);
  }, [accessToken, id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!accessToken) return <p>Please sign in to view this playlist.</p>;
  if (!playlist) return <p>{error ?? "Loading..."}</p>;
  const token = accessToken;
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
      if (result.status === 409) {
        await load();
        setActionError(
          "This playlist changed in another session. Check the updated order and try again.",
        );
      } else if (result.error) {
        setActionError(result.error);
      } else {
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove(itemId: string) {
    setBusy(true);
    setActionError(undefined);
    try {
      const result = await removePlaylistItem(token, id, itemId);
      if (result.error) setActionError(result.error);
      else await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <Link href="/playlists">← Playlists</Link>
      <h1>{playlist.name}</h1>
      <p>{playlist.description}</p>
      <p>{playlist.items.length} items</p>
      {(actionError || error) && <p role="alert">{actionError ?? error}</p>}
      <ul>
        {playlist.items.map((item, index) => (
          <li key={item.id}>
            <strong>{item.media.title}</strong>{" "}
            <button
              type="button"
              onClick={() => void move(index, -1)}
              aria-label={`Move ${item.media.title} up`}
              disabled={busy || index === 0}
            >
              ↑
            </button>
            <button
              type="button"
              onClick={() => void move(index, 1)}
              aria-label={`Move ${item.media.title} down`}
              disabled={busy || index === playlist.items.length - 1}
            >
              ↓
            </button>
            <button type="button" onClick={() => void remove(item.id)} disabled={busy}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <p>
        <small>To add media, use the media details playlist picker.</small>
      </p>
    </section>
  );
}
