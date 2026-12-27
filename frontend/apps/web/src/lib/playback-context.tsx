"use client";

import type { MediaItem } from "@streamflow/contracts";
import {
  type Dispatch,
  type ReactNode,
  type RefObject,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { useAuth } from "./auth-context";
import { type DiscoveryAttribution, clearDiscoverySelection } from "./discovery-attribution";
import { DiscoveryPlaybackTracker } from "./discovery-playback";
import { startPlayback } from "./media-api";
import { PlaybackActivityTracker } from "./playback-activity";
import {
  type PlaybackAction,
  type PlaybackState,
  initialPlaybackState,
  playbackReducer,
} from "./playback-reducer";

type PlaybackContextValue = {
  state: PlaybackState;
  dispatch: Dispatch<PlaybackAction>;
  mediaRef: RefObject<HTMLVideoElement | null>;
  flushRef: RefObject<(() => void) | null>;
  play: (item: MediaItem, positionMs?: number, attribution?: DiscoveryAttribution) => Promise<void>;
  reportPlaying: (mediaId: string, requestId: number, sessionId: string | null) => void;
  resume: (item: MediaItem, positionMs: number) => Promise<void>;
  enqueue: (item: MediaItem) => void;
  removeFromQueue: (mediaId: string) => void;
  playNext: () => void;
  close: () => void;
  retry: () => void;
  togglePlayback: () => void;
  notice: string;
  setNotice: (notice: string) => void;
};
const PLAYBACK_START_TIMEOUT_MS = 3_000;
const PlaybackContext = createContext<PlaybackContextValue | null>(null);
export function PlaybackProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(playbackReducer, initialPlaybackState);
  const [notice, setNotice] = useState("");
  const { user, accessToken } = useAuth();
  const ownerId = user?.id ?? null;
  const currentOwner = useRef(ownerId);
  currentOwner.current = ownerId;
  const previousOwner = useRef(ownerId);
  const mediaRef = useRef<HTMLVideoElement>(null);
  const flushRef = useRef<(() => void) | null>(null);
  const requestId = useRef(0);
  const pendingStart = useRef<AbortController | null>(null);
  const discoveryPlayback = useRef(new DiscoveryPlaybackTracker());
  const playbackActivity = useRef(new PlaybackActivityTracker());

  useEffect(() => {
    if (previousOwner.current === ownerId) return;
    previousOwner.current = ownerId;
    mediaRef.current?.pause();
    requestId.current += 1;
    pendingStart.current?.abort();
    discoveryPlayback.current.clear();
    playbackActivity.current.clear();
    setNotice("");
    dispatch({ type: "RESET_OWNER" });
  }, [ownerId]);

  useEffect(
    () => () => {
      requestId.current += 1;
      pendingStart.current?.abort();
    },
    [],
  );

  const play = useCallback(
    async (item: MediaItem, positionMs?: number, attribution?: DiscoveryAttribution) => {
      flushRef.current?.();
      const request = ++requestId.current;
      pendingStart.current?.abort();
      const requestedOwner = ownerId;
      clearDiscoverySelection();
      discoveryPlayback.current.begin(request, item.id, accessToken, attribution);
      playbackActivity.current.begin(request, accessToken, null);
      dispatch({
        type: "PLAY",
        item,
        positionMs,
        sessionPending: Boolean(accessToken),
        requestId: request,
      });
      setNotice("");
      if (accessToken) {
        const controller = new AbortController();
        pendingStart.current = controller;
        // Auth renewal can outlive the start request, so release the player on abort.
        const cancelled = new Promise<null>((resolve) => {
          controller.signal.addEventListener("abort", () => resolve(null), { once: true });
        });
        const timeout = setTimeout(() => controller.abort(), PLAYBACK_START_TIMEOUT_MS);
        const result = await Promise.race([
          startPlayback(accessToken, item.id, undefined, controller.signal),
          cancelled,
        ]).finally(() => {
          clearTimeout(timeout);
          if (pendingStart.current === controller) pendingStart.current = null;
        });
        if (request !== requestId.current || currentOwner.current !== requestedOwner) return;
        if (result?.data) {
          playbackActivity.current.setSession(request, result.data.sessionId);
          dispatch({
            type: "SESSION",
            mediaId: item.id,
            sessionId: result.data.sessionId,
            positionMs: positionMs ?? result.data.positionMs,
          });
        } else {
          playbackActivity.current.setSession(request, null);
          dispatch({ type: "SESSION_UNAVAILABLE", mediaId: item.id });
          setNotice("Phát tiếp tục bình thường. Chưa đồng bộ được tiến độ của bạn.");
        }
      }
    },
    [accessToken, ownerId],
  );
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(timeout);
  }, [notice]);
  const enqueue = (item: MediaItem) => {
    dispatch({ type: "ENQUEUE", item });
    setNotice(
      state.currentItem?.id === item.id
        ? "Nội dung này đang phát."
        : state.queue.some((queued) => queued.id === item.id)
          ? "Nội dung này đã có trong hàng đợi."
          : `Đã thêm ${item.title} vào hàng đợi.`,
    );
  };
  const close = () => {
    flushRef.current?.();
    requestId.current++;
    pendingStart.current?.abort();
    discoveryPlayback.current.clear();
    playbackActivity.current.clear();
    dispatch({ type: "CLOSE" });
  };
  const playNext = () => {
    if (state.queue[0]) void play(state.queue[0]);
    else close();
  };
  const togglePlayback = () => {
    const media = mediaRef.current;
    if (!media) return;
    if (media.paused) void media.play().catch(() => dispatch({ type: "STATUS", status: "paused" }));
    else media.pause();
  };
  return (
    <PlaybackContext.Provider
      value={{
        state,
        dispatch,
        mediaRef,
        flushRef,
        play,
        reportPlaying: (mediaId, requestId, sessionId) => {
          void playbackActivity.current.playing(requestId, sessionId);
          void discoveryPlayback.current.playing(requestId, mediaId, sessionId);
        },
        resume: play,
        enqueue,
        removeFromQueue: (mediaId) => dispatch({ type: "REMOVE", mediaId }),
        playNext,
        close,
        retry: () => dispatch({ type: "RETRY" }),
        togglePlayback,
        notice,
        setNotice,
      }}
    >
      {children}
    </PlaybackContext.Provider>
  );
}
export function usePlayback() {
  const context = useContext(PlaybackContext);
  if (!context) throw new Error("usePlayback requires PlaybackProvider");
  return context;
}
