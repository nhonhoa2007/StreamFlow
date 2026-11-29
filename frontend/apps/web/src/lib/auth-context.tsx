"use client";

import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { browserSession } from "./auth-fetch";
import { clearDiscoverySelection } from "./discovery-attribution";
import { getApiBaseUrl } from "./media-api";

export interface AuthUser {
  id: string;
  email: string;
  role: "USER" | "ADMIN";
}

interface AuthContextType {
  user: AuthUser | null;
  accessToken: string | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  register: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  isAuthModalOpen: boolean;
  openAuthModal: () => void;
  closeAuthModal: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const auth = useSyncExternalStore(
    browserSession.subscribe,
    browserSession.getSnapshot,
    () => null,
  );
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const accountId = auth?.user.id;
  const discoveryOwner = useRef(accountId);

  useEffect(() => {
    if (discoveryOwner.current !== accountId) {
      clearDiscoverySelection();
      discoveryOwner.current = accountId;
    }
  }, [accountId]);

  useEffect(() => {
    let active = true;
    void browserSession.restore(getApiBaseUrl()).finally(() => {
      if (active) setIsLoading(false);
    });
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("streamflow-auth");
      channel.current.onmessage = (event) => {
        if (event.data === "logout") browserSession.clear();
      };
    }
    return () => {
      active = false;
      channel.current?.close();
      channel.current = null;
    };
  }, []);

  const authenticate = useCallback(
    async (action: "login" | "register", email: string, password: string) => {
      const result = await browserSession.authenticate(getApiBaseUrl(), action, email, password);
      if (result.success) setIsAuthModalOpen(false);
      return result;
    },
    [],
  );
  const login = useCallback(
    (email: string, password: string) => authenticate("login", email, password),
    [authenticate],
  );
  const register = useCallback(
    (email: string, password: string) => authenticate("register", email, password),
    [authenticate],
  );

  const logout = useCallback(() => {
    const pending = browserSession.logout(getApiBaseUrl());
    channel.current?.postMessage("logout");
    return pending;
  }, []);

  const openAuthModal = useCallback(() => setIsAuthModalOpen(true), []);
  const closeAuthModal = useCallback(() => setIsAuthModalOpen(false), []);

  return (
    <AuthContext.Provider
      value={{
        user: auth?.user ?? null,
        accessToken: auth?.accessToken ?? null,
        isLoading,
        login,
        register,
        logout,
        isAuthModalOpen,
        openAuthModal,
        closeAuthModal,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
