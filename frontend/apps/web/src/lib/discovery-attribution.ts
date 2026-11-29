import type { ConfirmDiscoveryPlayback, MediaItem } from "@streamflow/contracts";

export type DiscoveryAttribution = Pick<ConfirmDiscoveryPlayback, "token">;

const selectionLifetimeMs = 30 * 60 * 1000;
let pendingSelection:
  | {
      id: string;
      mediaId: MediaItem["id"];
      attribution: DiscoveryAttribution;
      expiresAt: number;
    }
  | undefined;

export function discoveryDetailsHref(
  mediaId: MediaItem["id"],
  attribution?: DiscoveryAttribution,
  now = Date.now(),
): string {
  clearDiscoverySelection();
  if (!attribution) return `/media/${encodeURIComponent(mediaId)}`;
  const id = crypto.randomUUID();
  pendingSelection = { id, mediaId, attribution, expiresAt: now + selectionLifetimeMs };
  return `/media/${encodeURIComponent(mediaId)}?railSelection=${id}`;
}

export function consumeDiscoverySelection(
  selectionId: string | undefined,
  mediaId: MediaItem["id"],
  now = Date.now(),
): DiscoveryAttribution | undefined {
  const selection = pendingSelection;
  clearDiscoverySelection();
  if (
    !selection ||
    selection.id !== selectionId ||
    selection.mediaId !== mediaId ||
    selection.expiresAt <= now
  )
    return undefined;
  return selection.attribution;
}

export function clearDiscoverySelection() {
  pendingSelection = undefined;
}
