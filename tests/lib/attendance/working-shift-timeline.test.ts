import { describe, expect, it } from "vitest";
import { computeWorkingShiftTimeline } from "@/lib/attendance/working-shift-timeline";

const input = {
  scheduledStartAt: "2026-12-13T01:00:00.000Z",
  scheduledEndAt: "2026-12-13T10:00:00.000Z",
  clockInAt: "2026-12-13T04:30:00.000Z",
  nowMs: Date.parse("2026-12-13T04:34:00.000Z"),
};

describe("Working Now shift timeline", () => {
  it("accounts for Malcom's 210 missed minutes and 4 worked minutes", () => {
    const result = computeWorkingShiftTimeline(input);

    expect(result).toMatchObject({
      missedMinutes: 210,
      workedMinutes: 4,
      remainingMinutes: 326,
    });

    expect(result?.missedPercent).toBeCloseTo(38.889, 2);
    expect(result?.workedPercent).toBeCloseTo(0.741, 2);
    expect(result?.elapsedPercent).toBeCloseTo(39.630, 2);
  });

  it("does not invent progress immediately after clock-in", () => {
    const result = computeWorkingShiftTimeline({
      ...input,
      nowMs: Date.parse(input.clockInAt),
    });

    expect(result?.workedPercent).toBe(0);
    expect(result?.workedMinutes).toBe(0);
  });

  it("shows normal progress for an on-time employee", () => {
    const result = computeWorkingShiftTimeline({
      ...input,
      clockInAt: input.scheduledStartAt,
      nowMs: Date.parse("2026-12-13T04:00:00.000Z"),
    });

    expect(result?.missedMinutes).toBe(0);
    expect(result?.workedMinutes).toBe(180);
  });

  it("does not count time before the scheduled start", () => {
    const result = computeWorkingShiftTimeline({
      ...input,
      clockInAt: "2026-12-13T00:00:00.000Z",
      nowMs: Date.parse("2026-12-13T00:30:00.000Z"),
    });

    expect(result?.workedMinutes).toBe(0);
    expect(result?.elapsedPercent).toBe(0);
  });

  it("respects the authoritative working-time credit window", () => {
    const result = computeWorkingShiftTimeline({
      ...input,
      nowMs: Date.parse("2026-12-13T05:30:00.000Z"),
      credit: {
        version: 2,
        creditedStartAt: "2026-12-13T04:30:00.000Z",
        authorizedEndAt: "2026-12-13T05:00:00.000Z",
        creditedEndAt: null,
        actualClockOutAt: null,
        state: "preliminary",
        reason: "test",
      },
    });

    expect(result?.workedMinutes).toBe(30);
    expect(result?.hasCredit).toBe(true);
  });

  it("separates time beyond the schedule from credited overtime", () => {
    const result = computeWorkingShiftTimeline({
      ...input,
      nowMs: Date.parse("2026-12-13T10:30:00.000Z"),
    });

    expect(result?.elapsedPercent).toBe(100);
    expect(result?.remainingMinutes).toBe(0);
    expect(result?.beyondScheduleMinutes).toBe(30);
  });

  it("handles overnight shifts using actual timestamps", () => {
    const result = computeWorkingShiftTimeline({
      scheduledStartAt: "2026-12-13T14:00:00.000Z",
      scheduledEndAt: "2026-12-13T22:00:00.000Z",
      clockInAt: "2026-12-13T16:00:00.000Z",
      nowMs: Date.parse("2026-12-13T18:00:00.000Z"),
    });

    expect(result).toMatchObject({
      missedMinutes: 120,
      workedMinutes: 120,
      remainingMinutes: 240,
    });
  });

  it("does not invent a schedule when none exists", () => {
    expect(computeWorkingShiftTimeline({
      ...input,
      scheduledEndAt: null,
    })).toBeNull();
  });
});