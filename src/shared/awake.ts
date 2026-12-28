// Chrome stops an extension's background worker that has called no extension API for
// 30 seconds; fetch() and timers do not count. A solve can take longer than that
// (reCAPTCHA v2 Enterprise often does), and a stopped worker loses the solve: the page
// got EXTENSION_ERROR. So each wait of a solve calls a cheap extension API first.

/** `sleep`, calling `ping` before each wait. A ping that fails is ignored. */
export function awake(sleep: (ms: number) => Promise<void>, ping: () => unknown): (ms: number) => Promise<void> {
  return (ms) => {
    try {
      const p = ping();
      if (p instanceof Promise) p.catch(() => {});
    } catch {
      // Nothing to keep awake, then.
    }
    return sleep(ms);
  };
}
