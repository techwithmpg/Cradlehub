// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  prefetch: vi.fn(),
  pathname: "/staff/driver",
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: mocks.push, prefetch: mocks.prefetch }),
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/features/staff-pwa/safe-memory", () => ({
  StaffSnapshotRecorder: () => null,
}));
vi.mock("@/components/features/staff-pwa/driver/driver-trip-alerts", () => ({
  DriverTripAlerts: () => null,
}));
vi.mock("@/components/features/staff-portal/staff-attendance-clock-out", () => ({
  StaffAttendanceClockOut: () => null,
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    throw new Error("no browser supabase env in unit test");
  },
}));
vi.mock("@vis.gl/react-google-maps", () => ({
  APIProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Map: ({ children }: { children: React.ReactNode }) => <div data-testid="driver-map">{children}</div>,
  Marker: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

import { DriverNativeHome } from "@/components/features/staff-pwa/driver/driver-native-home";
import { DriverJourneyTasks } from "@/components/features/staff-pwa/driver/driver-journey-tasks";
import { DriverDispatchWakeListener } from "@/components/features/staff-pwa/driver/driver-dispatch-wake-listener";
import { MobileRetainedTabHost } from "@/components/features/mobile-shell/mobile-retained-tab-host";
import type { DriverJourney } from "@/lib/driver/journey";
import type { StaffAttendanceData } from "@/lib/staff-portal/attendance";

const BOOKING_ID = "11111111-1111-4111-8111-111111111101";
const DRIVER_GC = "ad12f1f0-2b8c-4689-a9ca-10b3a2d917ed";
const DRIVER_OTHER = "35614315-6688-4599-b234-60071945333e";

const staff = {
  id: DRIVER_GC,
  full_name: "Grovy Crypto",
  nickname: "GC",
  system_role: "driver",
  staff_type: "driver",
  branch_id: "c1000000-0000-4000-8000-000000000001",
  tier: null,
};

function makeJourney(overrides: Partial<DriverJourney> = {}): DriverJourney {
  return {
    bookingId: BOOKING_ID,
    revision: 1,
    stage: "pickup_pending",
    leg: "pickup",
    destination: { lat: 10.6765, lng: 122.9509, label: "Main Spa" },
    observedAt: "2026-12-14T01:16:07Z",
    therapistName: "Ana",
    customerName: "Guest One",
    branchName: "Main Spa",
    bookingDate: "2026-12-14",
    startTime: "14:00:00",
    endTime: "15:00:00",
    pickupLabel: "Main Spa",
    customerAddress: "Bacolod City",
    deliveryDriverId: DRIVER_GC,
    collectionDriverId: DRIVER_GC,
    activeDriverId: DRIVER_GC,
    viewerDriverId: DRIVER_GC,
    ...overrides,
  };
}

function makeAttendance(
  clockState: StaffAttendanceData["currentClockState"]
): StaffAttendanceData {
  return {
    staffId: DRIVER_GC,
    staffName: "Grovy Crypto",
    today: "2026-12-14",
    scheduleLabel: "2:00 PM – 10:00 PM",
    scheduleState: "scheduled",
    currentClockState: clockState,
    currentRecord: null,
    todayState: {
      businessDate: "2026-12-14",
    } as StaffAttendanceData["todayState"],
    history: [],
    issues: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pathname = "/staff/driver";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Driver pre-shift queue, event-driven sync, and automatic GPS", () => {
  it("displays pre-shift assigned trips immediately without GPS and explains shift clock-in gate", () => {
    render(
      <DriverNativeHome
        staff={staff}
        items={[]}
        businessDate="2026-12-14"
        attendanceData={makeAttendance("not_clocked_in")}
        shiftSummary={{
          status: "resolved",
          label: "2:00 PM – 10:00 PM",
          startTime: "14:00:00",
          endTime: "22:00:00",
        }}
        journeys={[makeJourney()]}
      />
    );

    expect(screen.getByText("Queued · Awaiting shift")).toBeTruthy();
    expect(screen.getByText("Collect therapist at branch")).toBeTruthy();
    expect(screen.getByText(/Shift: 2:00 PM – 10:00 PM/)).toBeTruthy();
    expect(
      screen.getByText(/Clock in for your shift via attendance scan before starting navigation/i)
    ).toBeTruthy();
    const startBtn = screen.getByRole("button", { name: /Start navigation/i }) as HTMLButtonElement;
    expect(startBtn.disabled).toBe(true);
    expect(screen.getByRole("link", { name: /View route/i }).getAttribute("href")).toContain(
      `/staff/driver/map?bookingId=${BOOKING_ID}`
    );
  });

  it("blocks premature start on future-date trips and split collection trips owned by delivery driver", () => {
    render(
      <DriverJourneyTasks
        businessDate="2026-12-14"
        isClockedIn={true}
        journeys={[
          makeJourney({
            bookingId: "22222222-2222-4222-8222-222222222202",
            bookingDate: "2026-12-15",
          }),
          makeJourney({
            bookingId: "33333333-3333-4333-8333-333333333303",
            stage: "delivery_pending",
            leg: "delivery",
            deliveryDriverId: DRIVER_OTHER,
            activeDriverId: DRIVER_OTHER,
            collectionDriverId: DRIVER_GC,
            viewerDriverId: DRIVER_GC,
          }),
        ]}
      />
    );

    expect(screen.getByText("Scheduled · 2026-12-15")).toBeTruthy();
    expect(screen.getByText("Queued · Collection later")).toBeTruthy();
    expect(
      screen.getByText(/Assigned for therapist collection once service delivery is complete/i)
    ).toBeTruthy();
  });

  it("executes one-action Start navigation and starts automatic GPS sharing without duplicate watchers", async () => {
    const startedJourney = makeJourney({
      revision: 2,
      stage: "pickup_enroute",
      leg: "pickup",
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, journey: startedJourney }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = render(
      <DriverJourneyTasks
        journeys={[makeJourney()]}
        businessDate="2026-12-14"
        isClockedIn={true}
      />
    );

    expect(screen.getByText("Ready to start")).toBeTruthy();
    const startBtn = screen.getByRole("button", { name: /Start navigation/i });
    await act(async () => {
      fireEvent.click(startBtn);
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/staff/driver/journeys");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      bookingId: BOOKING_ID,
      expectedRevision: 1,
      action: "start",
    });
    expect(mocks.push).toHaveBeenCalledWith(`/staff/driver/map?bookingId=${BOOKING_ID}`);
    unmount();

    const clearWatch = vi.fn();
    let capturedSuccess: ((pos: GeolocationPosition) => void) | null = null;
    const watchPosition = vi.fn((success: (pos: GeolocationPosition) => void) => {
      capturedSuccess = success;
      return 91;
    });
    vi.stubGlobal("navigator", {
      ...window.navigator,
      userAgent: "Mozilla/5.0 Chrome/131.0",
      geolocation: {
        watchPosition,
        clearWatch,
        getCurrentPosition: vi.fn(),
      },
    });

    const gpsFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, journey: startedJourney }),
    });
    vi.stubGlobal("fetch", gpsFetch);

    const navPane = render(
      <DriverJourneyTasks
        journeys={[startedJourney]}
        navigationPane
        businessDate="2026-12-14"
        isClockedIn={true}
      />
    );

    expect(watchPosition).toHaveBeenCalledTimes(1);
    await act(async () => {
      capturedSuccess?.({
        coords: {
          latitude: 10.677,
          longitude: 122.952,
          accuracy: 12,
        } as GeolocationCoordinates,
        timestamp: Date.now(),
      } as GeolocationPosition);
    });

    await waitFor(() => expect(gpsFetch).toHaveBeenCalledOnce());
    expect(JSON.parse(String(gpsFetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      bookingId: BOOKING_ID,
      expectedRevision: 2,
      action: "location",
      point: {
        lat: 10.677,
        lng: 122.952,
        accuracyMeters: 12,
      },
    });
    await waitFor(() => expect(screen.getByText("GPS sharing active")).toBeTruthy());
    navPane.unmount();
    expect(clearWatch).toHaveBeenCalledWith(91);
  });

  it("preserves native Android GPS ownership when running inside CradleHubDriverAndroid", () => {
    const watchPosition = vi.fn();
    vi.stubGlobal("navigator", {
      ...window.navigator,
      userAgent: "Mozilla/5.0 CradleHubDriverAndroid/2.0",
      geolocation: {
        watchPosition,
        clearWatch: vi.fn(),
        getCurrentPosition: vi.fn(),
      },
    });

    render(
      <DriverJourneyTasks
        journeys={[
          makeJourney({
            revision: 2,
            stage: "delivery_enroute",
            leg: "delivery",
          }),
        ]}
        navigationPane
        businessDate="2026-12-14"
        isClockedIn={true}
      />
    );

    expect(watchPosition).not.toHaveBeenCalled();
  });

  it("refreshes the driver queue on Service Worker, visibility, and online events without polling or forced redirects", () => {
    const intervalSpy = vi.spyOn(window, "setInterval");
    let swListener: ((e: MessageEvent) => void) | null = null;
    vi.stubGlobal("navigator", {
      ...window.navigator,
      serviceWorker: {
        addEventListener: (_type: string, fn: (e: MessageEvent) => void) => {
          swListener = fn;
        },
        removeEventListener: vi.fn(),
      },
    });

    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    render(<DriverDispatchWakeListener staffId={DRIVER_GC} />);

    expect(intervalSpy).not.toHaveBeenCalled();

    act(() => {
      swListener?.({
        data: {
          type: "CRADLEHUB_DRIVER_DISPATCH_WAKE",
          actionHref: `/staff/driver/map?bookingId=${BOOKING_ID}`,
        },
      } as MessageEvent);
    });

    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.push).not.toHaveBeenCalled();
    expect(
      dispatchSpy.mock.calls.some(
        ([ev]) => ev instanceof Event && ev.type === "CRADLEHUB_DRIVER_DISPATCH_UPDATE"
      )
    ).toBe(true);
  });

  it("reconciles driver queue on visibilitychange and online events after coalescing window", () => {
    vi.useFakeTimers();
    try {
      render(<DriverDispatchWakeListener staffId={DRIVER_GC} />);

      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      act(() => {
        vi.advanceTimersByTime(850);
      });
      expect(mocks.refresh).toHaveBeenCalledTimes(1);

      act(() => {
        window.dispatchEvent(new Event("online"));
      });
      act(() => {
        vi.advanceTimersByTime(850);
      });
      expect(mocks.refresh).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("evicts inactive retained driver tabs on CRADLEHUB_DRIVER_DISPATCH_UPDATE", () => {
    mocks.pathname = "/staff/driver";
    const { rerender } = render(
      <MobileRetainedTabHost branchId="branch-1" identity={DRIVER_GC}>
        <div data-testid="tab-view">Today v1</div>
      </MobileRetainedTabHost>
    );

    mocks.pathname = "/staff/driver/trips";
    rerender(
      <MobileRetainedTabHost branchId="branch-1" identity={DRIVER_GC}>
        <div data-testid="tab-view">Trips v1</div>
      </MobileRetainedTabHost>
    );
    expect(screen.getByText("Today v1")).toBeTruthy();
    expect(screen.getByText("Trips v1")).toBeTruthy();

    act(() => {
      window.dispatchEvent(new Event("CRADLEHUB_DRIVER_DISPATCH_UPDATE"));
    });

    expect(mocks.refresh).toHaveBeenCalled();
    expect(screen.queryByText("Today v1")).toBeNull();
    expect(screen.getByText("Trips v1")).toBeTruthy();
  });
});
