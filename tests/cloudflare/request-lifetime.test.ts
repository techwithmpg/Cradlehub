import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CALL_WARNING_AT,
  describePath,
  installFetchTracking,
  trackOutgoingCalls,
  withinRequest,
} from "@/cloudflare/request-lifetime";

afterEach(() => vi.restoreAllMocks());

describe("work started by a request on Cloudflare", () => {
  it("keeps un-awaited follow-up calls alive", async () => {
    const kept: Promise<unknown>[] = [];
    const done: string[] = [];
    const call = trackOutgoingCalls(async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      done.push(String(input));
      return new Response("ok");
    });
    withinRequest({ waitUntil: (promise) => void kept.push(promise) }, "GET /", () => {
      void (async () => {
        await call("https://x.test/first");
        await call("https://x.test/second");
      })();
    });
    // Wait only on what was registered, as Cloudflare does.
    for (let i = 0; i < kept.length; i += 1) await kept[i];
    expect(done).toEqual(["https://x.test/first", "https://x.test/second"]);
  });

  it("warns once when a page nears the call limit, without private links", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const call = trackOutgoingCalls(async () => new Response("ok"));
    const label = `GET ${describePath("https://x.test/track/abcdefghijklmnopqrstuvwxyz?k=1")}`;
    await withinRequest({ waitUntil: () => undefined }, label, async () => {
      for (let i = 0; i < CALL_WARNING_AT + 5; i += 1) await call("https://x.test/");
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("GET /track/:id");
  });

  it("still tracks calls after the framework replaces fetch", async () => {
    const target = { fetch: (async () => new Response("original")) as typeof fetch };
    installFetchTracking(target);
    target.fetch = async () => new Response("replaced");
    const waitUntil = vi.fn();
    const response = await withinRequest({ waitUntil }, "GET /", () =>
      target.fetch("https://x.test/")
    );
    expect(await response.text()).toBe("replaced");
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });
});
