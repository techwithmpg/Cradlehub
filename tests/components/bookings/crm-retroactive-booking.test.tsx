// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createBooking: vi.fn(), fetch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/actions/administrative-booking", () => ({
  getAdministrativeBookingCustomerPrefillAction: vi.fn(),
}));
vi.mock("@/lib/actions/inhouse-booking", () => ({
  createInhouseBookingMultiAction: mocks.createBooking,
}));
vi.mock("@/lib/actions/pending-booking-requests", () => ({
  savePendingBookingRequestAction: vi.fn(async () => ({ ok: true, id: "req-1", revision: 1 })),
}));
vi.mock("@/lib/actions/attendance-queue", () => ({
  getAttendanceQueueSuggestionAction: async () => ({ success: true, suggestion: null }),
}));
vi.mock("@/lib/actions/driver-actions", () => ({
  assignBookingDriverAction: vi.fn(),
}));
vi.mock("@/lib/actions/assignment-recommendations", () => ({
  getProspectiveDriverRecommendationsAction: vi.fn(async () => ({
    success: true,
    data: { drivers: [] },
  })),
}));

import { CrmBookingWorkspace } from "@/components/features/bookings/booking-modal/crm-booking-workspace";

const serviceId = "22222222-2222-4222-8222-222222222222";
const staffId = "33333333-3333-4333-8333-333333333333";

function currentManilaYmdAndPastTime(): { ymd: string; pastTime: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .formatToParts(new Date())
      .map((part) => [part.type, part.value])
  );
  const hour = Number(parts.hour ?? "12");
  const minute = Number(parts.minute ?? "00");
  const pastMinuteTotal = Math.max(0, hour * 60 + minute - 20);
  const pastHour = String(Math.floor(pastMinuteTotal / 60)).padStart(2, "0");
  const pastMin = String(pastMinuteTotal % 60).padStart(2, "0");
  return {
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    pastTime: `${pastHour}:${pastMin}`,
  };
}

