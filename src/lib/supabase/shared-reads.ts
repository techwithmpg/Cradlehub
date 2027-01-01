import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Shares identical database reads inside one calculation.
 *
 * A group booking works out availability once per guest, and a front desk screen
 * is put together from loaders that each read the day's staff and schedule.
 * Inside withSharedReads() an identical read is sent once and its answer reused,
 * which also means every part is judged against the same picture of the day.
 * The caller's authorization is part of the match, so a signed-in user's read is
 * never answered with a service-role result, or the reverse.
 *
 * A write forgets every earlier read, so what follows it is always read again. Two
 * requests never share, and the final booking write still re-checks conflicts.
 */
type StoredResponse = {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: string;
};
const scope = new AsyncLocalStorage<Map<string, Promise<StoredResponse>>>();

/** Database functions that only read, called with POST by PostgREST. */
const READ_ONLY_FUNCTIONS = new Set(["get_available_slots", "driver_unified_dispatch"]);
/** Body re-encoding makes these wrong on the copy. */
const DROPPED_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding"]);

export function withSharedReads<T>(calculate: () => Promise<T>): Promise<T> {
  return scope.getStore() ? calculate() : scope.run(new Map(), calculate);
}

/** For work that outlives the calculation, such as the optimizer's own later runs. */
export function withoutSharedReads<T>(work: () => T): T {
  return scope.exit(work);
}

function isSharedRead(method: string, url: string, body: unknown): boolean {
  if (method === "GET" || method === "HEAD") return true;
  if (method !== "POST" || typeof body !== "string") return false;
  const name = new URL(url).pathname.split("/rpc/")[1];
  return Boolean(name && READ_ONLY_FUNCTIONS.has(name));
}

export const sharedReadFetch: typeof fetch = async (input, init) => {
  const reads = scope.getStore();
  if (!reads || input instanceof Request) return fetch(input, init);

  const method = (init?.method ?? "GET").toUpperCase();
  const url = String(input);
  if (!isSharedRead(method, url, init?.body)) {
    // Cleared on both sides, because a read may also start while the write is running.
    reads.clear();
    return fetch(input, init).finally(() => reads.clear());
  }

  const headers = new Headers(init?.headers);
  const key = JSON.stringify([
    method,
    url,
    init?.body ?? null,
    // These change the answer: row counts, ranges, single-object mode and schema.
    ["prefer", "range", "accept", "accept-profile", "content-profile", "authorization"].map(
      (name) => headers.get(name)
    ),
  ]);

  let read = reads.get(key);
  if (!read) {
    read = fetch(input, init).then(async (response) => ({
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers].filter(([name]) => !DROPPED_HEADERS.has(name.toLowerCase())),
      body: await response.text(),
    }));
    reads.set(key, read);
    // A network failure must not be remembered for the next guest.
    read.catch(() => reads.delete(key));
  }
  const { body, ...rest } = await read;
  const hasBody = method !== "HEAD" && rest.status !== 204 && rest.status !== 304;
  return new Response(hasBody ? body : null, rest);
};
