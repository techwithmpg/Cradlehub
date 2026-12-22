// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  generate: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/app/(dashboard)/crm/attendance/actions", () => ({
  generateDeviceRecoveryLinkAction: mocks.generate,
}));

vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

import { RecoveryLinkDialog } from "@/components/features/attendance/devices/recovery-link-dialog";
import type { AttendanceDeviceRegistryData } from "@/lib/attendance/types";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const registry: AttendanceDeviceRegistryData = {
  branchId: "branch-sm",
  branchName: "Cradle Wellness Living SM",
  canSwitchBranch: false,
  branches: [{ id: "branch-sm", name: "Cradle Wellness Living SM" }],
  entries: [],
  staffOptions: [
    {
      id: "staff-gigi",
      name: "Gigi pabon",
      staffType: "therapist",
      branchId: "branch-sm",
      branchName: "Cradle Wellness Living SM",
    },
    {
      id: "staff-ana",
      name: "Ana Santos",
      staffType: "therapist",
      branchId: "branch-sm",
      branchName: "Cradle Wellness Living SM",
    },
  ],
  activeDevices: [
    {
      id: "dev-gigi-1",
      staffId: "staff-gigi",
      label: "Gigi iPhone",
    },
    {
      id: "dev-ana-1",
      staffId: "staff-ana",
      label: "Ana Android",
    },
  ],
  pendingRecoveryLinks: [],
  registrationRequests: [],
};

describe("RecoveryLinkDialog layout and staff device replacement state", () => {
  it("contains the dialog within max-h-[90dvh] without negative footer overflow and resets previousDeviceId on staff change", async () => {
    mocks.generate.mockResolvedValue({
      success: true,
      data: {
        tokenId: "tok-1",
        recoveryUrl: null,
        expiresAt: "2026-12-22T04:22:00Z",
        staffName: "Ana Santos",
        branchName: "Cradle Wellness Living SM",
        reason: "lost_phone",
        deliveryMethod: "staff_profile",
      },
    });

    const onGenerated = vi.fn();
    render(
      <RecoveryLinkDialog
        open
        onOpenChange={vi.fn()}
        registry={registry}
        entry={null}
        initialStaffId="staff-gigi"
        onGenerated={onGenerated}
      />
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("max-h-[90dvh]");
    expect(dialog.className).toContain("overflow-hidden");
    expect(dialog.className).toContain("p-0");

    const footer = dialog.querySelector('[data-slot="dialog-footer"]');
    expect(footer?.className).toContain("mx-0");
    expect(footer?.className).toContain("mb-0");
    expect(footer?.className).toContain("mt-0");

    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "lost_phone" } });
    expect((screen.getByLabelText("Previous phone to disconnect") as HTMLSelectElement).value).toBe(
      "dev-gigi-1"
    );

    fireEvent.change(screen.getByLabelText("Staff"), { target: { value: "staff-ana" } });
    expect((screen.getByLabelText("Previous phone to disconnect") as HTMLSelectElement).value).toBe(
      "dev-ana-1"
    );

    fireEvent.click(screen.getByRole("button", { name: "Send connection request" }));
    await waitFor(() =>
      expect(mocks.generate).toHaveBeenCalledWith(
        expect.objectContaining({
          staffId: "staff-ana",
          revokePreviousDeviceId: "dev-ana-1",
        })
      )
    );

    const doneFooter = screen.getByRole("dialog").querySelector('[data-slot="dialog-footer"]');
    expect(doneFooter?.className).toContain("mx-0");
    expect(doneFooter?.className).toContain("mb-0");
    expect(doneFooter?.className).toContain("mt-0");
  });
});
