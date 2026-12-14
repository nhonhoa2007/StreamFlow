"use client";

import { useLinkStatus } from "next/link";
import { useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";

function ProgressOverlay({ children }: { children: ReactNode }) {
  return (
    <output className="pointer-events-none absolute inset-0 grid place-items-center rounded-[inherit] bg-black/90 text-center text-xs font-semibold text-white">
      {children}
    </output>
  );
}

export function PageLinkProgress({ page, current }: { page?: number; current?: number }) {
  // Back and Forward update the URL before the new results reach the page.
  const target = Number(useSearchParams().get("page") ?? 1);
  const pending = useLinkStatus().pending || (target === page && page !== current);
  const [dots, setDots] = useState(0);
  useEffect(() => {
    if (!pending) {
      setDots(0);
      return;
    }
    // Keep updating the pending link even when streaming outlasts the first tick.
    const timer = setInterval(() => setDots((count) => (count % 3) + 1), 450);
    return () => clearInterval(timer);
  }, [pending]);
  return pending && dots > 0 ? (
    <ProgressOverlay>
      <span className="sr-only">Đang tải trang…</span>
      <span aria-hidden="true">Tải{".".repeat(dots)}</span>
    </ProgressOverlay>
  ) : null;
}

export function LinkProgress({ message }: { message: string }) {
  const { pending } = useLinkStatus();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!pending) {
      setVisible(false);
      return;
    }
    // Avoid flashing on fast links. Updating the pending link also lets React
    // finish a transition suspended while the route was streaming.
    const timer = setTimeout(() => setVisible(true), 450);
    return () => clearTimeout(timer);
  }, [pending]);

  return pending && visible ? <ProgressOverlay>{message}</ProgressOverlay> : null;
}