beforeEach(() => {
  mocks.createBooking.mockReset().mockResolvedValue({ ok: true, bookingId: "booking-retro-1" });
  mocks.fetch.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === "/api/booking/crm-availability") {
      const payload = JSON.parse(String(init?.body ?? "{}")) as {
        allowPastStartTime?: boolean;
      };
      if (!payload.allowPastStartTime) {
        return {
          ok: true,
          json: async () => ({
            available: false,
            reasonCode: "past_time",
            message: "The selected time has already passed. Choose a future time.",
            availableStaffIds: [],
            providers: [],
            slots: [],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          available: true,
          availableStaffIds: [staffId],
          providers: [
            {
              staffId,
              fullName: "Maria Santos",
              nickname: "Maria",
              checkedIn: true,
              checkedOut: false,
              scheduledForDay: true,
              scheduledAtTime: true,
              availableAtTime: true,
              selectable: true,
              recommended: true,
              scheduleStartTime: "00:00:00",
              scheduleEndTime: "23:59:00",
              serviceEndTime: null,
              operationalStartTime: null,
              operationalEndTime: null,
              overtimeMinutes: 0,
              operationalOvertimeMinutes: 0,
              operationalStartsBeforeShift: false,
              nextAvailableAt: null,
              reasonCode: "checked_in_available",
              statusLabel: "Checked in · Exact time available",
              warning: null,
            },
          ],
          slots: [],
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CRM retroactive already-started booking flow", () => {
  it("opens actual service start time field beside Already started and submits elapsed session", async () => {
    const { ymd, pastTime } = currentManilaYmdAndPastTime();

    render(
      <CrmBookingWorkspace
        branchId="11111111-1111-4111-8111-111111111111"
        branchName="Main Spa"
        initialMode="walkin"
        services={[
          {
            id: serviceId,
            name: "Swedish Massage",
            durationMinutes: 60,
            price: 600,
            durationPolicy: "fixed",
            availableInSpa: true,
            availableHomeService: true,
          },
        ]}
        staff={[{ id: staffId, name: "Maria Santos", serviceIds: [serviceId] }]}
        resources={[]}
        bookingRules={{
          inSpaStartTime: "00:00",
          inSpaEndTime: "23:59",
          homeServiceStartTime: "00:00",
          homeServiceEndTime: "23:59",
          homeServiceEnabled: true,
          maxAdvanceBookingDays: 30,
        }}
        initialDate={ymd}
        initialTime="23:45"
        initialName="Walk In Guest"
        initialPhone="09171234567"
        initialServiceId={serviceId}
        successBehavior="stay"
      />
    );

    const alreadyStartedBtn = screen.getByRole("button", { name: /^Already started$/i });
    expect(screen.queryByLabelText(/Actual service start time/i)).toBeNull();

    fireEvent.click(alreadyStartedBtn);
    expect(alreadyStartedBtn.getAttribute("aria-pressed")).toBe("true");

    const actualStartInput = screen.getByLabelText(/Actual service start time/i) as HTMLInputElement;
    fireEvent.change(actualStartInput, { target: { value: pastTime } });

    await waitFor(() => {
      const availCalls = mocks.fetch.mock.calls.filter(
        ([url]) => url === "/api/booking/crm-availability"
      );
      expect(
        availCalls.some(([, init]) => {
          const parsed = JSON.parse(String((init as RequestInit)?.body ?? "{}"));
          return (
            parsed.allowPastStartTime === true &&
            String(parsed.time ?? "").startsWith(pastTime)
          );
        })
      ).toBe(true);
    });

    const submitButton = screen.getByRole("button", { name: /confirm booking/i });
    await waitFor(() => expect((submitButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(submitButton);

    await waitFor(() => expect(mocks.createBooking).toHaveBeenCalledTimes(1));
    expect(mocks.createBooking.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        date: ymd,
        startTime: `${pastTime}:00`,
        allowPastStartTime: true,
      })
    );
  });

  it("shows one-click opt-in on past-time warning and submits allowPastStartTime=true", async () => {
    const { ymd, pastTime } = currentManilaYmdAndPastTime();

    render(
      <CrmBookingWorkspace
        branchId="11111111-1111-4111-8111-111111111111"
        branchName="Main Spa"
        initialMode="walkin"
        services={[
          {
            id: serviceId,
            name: "Swedish Massage",
            durationMinutes: 60,
            price: 600,
            durationPolicy: "fixed",
            availableInSpa: true,
            availableHomeService: true,
          },
        ]}
        staff={[{ id: staffId, name: "Maria Santos", serviceIds: [serviceId] }]}
        resources={[]}
        bookingRules={{
          inSpaStartTime: "00:00",
          inSpaEndTime: "23:59",
          homeServiceStartTime: "00:00",
          homeServiceEndTime: "23:59",
          homeServiceEnabled: true,
          maxAdvanceBookingDays: 30,
        }}
        initialDate={ymd}
        initialTime={pastTime}
        initialName="Walk In Guest"
        initialPhone="09171234567"
        initialServiceId={serviceId}
        successBehavior="stay"
      />
    );

    const logPastBtn = await screen.findByRole("button", { name: /Log as already started/i });
    fireEvent.click(logPastBtn);

    const alreadyStartedBtn = screen.getByRole("button", { name: /^Already started$/i });
    expect(alreadyStartedBtn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText(/Actual service start time/i)).toBeTruthy();

    await waitFor(() => {
      const availCalls = mocks.fetch.mock.calls.filter(
        ([url]) => url === "/api/booking/crm-availability"
      );
      expect(
        availCalls.some(([, init]) => {
          const parsed = JSON.parse(String((init as RequestInit)?.body ?? "{}"));
          return parsed.allowPastStartTime === true;
        })
      ).toBe(true);
    });

    const submitButton = screen.getByRole("button", { name: /confirm booking/i });
    await waitFor(() => expect((submitButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(submitButton);

    await waitFor(() => expect(mocks.createBooking).toHaveBeenCalledTimes(1));
    expect(mocks.createBooking.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        date: ymd,
        allowPastStartTime: true,
      })
    );
  });

  it("does not block Already started booking save before submission when therapist/slot check warns unavailable", async () => {
    const { ymd, pastTime } = currentManilaYmdAndPastTime();
    mocks.fetch.mockImplementation(async (url: string) => {
      if (url === "/api/booking/crm-availability") {
        return {
          ok: true,
          json: async () => ({
            available: false,
            reasonCode: "no_schedule_for_time",
            message: "Therapist not scheduled at this exact time.",
            availableStaffIds: [],
            providers: [
              {
                staffId,
                fullName: "Maria Santos",
                nickname: "Maria",
                checkedIn: false,
                checkedOut: false,
                scheduledForDay: false,
                scheduledAtTime: false,
                availableAtTime: false,
                selectable: false,
                recommended: false,
                scheduleStartTime: null,
                scheduleEndTime: null,
                serviceEndTime: null,
                operationalStartTime: null,
                operationalEndTime: null,
                overtimeMinutes: 0,
                operationalOvertimeMinutes: 0,
                operationalStartsBeforeShift: false,
                nextAvailableAt: null,
                reasonCode: "not_scheduled_at_start",
                statusLabel: "Not scheduled at start",
                warning: null,
              },
            ],
            slots: [],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    });

    render(
      <CrmBookingWorkspace
        branchId="11111111-1111-4111-8111-111111111111"
        branchName="Main Spa"
        initialMode="walkin"
        services={[
          {
            id: serviceId,
            name: "Swedish Massage",
            durationMinutes: 60,
            price: 600,
            durationPolicy: "fixed",
            availableInSpa: true,
            availableHomeService: true,
          },
        ]}
        staff={[{ id: staffId, name: "Maria Santos", serviceIds: [serviceId] }]}
        resources={[]}
        bookingRules={{
          inSpaStartTime: "00:00",
          inSpaEndTime: "23:59",
          homeServiceStartTime: "00:00",
          homeServiceEndTime: "23:59",
          homeServiceEnabled: true,
          maxAdvanceBookingDays: 30,
        }}
        initialDate={ymd}
        initialTime="23:45"
        initialName="Walk In Guest"
        initialPhone="09171234567"
        initialServiceId={serviceId}
        successBehavior="stay"
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^Already started$/i }));
    const actualStartInput = screen.getByLabelText(/Actual service start time/i) as HTMLInputElement;
    fireEvent.change(actualStartInput, { target: { value: pastTime } });

    const therapistSelect = screen.getByLabelText(/Guest 1 therapist/i) as HTMLSelectElement;
    await waitFor(() => {
      const option = Array.from(therapistSelect.options).find((opt) => opt.value === staffId);
      expect(option).toBeTruthy();
      expect(option?.disabled).toBe(false);
    });
    fireEvent.change(therapistSelect, { target: { value: staffId } });

    const submitButton = screen.getByRole("button", { name: /confirm booking/i });
    fireEvent.click(submitButton);

    await waitFor(() => expect(mocks.createBooking).toHaveBeenCalledTimes(1));
    expect(mocks.createBooking.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        date: ymd,
        startTime: `${pastTime}:00`,
        staffId,
        allowPastStartTime: true,
      })
    );
  });
});
