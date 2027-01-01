import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@vinext/cloudflare/cache/kv-data-adapter.runtime", () => ({
  default: ({
    env,
  }: {
    env: { VINEXT_KV_CACHE: { put(k: string, v: string): Promise<void> } };
  }) => ({
    async revalidateTag(tags: string[]) {
      await Promise.all(tags.map((tag) => env.VINEXT_KV_CACHE.put(tag, "now")));
    },
  }),
}));

import createCache, { UNCACHED_TAG_PREFIXES, tagsWorthInvalidating } from "@/cloudflare/kv-cache";
import { cacheTags } from "@/lib/cache/cache-tags";

afterEach(() => vi.restoreAllMocks());

describe("Cloudflare shared cache", () => {
  it("does not fail a saved change when KV rejects the write", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const put = vi.fn().mockRejectedValue(new Error("KV put() limit exceeded for the day."));
    const cache = createCache({ env: { VINEXT_KV_CACHE: { put } } });
    await expect(
      cache.revalidateTag(cacheTags.serviceCatalog, { expire: 0 })
    ).resolves.toBeUndefined();
    expect(put).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalled();
  });

  it("keeps tags that cached data uses and drops the rest", () => {
    const kept = [
      cacheTags.serviceCatalog,
      cacheTags.publicBranches,
      cacheTags.marketingBrand,
      cacheTags.publicSiteSections,
      cacheTags.boutiqueCatalog,
      cacheTags.branchBookingRules("b"),
      cacheTags.branchServices("b"),
      "_N_T_/services",
    ];
    expect(tagsWorthInvalidating([...kept, cacheTags.crmBookings("b")])).toEqual(kept);
  });

  it("never drops a tag that live code caches data under", () => {
    const files = execFileSync("git", ["grep", "-l", "unstable_cache(", "--", "src"], {
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      // Wrappers that nothing imports. If that changes, UNCACHED_TAG_PREFIXES must too.
      .filter((file) => file !== "src/lib/queries/workspace-cached.ts");
    const dropped = Object.entries(cacheTags).flatMap(([name, tag]) => {
      const value = typeof tag === "function" ? tag("b") : tag;
      return UNCACHED_TAG_PREFIXES.some((prefix) => value.startsWith(prefix)) ? [name] : [];
    });
    for (const file of files) {
      const cachedUnder = [...readFileSync(file, "utf8").matchAll(/tags:\s*\[([^\]]*)\]/g)].join(
        " "
      );
      for (const name of dropped) expect(cachedUnder, file).not.toContain(`cacheTags.${name}`);
    }
    // git grep exits with 1 when nothing matches, which is the expected result.
    const importers = spawnSync("git", ["grep", "-lE", "from .*workspace-cached", "--", "src"], {
      encoding: "utf8",
    }).stdout.trim();
    expect(importers).toBe("");
  });
});
