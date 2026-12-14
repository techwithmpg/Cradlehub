// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { describeIntakeAdvisory, PendingIntakeAdvisory } from "@/components/features/bookings/pending-intake-advisory";
import type { PendingBookingRequest } from "@/lib/bookings/pending-request-contract";

const request: PendingBookingRequest = {
  id: "11111111-1111-4111-8111-111111111111",
  branchId: "22222222-2222-4222-8222-222222222222",
  revision: 1,
  status: "pending",
  dependencies: ["arrangement"],
  updatedAt: "2026-12-14T00:00:00Z",
  confirmedOrderId: null,
  input: {
    branchId: "22222222-2222-4222-8222-222222222222",
    fullName: "Synthetic Customer",
    serviceIds: ["33333333-3333-4333-8333-333333333333"],
    date: "2026-12-14",
    startTime: "10:00:00",
    type: "walkin",
    crmBookingMode: "walkin",
  },
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("received client arrangement advisories", () => {
  it("shows actual staff/room conflicts rather than treating a request as confirmed", () => {
    expect(describeIntakeAdvisory({ available: false, message: "Therapist busy" }, "in_spa")).toBe("Therapist busy");
    expect(describeIntakeAdvisory({ available: true, roomSummary: null }, "in_spa")).toContain("Room availability could not be verified");
    expect(describeIntakeAdvisory({ available: true }, "home_service")).toContain("Driver and transport");
  });
  it("checks the newest request once in the background without sending customer identity", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      available: false, message: "All qualified therapists are occupied",
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<PendingIntakeAdvisory request={request} automatic />);
    await act(async () => { await vi.advanceTimersByTimeAsync(501); });
    expect(screen.getByRole("status").textContent).toContain("All qualified therapists are occupied");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(sent).toMatchObject({ advisoryOnly: true, branchId: request.branchId });
    expect(sent).not.toHaveProperty("fullName");
    rerender(<PendingIntakeAdvisory request={{ ...request }} automatic />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("does not automatically evaluate the backlog", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<PendingIntakeAdvisory request={request} automatic={false} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Check arrangements" })).toBeTruthy();
  });
  it("keeps saved intake visible when the read-only check fails", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    render(<PendingIntakeAdvisory request={request} automatic />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("received client remains saved"));
  });
});
