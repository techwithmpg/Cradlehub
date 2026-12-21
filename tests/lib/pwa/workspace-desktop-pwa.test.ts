import { readFileSync, statSync } from "node:fs";
import vm from "node:vm";
import sharp from "sharp";
import { NextRequest, NextResponse } from "next/server";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getCrmManifest } from "@/app/manifest-crm.webmanifest/route";
import { GET as getOwnerManifest } from "@/app/manifest-owner.webmanifest/route";
import { GET as getStaffManifest } from "@/app/manifest-staff.webmanifest/route";
import nextConfig from "../../../next.config";

const updateSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/middleware", () => ({
  isSupabaseConfigured: () => true,
  updateSession,
}));

const CRM_ICONS = [
  ["crm-pwa-icon-48.png", 48],
  ["crm-pwa-icon-192.png", 192],
  ["crm-pwa-icon-512.png", 512],
  ["crm-pwa-icon-maskable-192.png", 192],
  ["crm-pwa-icon-maskable-512.png", 512],
  ["crm-apple-touch-icon-180.png", 180],
] as const;

const OWNER_ICONS = [
  ["owner-pwa-icon-48.png", 48],
  ["owner-pwa-icon-192.png", 192],
  ["owner-pwa-icon-512.png", 512],
  ["owner-pwa-icon-maskable-192.png", 192],
  ["owner-pwa-icon-maskable-512.png", 512],
  ["owner-apple-touch-icon-180.png", 180],
] as const;

type SwEvent = {
  waitUntil?: (promise: Promise<unknown>) => void;
  respondWith?: (response: Promise<Response>) => void;
  request?: ReturnType<typeof makeRequest>;
  data?: unknown;
};
type SwListener = (event: SwEvent) => void;

function createSwHarness(
  filePath: string,
  options: {
    hasActiveRegistration?: boolean;
    windows?: Array<Record<string, unknown>>;
    cacheStore?: Map<string, Map<string, Response>>;
    fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  } = {}
) {
  const listeners = new Map<string, SwListener>();
  const cacheStore = options.cacheStore ?? new Map<string, Map<string, Response>>();
  const skipWaiting = vi.fn().mockResolvedValue(undefined);
  const claim = vi.fn().mockResolvedValue(undefined);
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const openWindow = vi.fn().mockResolvedValue(undefined);
  const fetchMock = vi.fn(
    options.fetchImpl ??
      (async () => new Response("ok", { status: 200, headers: { "Content-Type": "text/plain" } }))
  );

  const makeCache = (name: string) => {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map());
    const map = cacheStore.get(name)!;
    return {
      match: vi.fn(async (req: Request | string) => {
        const key = typeof req === "string" ? req : new URL(req.url, "https://app.cradlehub.test").pathname + new URL(req.url, "https://app.cradlehub.test").search;
        return map.get(key) ?? map.get(typeof req === "string" ? req : req.url);
      }),
      put: vi.fn(async (req: Request | string, res: Response) => {
        const raw = typeof req === "string" ? req : req.url;
        const parsed = new URL(raw, "https://app.cradlehub.test");
        map.set(parsed.pathname + parsed.search, res);
      }),
      keys: vi.fn(async () => Array.from(map.keys())),
      delete: vi.fn(async (key: string) => map.delete(key)),
    };
  };

  const cachesApi = {
    open: vi.fn(async (name: string) => makeCache(name)),
    keys: vi.fn(async () => Array.from(cacheStore.keys())),
    delete: vi.fn(async (name: string) => cacheStore.delete(name)),
    match: vi.fn(async (req: Request | string) => {
      for (const map of cacheStore.values()) {
        const raw = typeof req === "string" ? req : req.url;
        const parsed = new URL(raw, "https://app.cradlehub.test");
        const hit = map.get(parsed.pathname + parsed.search);
        if (hit) return hit;
      }
      return undefined;
    }),
  };

  const selfObj = {
    addEventListener: vi.fn((type: string, listener: SwListener) => listeners.set(type, listener)),
    skipWaiting,
    location: { origin: "https://app.cradlehub.test" },
    registration: {
      active: options.hasActiveRegistration ? {} : null,
      showNotification,
      pushManager: { subscribe: vi.fn() },
    },
    clients: {
      claim,
      matchAll: vi.fn().mockResolvedValue(options.windows ?? []),
      openWindow,
    },
  };

  const source = readFileSync(filePath, "utf8");
  vm.runInNewContext(source, {
    self: selfObj,
    caches: cachesApi,
    fetch: fetchMock,
    URL,
    Response,
    Headers,
    Request,
    console,
  });

  return {
    listeners,
    cacheStore,
    cachesApi,
    fetchMock,
    skipWaiting,
    claim,
    showNotification,
    openWindow,
  };
}

