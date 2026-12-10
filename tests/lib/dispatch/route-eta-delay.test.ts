import { describe, expect, it } from "vitest";
import { classifyRouteEtaDelay } from "@/lib/dispatch/route-eta";

describe("classifyRouteEtaDelay (Section 23)", () => {
  it("detects verified traffic delay when staticDuration baseline exists and delta meets threshold", () => {
    const result = classifyRouteEtaDelay({
      durationMinutes: 30,
      staticDurationMinutes: 18,
      thresholdMinutes: 5,
    });
    expect(result).toEqual({
      kind: "verified_traffic_delay",
      baselineMinutes: 18,
      updatedMinutes: 30,
      delayMinutes: 12,
    });
  });

  it("falls back to route_eta_increased when staticDuration is absent", () => {
    const result = classifyRouteEtaDelay({
      durationMinutes: 27,
      staticDurationMinutes: null,
      previousDurationMinutes: 19,
      thresholdMinutes: 5,
    });
    expect(result).toEqual({
      kind: "route_eta_increased",
      baselineMinutes: 19,
      updatedMinutes: 27,
      delayMinutes: 8,
    });
  });

  it("returns null when delay is below threshold or GPS lacks route delta (does not assume congestion)", () => {
    expect(
      classifyRouteEtaDelay({
        durationMinutes: 21,
        staticDurationMinutes: 18,
        thresholdMinutes: 5,
      })
    ).toBeNull();
    expect(
      classifyRouteEtaDelay({
        durationMinutes: null,
        staticDurationMinutes: 18,
      })
    ).toBeNull();
  });
});
