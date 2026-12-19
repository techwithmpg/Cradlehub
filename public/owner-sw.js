const WORKSPACE = "owner";
const CACHE_PREFIX = "cradlehub-owner-";
const SHELL_CACHE = "cradlehub-owner-shell-v1";
const STATIC_CACHE = "cradlehub-owner-static-v1";
const MAX_STATIC_ENTRIES = 250;
const OFFLINE_URL = "/owner/offline";

const PRECACHE_URLS = [
  OFFLINE_URL,
  "/owner-pwa-icon-48.png",
  "/owner-pwa-icon-192.png",
  "/owner-pwa-icon-512.png",
  "/owner-apple-touch-icon-180.png",
];

const STATIC_ASSET_EXTENSIONS = /\.(?:woff2|woff|png|jpg|jpeg|webp|svg|ico)$/i;
const ALLOWED_ACTION_PREFIXES = ["/owner", "/crm", "/staff-portal", "/staff", "/driver", "/utility"];

function isBypassRequest(request, url) {
  if (request.method !== "GET") return true;
  if (url.origin !== self.location.origin) return true;
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/auth/") ||
    url.pathname.startsWith("/rest/") ||
    url.pathname.startsWith("/realtime/") ||
    url.pathname.startsWith("/storage/")
  ) {
    return true;
  }
  if (
    url.searchParams.has("_rsc") ||
    request.headers.get("RSC") === "1" ||
    request.headers.has("Next-Router-Prefetch") ||
    request.headers.has("Next-Router-State-Tree")
  ) {
    return true;
  }
  return false;
}

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  const excess = keys.length - maxEntries;
  await Promise.all(keys.slice(0, excess).map((key) => cache.delete(key)));
}

async function cacheFirstStatic(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok && response.status === 200) {
    await cache.put(request, response.clone());
    await trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES);
  }
  return response;
}

async function staleWhileRevalidateAsset(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  const networkPromise = fetch(request)
    .then(async (response) => {
      if (response && response.ok && response.status === 200) {
        await cache.put(request, response.clone());
        await trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES);
      }
      return response;
    })
    .catch(() => null);

  if (cached) return cached;
  const networkResponse = await networkPromise;
  if (networkResponse) return networkResponse;
  return new Response("", { status: 504, statusText: "Gateway Timeout" });
}

