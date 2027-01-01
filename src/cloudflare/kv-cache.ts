/**
 * Shared data cache for the Cloudflare build: vinext's Workers KV adapter with
 * two safeguards.
 *
 * 1. KV writes never throw. Server actions wait for cache invalidation after the
 *    booking or payment has already been saved, so a KV quota or rate-limit error
 *    (one write per second per key) must not make a saved change look failed.
 *    The cost of a lost write is data that stays stale until its normal expiry.
 * 2. Tags that no cached entry carries are not written. They would use several KV
 *    writes on every booking change for nothing.
 */
import createKvAdapter from "@vinext/cloudflare/cache/kv-data-adapter.runtime";

type KvNamespace = {
  get: (...args: unknown[]) => Promise<unknown>;
  put: (...args: unknown[]) => Promise<void>;
  delete: (key: string) => Promise<void>;
  list: (options?: unknown) => Promise<unknown>;
};
type Durations = { expire?: number };
type CacheHandler = {
  revalidateTag(tags: string | string[], durations?: Durations): Promise<void>;
};
type AdapterContext = {
  env?: Record<string, unknown>;
  options?: { binding?: string } & Record<string, unknown>;
};

/** Remove a prefix here before caching data under it. Guarded by a unit test. */
export const UNCACHED_TAG_PREFIXES = [
  "crm-workspace:",
  "crm-bookings:",
  "crm-dispatch:",
  "crm-availability:",
  "crm-setup:",
  "manager-workspace:",
  "owner-workspace:",
  "branch-assignable-services:",
] as const;

export function tagsWorthInvalidating(tags: string | string[]): string[] {
  return (Array.isArray(tags) ? tags : [tags]).filter(
    (tag) => !UNCACHED_TAG_PREFIXES.some((prefix) => tag.startsWith(prefix))
  );
}

export function withSafeWrites(kv: KvNamespace): KvNamespace {
  const safely = async (operation: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      console.error(`[cache] KV ${operation} failed; cached data may be briefly stale.`, error);
    }
  };
  return {
    get: (...args) => kv.get(...args),
    list: (options) => kv.list(options),
    put: (...args) => safely("write", () => kv.put(...args)),
    delete: (key) => safely("delete", () => kv.delete(key)),
  };
}

export default function createCradleHubCache({ env, options }: AdapterContext): CacheHandler {
  const binding = options?.binding ?? "VINEXT_KV_CACHE";
  const kv = env?.[binding] as KvNamespace | undefined;
  const handler = createKvAdapter({
    env: kv ? { ...env, [binding]: withSafeWrites(kv) } : env,
    options,
  } as never) as unknown as CacheHandler;

  const revalidateTag = handler.revalidateTag.bind(handler);
  handler.revalidateTag = async (tags, durations) => {
    const useful = tagsWorthInvalidating(tags);
    if (useful.length > 0) await revalidateTag(useful, durations);
  };
  return handler;
}
