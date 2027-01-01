/**
 * Cloudflare Worker entry: serves the app, and runs the jobs in vercel.json
 * through Cron Triggers by calling the same CRON_SECRET-protected routes.
 * Schedules live in cloudflare.config.ts and must match the keys below.
 */
import handler from "vinext/server/fetch-handler";
import { describePath, installFetchTracking, withinRequest } from "./request-lifetime";

type Env = { CRON_SECRET?: string; APP_URL?: string } & Record<string, unknown>;
type Context = { waitUntil(promise: Promise<unknown>): void; passThroughOnException(): void };
type AppHandler = { fetch(request: Request, env: Env, ctx: Context): Promise<Response> };

const app = handler as unknown as AppHandler;
installFetchTracking();

const JOBS: Record<string, readonly string[]> = {
  "0 0 * * *": ["/api/agent/follow-up"],
  "*/5 * * * *": [
    "/api/notifications/pending-booking-reminders",
    "/api/service-transition-push",
    "/api/driver-native-push",
  ],
};

const worker = {
  fetch: (request: Request, env: Env, ctx: Context) =>
    withinRequest(ctx, `${request.method} ${describePath(request.url)}`, () =>
      app.fetch(request, env, ctx)
    ),

  async scheduled(event: { cron: string }, env: Env, ctx: Context): Promise<void> {
    if (!env.CRON_SECRET) {
      console.warn("CRON_SECRET is not set; scheduled jobs skipped.");
      return;
    }
    const origin = env.APP_URL || "https://cradlehub.invalid";
    const headers = { authorization: `Bearer ${env.CRON_SECRET}` };
    const failures: string[] = [];
    for (const path of JOBS[event.cron] ?? []) {
      try {
        const request = new Request(new URL(path, origin), { headers });
        const response = await withinRequest(ctx, `cron ${path}`, () =>
          app.fetch(request, env, ctx)
        );
        await response.body?.cancel();
        if (!response.ok) failures.push(`${path}: ${response.status}`);
      } catch {
        failures.push(`${path}: threw`);
      }
    }
    if (failures.length) throw new Error(`Scheduled jobs failed: ${failures.join(", ")}`);
  },
};

export default worker;