async function networkFirstNavigation(request) {
  try {
    return await fetch(request);
  } catch {
    const shellCache = await caches.open(SHELL_CACHE);
    const offlineResponse = await shellCache.match(OFFLINE_URL);
    if (offlineResponse) return offlineResponse;
    return new Response(
      "<!doctype html><html lang='en'><head><meta charset='utf-8'><title>Offline | CradleHub Owner Suite</title></head><body style='font-family:system-ui,sans-serif;padding:2rem;background:#F5F2EE;color:#1E1916'><h1>You are offline</h1><p>CradleHub Owner Suite requires a live server connection for reports, branch operations, and financial controls.</p><button onclick='location.reload()'>Retry Connection</button></body></html>",
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }
}

function safeActionHref(value) {
  if (typeof value !== "string") return "/owner";
  if (!value.startsWith("/") || value.startsWith("//")) return "/owner";
  try {
    const parsed = new URL(value, self.location.origin);
    if (parsed.origin !== self.location.origin) return "/owner";
    const allowed = ALLOWED_ACTION_PREFIXES.some(
      (prefix) => parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`)
    );
    return allowed ? `${parsed.pathname}${parsed.search}${parsed.hash}` : "/owner";
  } catch {
    return "/owner";
  }
}

function workspaceForPath(pathname) {
  if (pathname === "/owner" || pathname.startsWith("/owner/")) return "owner";
  if (pathname === "/crm" || pathname.startsWith("/crm/")) return "crm";
  if (pathname.startsWith("/staff/driver") || pathname.startsWith("/driver")) return "driver";
  if (pathname.startsWith("/staff/utility") || pathname.startsWith("/utility")) return "utility";
  if (pathname.startsWith("/staff")) return "staff";
  return "other";
}

function parsePayload(event) {
  try {
    const payload = event.data ? event.data.json() : {};
    return payload && typeof payload === "object" ? payload : {};
  } catch {
    return {};
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.allSettled(
        PRECACHE_URLS.map(async (url) => {
          const response = await fetch(url, { cache: "no-store" });
          if (response.ok && response.status === 200) {
            await cache.put(url, response);
          }
        })
      );
      if (!self.registration.active) {
        await self.skipWaiting();
      }
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter(
            (name) =>
              name.startsWith(CACHE_PREFIX) && name !== SHELL_CACHE && name !== STATIC_CACHE
          )
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CRADLEHUB_SKIP_WAITING") {
    void self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (isBypassRequest(request, url)) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheFirstStatic(request));
    return;
  }

  if (STATIC_ASSET_EXTENSIONS.test(url.pathname)) {
    event.respondWith(staleWhileRevalidateAsset(request));
  }
});

self.addEventListener("push", (event) => {
  const payload = parsePayload(event);
  const notificationId =
    typeof payload.notificationId === "string" ? payload.notificationId : "unknown";
  const actionHref = safeActionHref(payload.actionHref);
  const title =
    typeof payload.title === "string" && payload.title.trim()
      ? payload.title.slice(0, 120)
      : "CradleHub Owner Suite";
  const body =
    typeof payload.body === "string"
      ? payload.body.slice(0, 280)
      : "Open CradleHub Owner Suite to review this update.";
  const priority = ["low", "normal", "high", "critical"].includes(payload.priority)
    ? payload.priority
    : "normal";

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const visibleWindows = windows.filter((client) => client.visibilityState === "visible");
      let hasVisibleBell = false;

      visibleWindows.forEach((client) => {
        try {
          const url = new URL(client.url);
          if (url.origin !== self.location.origin) return;
          if (workspaceForPath(url.pathname) === WORKSPACE) {
            hasVisibleBell = true;
            client.postMessage({ type: "CRADLEHUB_PUSH_RECONCILE", notificationId });
          }
        } catch {
          // Ignore malformed client URLs
        }
      });

      if (hasVisibleBell && payload.test !== true && priority !== "critical") return;

      await self.registration.showNotification(title, {
        body,
        icon: "/owner-pwa-icon-192.png",
        badge: "/owner-pwa-icon-48.png",
        tag: `cradlehub-notification:${notificationId}`,
        renotify: true,
        requireInteraction: priority === "critical" || priority === "high",
        data: { actionHref, notificationId },
        actions: [{ action: "view", title: "Open in Owner Suite" }],
      });
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const actionHref = safeActionHref(event.notification.data?.actionHref);
  const targetUrl = new URL(actionHref, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const targetWorkspace = workspaceForPath(new URL(targetUrl).pathname);
      const existing = windows.find((client) => {
        try {
          const url = new URL(client.url);
          return (
            url.origin === self.location.origin &&
            workspaceForPath(url.pathname) === targetWorkspace
          );
        } catch {
          return false;
        }
      });

      if (existing) {
        try {
          if ("navigate" in existing) await existing.navigate(targetUrl);
          await existing.focus();
          return;
        } catch {
          // Fall through to openWindow
        }
      }
      await self.clients.openWindow(targetUrl);
    })()
  );
});

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const applicationServerKey = event.oldSubscription?.options?.applicationServerKey;
        if (!applicationServerKey) throw new Error("Missing application server key");
        const subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        });
        const response = await fetch("/api/notifications/push/subscription", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(subscription),
        });
        if (!response.ok) throw new Error("Subscription renewal was rejected");
      } catch {
        const windows = await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true,
        });
        windows.forEach((client) =>
          client.postMessage({ type: "CRADLEHUB_PUSH_SUBSCRIPTION_CHANGED" })
        );
      }
    })()
  );
});
