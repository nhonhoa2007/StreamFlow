"use client";

import { Film, Headphones, LogOut, Shield, UploadCloud, UserRound } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { useAuth } from "../lib/auth-context";

export function UserMenu() {
  const { user, isLoading, logout, openAuthModal } = useAuth();
  const pathname = usePathname();
  const menuRef = useRef<HTMLDetailsElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: navigation or account changes must dismiss this disclosure even when triggered elsewhere.
  useEffect(() => {
    const menu = menuRef.current;
    if (menu) menu.open = false;
  }, [pathname, user]);

  useEffect(() => {
    function dismiss(event: PointerEvent) {
      const menu = menuRef.current;
      if (menu && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);

  function close() {
    const menu = menuRef.current;
    if (menu) menu.open = false;
  }

  return (
    <details
      ref={menuRef}
      className="account-menu"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          close();
          menuRef.current?.querySelector("summary")?.focus();
        }
      }}
    >
      <summary aria-label="Tài khoản" className="account-trigger">
        {user ? user.email.charAt(0).toUpperCase() : <UserRound aria-hidden="true" size={20} />}
      </summary>
      <div className="account-panel">
        {user && <p className="account-email">{user.email}</p>}
        <Link href="/kkphim" onClick={close}>
          <Film aria-hidden="true" size={18} />
          Phim KKPhim
        </Link>
        <Link href="/audio" onClick={close}>
          <Headphones aria-hidden="true" size={18} />
          Audio
        </Link>
        {user ? (
          <>
            <Link href="/profile" onClick={close}>
              <UserRound aria-hidden="true" size={18} />
              Hồ sơ
            </Link>
            <Link href="/my-uploads" onClick={close}>
              <UploadCloud aria-hidden="true" size={18} />
              Nội dung đã tải lên
            </Link>
            {user.role === "ADMIN" && (
              <Link href="/admin" onClick={close}>
                <Shield aria-hidden="true" size={18} />
                Studio
              </Link>
            )}
            <button
              type="button"
              onClick={() => {
                close();
                void logout();
              }}
            >
              <LogOut aria-hidden="true" size={18} />
              Đăng xuất
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={isLoading}
            onClick={() => {
              close();
              menuRef.current?.querySelector("summary")?.focus();
              openAuthModal();
            }}
          >
            <UserRound aria-hidden="true" size={18} />
            {isLoading ? "Đang tải tài khoản…" : "Đăng nhập"}
          </button>
        )}
      </div>
    </details>
  );
}
