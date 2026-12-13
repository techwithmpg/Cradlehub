/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicScanResultView } from "@/components/features/attendance/public-scan-result";
import type { PublicScanResult } from "@/lib/attendance/types";

vi.mock("@/components/shared/brand-logo", () => ({
  BrandLogo: () => <div data-testid="brand-logo" />,
}));

afterEach(() => cleanup());

const baseAttendance = {
  action: "clock_in" as const,
  staffName: "Maria Santos",
  branchName: "Cradle Main",
  branchTimezone: "Asia/Manila",
  shiftLabel: "single",
  occurredAt: "2026-12-10T01:00:00.000Z",
  sessionStartedAt: "2026-12-10T01:00:00.000Z",
};

describe("Two-sided public scan feedback (WP-06)", () => {
  it("renders Early Arrival status and explanation without asking for another scan", () => {
    const result: PublicScanResult = {
      ok: true,
      outcome: "success",
      reasonCode: "clock_in",
      severity: "info",
      title: "Early arrival recorded",
      message: "Your scheduled shift starts at 2:00 PM. Working time will begin automatically.",
      attendance: {
        ...baseAttendance,
        earlyArrival: true,
        scheduledStartAt: "2099-01-01T06:00:00.000Z",
        scheduledEndAt: "2099-01-01T14:00:00.000Z",
      },
    };

    render(<PublicScanResultView result={result} />);
    expect(screen.getByRole("heading", { name: "Early arrival recorded" })).toBeTruthy();
    expect(screen.getByText(/No additional scan is required/i)).toBeTruthy();
  });

  it("renders Previous Shift Recovered + Today's Clock-In explanation when staleRecovered is set", () => {
    const result: PublicScanResult = {
      ok: true,
      outcome: "success",
      reasonCode: "clock_in",
      severity: "warning",
      title: "Today’s clock-in recorded",
      message: "Yesterday closed provisionally; today started.",
      attendance: {
        ...baseAttendance,
        staleRecovered: true,
        staleShiftDate: "2026-12-09",
      },
    };

    render(<PublicScanResultView result={result} />);
    expect(screen.getByRole("heading", { name: "Today’s clock-in recorded" })).toBeTruthy();
    expect(screen.getByText(/Yesterday’s open attendance was provisionally closed/i)).toBeTruthy();
  });

  it("renders Already Clocked In mid-shift verification with explicit intentional early departure confirmation", () => {
    const onIntentionalEarlyDeparture = vi.fn();
    const result: PublicScanResult = {
      ok: true,
      outcome: "noop",
      reasonCode: "already_checked_in",
      severity: "info",
      title: "You are already clocked in",
      message: "No changes were made to your attendance.",
      attendance: baseAttendance,
      midShiftCheck: {
        checkinId: "chk-1",
        checkedInAt: "2026-12-10T02:00:00.000Z",
        scheduledStartAt: "2026-12-10T02:00:00.000Z",
        scheduledEndAt: "2026-12-10T11:00:00.000Z",
        creditedStartAt: "2026-12-10T02:00:00.000Z",
        earliestNormalClockOutAt: "2026-12-10T10:30:00.000Z",
        branchTimezone: "Asia/Manila",
        earlyDepartureAllowed: true,
      },
    };

    render(
      <PublicScanResultView
        result={result}
        onIntentionalEarlyDeparture={onIntentionalEarlyDeparture}
      />
    );

    expect(screen.getByRole("heading", { name: "You are already clocked in" })).toBeTruthy();
    expect(screen.getByText(/No changes were made to your attendance/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Need to leave early/i }));
    fireEvent.change(screen.getByLabelText(/Reason for early departure/i), {
      target: { value: "Family emergency" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Confirm early clock-out/i }));
    expect(onIntentionalEarlyDeparture).toHaveBeenCalledWith("Family emergency", false, "chk-1");
  });
});
