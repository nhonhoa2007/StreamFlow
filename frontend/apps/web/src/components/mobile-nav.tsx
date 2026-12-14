"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isNavItemActive, mobileNavItems } from "./navigation";

export function MobileNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Điều hướng di động" className="mobile-nav">
      {mobileNavItems.map((item) => {
        const Icon = item.icon;
        const active = isNavItemActive(item, pathname);
        return (
          <Link key={item.id} href={item.href} aria-current={active ? "page" : undefined}>
            <Icon aria-hidden="true" size={22} strokeWidth={2} />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
