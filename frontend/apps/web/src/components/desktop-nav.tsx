"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { desktopNavItems, isNavItemActive } from "./navigation";

export function DesktopNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Điều hướng chính" className="desktop-nav">
      {desktopNavItems.map((item) => (
        <Link
          key={item.id}
          href={item.href}
          aria-current={isNavItemActive(item, pathname) ? "page" : undefined}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
