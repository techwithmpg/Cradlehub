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

import {
  decodeRoomBedValue,
  encodeRoomBedValue,
  isVipRoomName,
  supportsPerBedSelection,
} from "@/lib/bookings/booking-room-beds";
import { CrmBookingWorkspace } from "@/components/features/bookings/booking-modal/crm-booking-workspace";

const serviceId = "22222222-2222-4222-8222-222222222222";
const staffId = "33333333-3333-4333-8333-333333333333";
const calmanteId = "44444444-4444-4444-8444-444444444444";
const calmanteBed1 = "55555555-5555-4555-8555-555555555551";
const calmanteBed2 = "55555555-5555-4555-8555-555555555552";
const vipDoorknobId = "66666666-6666-4666-8666-666666666666";
const vipBed1 = "77777777-7777-4777-8777-777777777771";
const vipBed2 = "77777777-7777-4777-8777-777777777772";

beforeEach(() => {
  mocks.createBooking.mockReset().mockResolvedValue({ ok: true, bookingId: "booking-bed-1" });
  mocks.fetch.mockReset().mockImplementation(async (url: string) => {
    if (url === "/api/booking/crm-availability") {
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
              scheduleStartTime: "08:00:00",
              scheduleEndTime: "22:00:00",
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

describe("Room & precise bed dropdown selection (except VIP)", () => {
  it("treats VIP rooms as whole-room only while exposing multi-bed options for shared rooms", () => {
    expect(isVipRoomName("VIP DOORKNOB")).toBe(true);
    expect(isVipRoomName("VIP FLIP")).toBe(true);
    expect(isVipRoomName("CALMANTE 1")).toBe(false);

    expect(
      supportsPerBedSelection({
        name: "VIP DOORKNOB",
        capacity: 3,
        beds: [
          { id: vipBed1, bedNumber: 1 },
          { id: vipBed2, bedNumber: 2 },
        ],
      })
    ).toBe(false);

    expect(
      supportsPerBedSelection({
        name: "CALMANTE 1",
        capacity: 2,
        beds: [
          { id: calmanteBed1, bedNumber: 1 },
          { id: calmanteBed2, bedNumber: 2 },
        ],
      })
    ).toBe(true);

    expect(decodeRoomBedValue(encodeRoomBedValue(calmanteId, calmanteBed2))).toEqual({
      resourceId: calmanteId,
      resourceBedId: calmanteBed2,
    });
  });

  it("exposes per-bed choices for non-VIP rooms, keeps VIP whole-room only, and submits resourceBedId", async () => {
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
        resources={[
          {
            id: calmanteId,
            name: "CALMANTE 1",
            type: "room",
            capacity: 2,
            beds: [
              { id: calmanteBed1, bedNumber: 1 },
              { id: calmanteBed2, bedNumber: 2 },
            ],
          },
          {
            id: vipDoorknobId,
            name: "VIP DOORKNOB",
            type: "room",
            capacity: 3,
            beds: [
              { id: vipBed1, bedNumber: 1 },
              { id: vipBed2, bedNumber: 2 },
            ],
          },
        ]}
        bookingRules={{
          inSpaStartTime: "00:00",
          inSpaEndTime: "23:59",
          homeServiceStartTime: "00:00",
          homeServiceEndTime: "23:59",
          homeServiceEnabled: true,
          maxAdvanceBookingDays: 30,
        }}
        initialDate="2099-12-21"
        initialTime="14:00"
        initialName="Bed Picker Guest"
        initialPhone="09171234567"
        initialServiceId={serviceId}
        successBehavior="stay"
      />
    );

    const roomSelect = screen.getByLabelText(/^Room$/i) as HTMLSelectElement;
    const optionTexts = Array.from(roomSelect.options).map((o) => o.textContent);

    expect(optionTexts).toContain("CALMANTE 1 (Auto bed)");
    expect(optionTexts).toContain("CALMANTE 1 · Bed 1");
    expect(optionTexts).toContain("CALMANTE 1 · Bed 2");
    expect(optionTexts).toContain("VIP DOORKNOB");
    expect(optionTexts.some((text) => text?.includes("VIP DOORKNOB · Bed"))).toBe(false);

    fireEvent.change(roomSelect, { target: { value: encodeRoomBedValue(calmanteId, calmanteBed2) } });
    expect(screen.getByText("CALMANTE 1 · Bed 2", { selector: "dd" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /confirm booking/i }));
    await waitFor(() => expect(mocks.createBooking).toHaveBeenCalledTimes(1));
    expect(mocks.createBooking.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        resourceId: calmanteId,
        resourceBedId: calmanteBed2,
      })
    );
  });
});
