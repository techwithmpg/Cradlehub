import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Two protections for work done while answering a request on Cloudflare.
 *
 * 1. The app starts some work without waiting for it, mostly notifications
 *    ("void createNotification(...)"). Cloudflare may stop a request's
 *    unfinished work once the response is sent, so each outgoing call is
 *    registered with waitUntil. The short grace period lets a task that has
 *    just finished one call start and register its next one.
 * 2. Cloudflare limits outgoing calls per request (50 on the free plan). A page
 *    that gets close is logged, so it is found before customers see an error.
 */
type Context = { waitUntil(promise: Promise<unknown>): void };
type RequestScope = { ctx: Context; label: string; calls: number };

const GRACE_MS = 50;
export const CALL_WARNING_AT = 40;
const scope = new AsyncLocalStorage<RequestScope>();

/** Paths can hold private links, such as /track/<token>, so long parts are hidden. */
export function describePath(url: string): string {
  return new URL(url).pathname
    .split("/")
    .map((part) => (part.length >= 20 || /\d{3,}/.test(part) ? ":id" : part))
    .join("/");
}

export function trackOutgoingCalls(realFetch: typeof fetch): typeof fetch {
  return (input, init) => {
    const request = scope.getStore();
    const response = realFetch(input, init);
    if (!request) return response;

    request.calls += 1;
    if (request.calls === CALL_WARNING_AT) {
      console.warn(`[limits] ${request.label} has made ${CALL_WARNING_AT} outgoing calls`);
    }
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve, GRACE_MS));
    try {
      request.ctx.waitUntil(response.then(settle, settle));
    } catch {
      // The request has already ended; the call itself is unaffected.
    }
    return response;
  };
}

export function withinRequest<T>(ctx: Context, label: string, work: () => T): T {
  return scope.run({ ctx, label, calls: 0 }, work);
}

/**
 * Tracks the global fetch, including any later replacement: vinext installs its
 * own caching fetch during the first request and would otherwise undo this.
 */
export function installFetchTracking(target: { fetch: typeof fetch } = globalThis): void {
  let tracked = trackOutgoingCalls(target.fetch.bind(target));
  Object.defineProperty(target, "fetch", {
    configurable: true,
    enumerable: true,
    get: () => tracked,
    set: (next: typeof fetch) => {
      tracked = trackOutgoingCalls(next);
    },
  });
}