function makeRequest(
  path: string,
  init: { method?: string; mode?: string; headers?: Record<string, string> } = {}
) {
  const headerMap = new Map<string, string>(
    Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    url: `https://app.cradlehub.test${path}`,
    method: init.method ?? "GET",
    mode: init.mode ?? "cors",
    headers: {
      get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
      has: (name: string) => headerMap.has(name.toLowerCase()),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Desktop PWA Manifests & Branded Icons", () => {
  it("serves distinct manifests for CRM, Owner, and Staff on the same origin", async () => {
    const crm = JSON.parse(await getCrmManifest().text());
    const owner = JSON.parse(await getOwnerManifest().text());
    const staff = JSON.parse(await getStaffManifest().text());

    expect(new Set([crm.id, owner.id, staff.id]).size).toBe(3);

    expect(crm).toMatchObject({
      id: "/cradlehub-crm",
      name: "CradleHub Front Desk",
      short_name: "CradleHub CRM",
      start_url: "/crm/today",
      scope: "/crm/",
      display: "standalone",
      prefer_related_applications: false,
    });
    expect(crm.shortcuts.length).toBeGreaterThanOrEqual(4);
    expect(crm.shortcuts.every((s: { url: string }) => s.url.startsWith("/crm/"))).toBe(true);

    expect(owner).toMatchObject({
      id: "/cradlehub-owner",
      name: "CradleHub Owner Suite",
      short_name: "CradleHub Owner",
      start_url: "/owner",
      scope: "/owner",
      display: "standalone",
      prefer_related_applications: false,
    });
    expect(owner.shortcuts.length).toBeGreaterThanOrEqual(4);
    expect(owner.shortcuts.every((s: { url: string }) => s.url.startsWith("/owner"))).toBe(true);
  });

  it.each([...CRM_ICONS, ...OWNER_ICONS])(
    "ships opaque PNG workspace icon at declared dimensions: %s",
    async (filename, size) => {
      const path = `public/${filename}`;
      const metadata = await sharp(path).metadata();
      expect(metadata.format).toBe("png");
      expect(metadata.width).toBe(size);
      expect(metadata.height).toBe(size);
      expect(statSync(path).size).toBeLessThan(100_000);
    }
  );
});

describe("Desktop Service Workers (crm-sw.js & owner-sw.js)", () => {
  it.each([
    {
      name: "crm-sw.js",
      path: "public/crm-sw.js",
      offlineUrl: "/crm/offline",
      prefix: "cradlehub-crm-",
      otherCache: "cradlehub-owner-static-v1",
    },
    {
      name: "owner-sw.js",
      path: "public/owner-sw.js",
      offlineUrl: "/owner/offline",
      prefix: "cradlehub-owner-",
      otherCache: "cradlehub-crm-static-v1",
    },
  ])(
    "$name precaches offline shell, activates cleanly without wiping other workspace caches, and skips waiting only on initial install or user prompt",
    async ({ path, offlineUrl, prefix, otherCache }) => {
      const cacheStore = new Map<string, Map<string, Response>>();
      cacheStore.set(`${prefix}static-v0`, new Map([["/old", new Response("old")]]));
      cacheStore.set(otherCache, new Map([["/keep", new Response("keep")]]));

      const initialInstall = createSwHarness(path, { hasActiveRegistration: false, cacheStore });
      let pending: Promise<unknown> = Promise.resolve();
      initialInstall.listeners.get("install")!({
        waitUntil: (p: Promise<unknown>) => {
          pending = p;
        },
      });
      await pending;

      expect(initialInstall.skipWaiting).toHaveBeenCalledTimes(1);
      expect(cacheStore.get(`${prefix}shell-v1`)?.has(offlineUrl)).toBe(true);

      const updateInstall = createSwHarness(path, { hasActiveRegistration: true, cacheStore });
      updateInstall.listeners.get("install")!({
        waitUntil: (p: Promise<unknown>) => {
          pending = p;
        },
      });
      await pending;
      expect(updateInstall.skipWaiting).not.toHaveBeenCalled();

      updateInstall.listeners.get("message")!({ data: { type: "CRADLEHUB_SKIP_WAITING" } });
      expect(updateInstall.skipWaiting).toHaveBeenCalledTimes(1);

      updateInstall.listeners.get("activate")!({
        waitUntil: (p: Promise<unknown>) => {
          pending = p;
        },
      });
      await pending;

      expect(updateInstall.claim).toHaveBeenCalledTimes(1);
      expect(cacheStore.has(`${prefix}static-v0`)).toBe(false);
      expect(cacheStore.has(otherCache)).toBe(true);
    }
  );

  it.each([
    { path: "public/crm-sw.js", offlineUrl: "/crm/offline", navUrl: "/crm/today" },
    { path: "public/owner-sw.js", offlineUrl: "/owner/offline", navUrl: "/owner/reports" },
  ])(
    "$path never caches APIs, mutations, or RSC payloads, caches /_next/static/*, and serves offline fallback on navigation failure",
    async ({ path, offlineUrl, navUrl }) => {
      const cacheStore = new Map<string, Map<string, Response>>();
      const harness = createSwHarness(path, {
        cacheStore,
        fetchImpl: async (input) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (url.includes("/offline")) {
            return new Response("<html>Offline Shell</html>", {
              status: 200,
              headers: { "Content-Type": "text/html" },
            });
          }
          if (url.includes("/_next/static/")) {
            return new Response("console.log('chunk')", {
              status: 200,
              headers: { "Content-Type": "application/javascript" },
            });
          }
          throw new Error("Network offline");
        },
      });

      let pending: Promise<unknown> = Promise.resolve();
      harness.listeners.get("install")!({
        waitUntil: (p: Promise<unknown>) => {
          pending = p;
        },
      });
      await pending;

      const fetchListener = harness.listeners.get("fetch")!;

      // Mutations, APIs, and RSC payloads must bypass SW completely (never call respondWith)
      for (const req of [
        makeRequest("/api/crm/bookings", { method: "POST" }),
        makeRequest("/api/desktop/v1/today"),
        makeRequest(navUrl, { headers: { RSC: "1" } }),
        makeRequest(`${navUrl}?_rsc=abc123`),
        makeRequest("/rest/v1/bookings"),
      ]) {
        const respondWith = vi.fn();
        fetchListener({ request: req, respondWith });
        expect(respondWith).not.toHaveBeenCalled();
      }

      // Immutable static chunks are cached after first fetch
      let chunkPromise!: Promise<Response>;
      fetchListener({
        request: makeRequest("/_next/static/chunks/app-123.js"),
        respondWith: (p: Promise<Response>) => {
          chunkPromise = p;
        },
      });
      const firstChunk = await chunkPromise;
      expect(await firstChunk.text()).toBe("console.log('chunk')");

      const callsBeforeSecond = harness.fetchMock.mock.calls.length;
      fetchListener({
        request: makeRequest("/_next/static/chunks/app-123.js"),
        respondWith: (p: Promise<Response>) => {
          chunkPromise = p;
        },
      });
      const secondChunk = await chunkPromise;
      expect(await secondChunk.text()).toBe("console.log('chunk')");
      expect(harness.fetchMock.mock.calls.length).toBe(callsBeforeSecond);

      // Failed navigation serves workspace offline page (never stale operational HTML)
      let navPromise!: Promise<Response>;
      fetchListener({
        request: makeRequest(navUrl, { mode: "navigate" }),
        respondWith: (p: Promise<Response>) => {
          navPromise = p;
        },
      });
      const offlinePage = await navPromise;
      expect(await offlinePage.text()).toContain("Offline Shell");
      expect(cacheStore.get(Array.from(cacheStore.keys())[0]!)?.has(offlineUrl)).toBe(true);
    }
  );
});

