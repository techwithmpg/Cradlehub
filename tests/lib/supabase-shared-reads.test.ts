import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sharedReadFetch, withoutSharedReads, withSharedReads } from "@/lib/supabase/shared-reads";

const URL_A = "https://db.test/rest/v1/bookings?id=eq.1";
let version = 0;
const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
  if (init?.method === "POST") version += 1;
  return new Response(String(version));
});
const read = async () => (await sharedReadFetch(URL_A)).text();

beforeEach(() => {
  version = 0;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => void vi.unstubAllGlobals());

describe("shared database reads", () => {
  it("sends an identical read once", async () => {
    await withSharedReads(() => Promise.all([read(), read(), read()]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads again after a write, so a saved booking is never missed", async () => {
    const answers = await withSharedReads(async () => {
      const before = await read();
      await sharedReadFetch("https://db.test/rest/v1/bookings", { method: "POST", body: "{}" });
      return [before, await read()];
    });
    expect(answers).toEqual(["0", "1"]);
  });

  it("lets later work opt out", async () => {
    await withSharedReads(async () => {
      await read();
      await withoutSharedReads(() => read());
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
