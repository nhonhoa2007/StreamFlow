"use client";

import { useEffect, useRef, useState } from "react";

type Result<T> = { data?: T; error?: string };

// Retry only the failed request. A route refresh can stall even after the API recovers.
export function usePageRetry<T>(key: string, load: (signal: AbortSignal) => Promise<Result<T>>) {
  const [result, setResult] = useState<Result<T> & { key: string; loading: boolean }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setResult((current) => (current?.key === key ? current : undefined));
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [key]);

  async function retry() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setResult({ key, loading: true });
    const response = await load(controller.signal);
    if (controller.signal.aborted) return;
    request.current = null;
    setResult({ ...response, key, loading: false });
  }

  // Search keeps its input mounted across queries. Never display another query's response.
  return { retry, ...(result?.key === key ? result : undefined) };
}