describe("Proxy, Headers, and Layout PWA Integration", () => {
  it("allows CRM and Owner manifests, workers, login, and offline pages without auth session lookup", async () => {
    const { proxy } = await import("@/proxy");
    updateSession.mockClear();

    for (const path of [
      "/manifest-crm.webmanifest",
      "/manifest-owner.webmanifest",
      "/crm-sw.js",
      "/owner-sw.js",
      "/crm/login",
      "/crm/offline",
      "/owner/login",
      "/owner/offline",
      "/forgot-password",
      "/reset-password",
    ]) {
      const response = await proxy(new NextRequest(`https://local.example.invalid${path}`));
      expect(response.status).toBe(200);
    }
    expect(updateSession).not.toHaveBeenCalled();

    for (const path of ["/login", "/crm/login", "/owner/login", "/staff/login", "/forgot-password"]) {
      const response = await proxy(
        new NextRequest(`https://local.example.invalid${path}`, {
          method: "POST",
          headers: { "next-action": "action-id-1" },
        })
      );
      expect(response.status).toBe(200);
    }
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("redirects unauthenticated CRM and Owner requests to their in-scope login routes with returnTo", async () => {
    const { proxy } = await import("@/proxy");
    updateSession.mockResolvedValue({
      supabaseResponse: NextResponse.next(),
      user: null,
      supabase: null,
    });

    const crmRes = await proxy(
      new NextRequest("https://local.example.invalid/crm/bookings?tab=upcoming")
    );
    expect(crmRes.status).toBe(307);
    expect(crmRes.headers.get("location")).toBe(
      "https://local.example.invalid/crm/login?returnTo=%2Fcrm%2Fbookings%3Ftab%3Dupcoming"
    );

    const ownerRes = await proxy(new NextRequest("https://local.example.invalid/owner/reports"));
    expect(ownerRes.status).toBe(307);
    expect(ownerRes.headers.get("location")).toBe(
      "https://local.example.invalid/owner/login?returnTo=%2Fowner%2Freports"
    );

    const staffRes = await proxy(new NextRequest("https://local.example.invalid/staff/"));
    expect(staffRes.status).toBe(307);
    expect(staffRes.headers.get("location")).toBe("https://local.example.invalid/staff/login");
  });

  it("configures no-cache + CSP headers on crm-sw.js/owner-sw.js and COOP on in-scope login routes", async () => {
    const rules = await nextConfig.headers!();
    const headerValue = (path: string, key: string) => {
      let val: string | undefined;
      for (const rule of rules) {
        if (!getPathMatch(rule.source)(path)) continue;
        for (const h of rule.headers) {
          if (h.key === key) val = h.value;
        }
      }
      return val;
    };

    for (const swPath of ["/crm-sw.js", "/owner-sw.js"]) {
      expect(headerValue(swPath, "Cache-Control")).toBe("no-cache, no-store, must-revalidate");
      expect(headerValue(swPath, "Content-Type")).toBe("application/javascript; charset=utf-8");
      expect(headerValue(swPath, "Permissions-Policy")).toBe(
        "camera=(), microphone=(), geolocation=(self)"
      );
    }
    expect(headerValue("/crm/login", "Cross-Origin-Opener-Policy")).toBe("same-origin-allow-popups");
    expect(headerValue("/owner/login", "Cross-Origin-Opener-Policy")).toBe(
      "same-origin-allow-popups"
    );
  });

  it("wires WorkspacePwaRuntime and manifest metadata in both CRM and Owner layouts", () => {
    const crmLayout = readFileSync("src/app/(dashboard)/crm/layout.tsx", "utf8");
    const ownerLayout = readFileSync("src/app/(dashboard)/owner/layout.tsx", "utf8");

    expect(crmLayout).toContain('<WorkspacePwaRuntime workspace="crm" />');
    expect(crmLayout).toContain("manifest: crmPwa.manifestPath");

    expect(ownerLayout).toContain('<WorkspacePwaRuntime workspace="owner" />');
    expect(ownerLayout).toContain("manifest: ownerPwa.manifestPath");
  });
});
