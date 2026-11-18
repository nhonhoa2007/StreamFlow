"use client";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

export function KkphimRetry() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      className="button-secondary"
      disabled={pending}
      onClick={() => startTransition(() => router.refresh())}
    >
      {pending ? "Đang tải…" : "Thử lại"}
    </button>
  );
}
