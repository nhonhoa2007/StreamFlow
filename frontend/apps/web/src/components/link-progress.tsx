"use client";

import { useLinkStatus } from "next/link";
import { useEffect, useState } from "react";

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

  return pending && visible ? (
    <output className="pointer-events-none absolute inset-0 grid place-items-center rounded-[inherit] bg-black/90 text-center text-xs font-semibold text-white">
      {message}
    </output>
  ) : null;
}
