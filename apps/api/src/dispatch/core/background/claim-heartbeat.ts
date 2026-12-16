// One lease heartbeat mechanism; domain stores own the fenced claim and its meaning.
export function startClaimHeartbeat(
  beat: () => Promise<boolean>,
  leaseMs: number,
): { signal: AbortSignal; stop(): void } {
  const abort = new AbortController();
  let running = false;
  let stopped = false;
  const timer = setInterval(
    () => {
      if (running || stopped) return;
      running = true;
      void beat()
        .then((held) => {
          if (!held && !stopped) abort.abort(new Error('Scoring claim lost'));
        })
        .catch((error: unknown) => {
          if (!stopped) abort.abort(new Error('Scoring heartbeat failed', { cause: error }));
        })
        .finally(() => {
          running = false;
        });
    },
    Math.max(1, Math.floor(leaseMs / 3)),
  );
  timer.unref();
  return {
    signal: abort.signal,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
