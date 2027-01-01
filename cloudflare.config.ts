import { bindings, defineConfig, defineWorker, triggers } from "cf/config";

export default defineConfig({
  // Techwithmpg@gmail.com's Account. Pinned so CradleHub never deploys elsewhere.
  accountId: "83cb01d584dff34ef0210f5a1177297f",
  worker: defineWorker({
    name: "cradlehub",
    entrypoint: "./src/cloudflare/worker.ts",
    // Keeps the app's own warnings and errors. Per-request logs stay off because
    // some addresses contain private links, such as /track/<token>.
    observability: { logs: { enabled: true, invocationLogs: false }, redactQueryString: true },
    compatibilityDate: "2026-12-17",
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      IMAGES: bindings.images(),
      // Shared data cache; created automatically on first deploy.
      VINEXT_KV_CACHE: bindings.kv(),
    },
    // Same jobs as vercel.json; src/cloudflare/worker.ts maps schedules to routes.
    // They do nothing until the CRON_SECRET secret is set on the Worker.
    triggers: [
      triggers.scheduled({ schedule: "0 0 * * *" }),
      triggers.scheduled({ schedule: "*/5 * * * *" }),
    ],
  }),
});
