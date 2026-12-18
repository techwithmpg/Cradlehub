/**
 * Serialize background reads per mounted consumer. Events during a read are
 * collapsed into one trailing read; no cached authorization or data is used.
 */
export function createCoalescedRefresh(task: () => Promise<void>, delayMs = 250) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let pending = false;
  let disposed = false;

  const request = (immediate = false) => {
    if (disposed) return;
    pending = true;
    if (running || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, immediate ? 0 : delayMs);
  };

  async function flush() {
    if (disposed || running || !pending) return;
    pending = false;
    running = true;
    try {
      await task();
    } catch {
      // Keep existing consumer state; the next invalidation can retry.
    } finally {
      running = false;
      if (pending && !disposed) request();
    }
  }

  return {
    request,
    dispose() {
      disposed = true;
      pending = false;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
