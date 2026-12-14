import { Film, Headphones, Home, Library, type LucideIcon, Search } from "lucide-react";

export interface NavItem {
  id: "home" | "search" | "kkphim" | "audio" | "library";
  href: string;
  label: string;
  icon: LucideIcon;
}

export const navItems: NavItem[] = [
  { id: "home", href: "/", icon: Home, label: "Khám phá" },
  { id: "search", href: "/search", icon: Search, label: "Tìm kiếm" },
  { id: "kkphim", href: "/kkphim", icon: Film, label: "Phim KKPhim" },
  { id: "audio", href: "/audio", icon: Headphones, label: "Audio" },
  { id: "library", href: "/library", icon: Library, label: "Thư viện" },
];
export const desktopNavItems = navItems.filter((item) => item.id !== "search");
export const mobileNavItems = navItems.filter(
  (item) => item.id === "home" || item.id === "search" || item.id === "library",
);

export function getActiveNavId(currentHref: string, pathname: string): NavItem["id"] {
  const currentPath = new URL(currentHref, "http://streamflow.local").pathname;
  const item = navItems.find((candidate) => candidate.href === currentPath);
  return item && isNavItemActive(item, pathname) ? item.id : "home";
}

export function isNavItemActive(item: NavItem, pathname: string): boolean {
  const path = new URL(pathname, "http://streamflow.local").pathname;
  if (item.id === "library" && (path === "/playlists" || path.startsWith("/playlists/")))
    return true;
  return item.href === "/" ? path === "/" : path === item.href || path.startsWith(`${item.href}/`);
}
