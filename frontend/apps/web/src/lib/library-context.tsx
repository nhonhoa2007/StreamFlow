"use client";
import type { FavoriteItem } from "@streamflow/contracts";
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useAuth } from "./auth-context";
import { LibraryStore } from "./library-store";
import { fetchFavorites, toggleFavorite } from "./media-api";
const LibraryContext = createContext<{
  favorites: FavoriteItem[];
  savedIds: Set<string>;
  pendingIds: Set<string>;
  loading: boolean;
  error: string;
  toggle: (id: string) => Promise<void>;
  refresh: () => void;
} | null>(null);
export function LibraryProvider({ children }: { children: ReactNode }) {
  const { user, accessToken, openAuthModal } = useAuth();
  const ownerId = user?.id;
  const session = useRef({ ownerId, accessToken });
  session.current = { ownerId, accessToken };
  const store = useMemo(() => {
    const token = () => (session.current.ownerId === ownerId ? session.current.accessToken : null);
    return new LibraryStore({
      fetch: () => {
        const current = token();
        return current ? fetchFavorites(current) : Promise.resolve({ items: [] });
      },
      mutate: (id, before) => {
        const current = token();
        return current ? toggleFavorite(current, id, before) : Promise.resolve(before);
      },
    });
  }, [ownerId]);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => {
    store.activate();
    return store.dispose;
  }, [store]);
  const toggle = async (id: string) => {
    if (!accessToken) {
      openAuthModal();
      return;
    }
    await store.toggle(id);
  };
  return (
    <LibraryContext.Provider
      value={{
        ...state,
        toggle,
        refresh: () => {
          void store.refresh();
        },
      }}
    >
      {children}
    </LibraryContext.Provider>
  );
}
export function useLibrary() {
  const context = useContext(LibraryContext);
  if (!context) throw new Error("useLibrary requires LibraryProvider");
  return context;
}
