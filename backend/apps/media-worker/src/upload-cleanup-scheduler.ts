export function startUploadCleanupScheduler(
  cleanupExpired: () => Promise<number>,
  intervalMs = 60_000,
  onError: (error: unknown) => void = () => {},
): () => Promise<void> {
  let inFlight: Promise<void> | null = null;
  const run = () => {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        await cleanupExpired();
      } catch (error) {
        onError(error);
      }
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref?.();

  return async () => {
    clearInterval(timer);
    await inFlight;
  };
}
