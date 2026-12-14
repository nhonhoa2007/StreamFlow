"use client";

import { Play, Search } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useLibrary } from "../lib/library-context";
import { usePlayback } from "../lib/playback-context";
import { AuthModal } from "./auth-modal";
import { DesktopNav } from "./desktop-nav";
import { MiniPlayer } from "./mini-player";
import { MobileNav } from "./mobile-nav";
import { PlayerShell } from "./player-shell";
import { SearchTrigger } from "./search-trigger";
import { SiteFooter } from "./site-footer";
import { UserMenu } from "./user-menu";

export function AppShell({
  children,
  miniPlayer,
}: { children: ReactNode; miniPlayer?: ReactNode }) {
  const { notice } = usePlayback();
  const { error } = useLibrary();
  return (
    <div className="app-frame">
      <a href="#main-content" className="skip-link">
        Đi tới nội dung
      </a>
      <header className="site-header">
        <Link href="/" className="site-brand" aria-label="StreamFlow — Trang chủ">
          <span className="brand-mark">
            <Play aria-hidden="true" size={24} strokeWidth={2} />
          </span>
          <span>StreamFlow</span>
        </Link>
        <DesktopNav />
        <SearchTrigger />
        <Link href="/search" aria-label="Tìm kiếm" className="icon-button mobile-search">
          <Search aria-hidden="true" size={22} />
        </Link>
        <UserMenu />
      </header>
      <main id="main-content" tabIndex={-1} className="app-main">
        {children}
        <SiteFooter />
      </main>
      {miniPlayer ?? <MiniPlayer />}
      <PlayerShell />
      {(notice || error) && (
        <output className="app-notice" aria-live="polite">
          {error || notice}
        </output>
      )}
      <MobileNav />
      <AuthModal />
    </div>
  );
}
