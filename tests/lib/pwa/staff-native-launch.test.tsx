// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  StaffSafeMemoryProvider,
  useStaffSafeMemory,
} from "@/components/features/staff-pwa/safe-memory";
import { getStaffPwaLaunchDestination } from "@/lib/auth/staff-pwa-launch";
import { staffPwaAttendanceHref } from "@/lib/staff-pwa/attendance-href";
import type { WorkspaceAccess } from "@/lib/auth/workspace-access";
import { NextRequest, NextResponse } from "next/server";
import { proxy } from "@/proxy";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const updateSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/middleware", () => ({
  isSupabaseConfigured: () => true,
  updateSession,
}));

const workspace = (key: WorkspaceAccess["key"]): WorkspaceAccess => ({
  key,
  label: key,
  description: "",
  href: `/${key}`,
  priority: 1,
});

function CacheProbe() {
  const cache = useStaffSafeMemory();
  const count = cache?.read("today")?.counts[0]?.value;
  return (
    <>
      <output data-testid="count">{count ?? "empty"}</output>
      <button
        onClick={() =>
          cache?.write({
            screen: "today",
            label: "Today",
            counts: [{ label: "Bookings", value: 2 }],
          })
        }
      >
        Record
      </button>
    </>
  );
}

describe("Staff native launch and safe memory", () => {
  it("keeps the manifest entry URL in scope and preserves ordinary slashless routes", async () => {
    const staff = await proxy(new NextRequest("https://local.example.invalid/staff?from=icon"));
    expect(staff.status).toBe(308);
    expect(staff.headers.get("location")).toBe("https://local.example.invalid/staff/?from=icon");
    const ordinary = await proxy(new NextRequest("https://local.example.invalid/login/"));
    expect(ordinary.status).toBe(308);
    expect(ordinary.headers.get("location")).toBe("https://local.example.invalid/login");
  });

  it("does not contact auth to read the sign-in screen or the install assets", async () => {
    updateSession.mockClear();
    const entry = "https://local.example.invalid";
    const headers = {
      cookie: "sb-local-auth-token=stale-session",
      "x-cradle-verified-user-id": "untrusted",
      "x-cradle-verified-staff-json": "untrusted",
    };
    for (const path of ["/login", "/staff/login", "/manifest-staff.webmanifest", "/staff-sw.js", "/cradlehub-push-sw.js", "/sw.js"]) {
      const response = await proxy(new NextRequest(entry + path, { headers }));
      expect(response.status).toBe(200);
      expect(response.headers.get("x-middleware-override-headers")).not.toContain("x-cradle-verified");
    }
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("still contacts auth for sign-in actions and protected workspace reads", async () => {
    updateSession.mockClear();
    updateSession.mockResolvedValue({ supabaseResponse: NextResponse.next(), user: null, supabase: null });
    const entry = "https://local.example.invalid";
    await proxy(new NextRequest(entry + "/staff/login", {
      method: "POST",
      headers: { "next-action": "test-action" },
    }));
    const workspace = await proxy(new NextRequest(entry + "/staff/"));
    expect(updateSession).toHaveBeenCalledTimes(2);
    expect(workspace.headers.get("location")).toBe(entry + "/staff/login");
  });

  it("uses the Staff scope only when the verified operational group has its workspace", () => {
    expect(getStaffPwaLaunchDestination([workspace("staff_portal")], "provider")).toBe("/staff/");
    expect(getStaffPwaLaunchDestination([workspace("staff_portal")], "crm_general")).toBe(
      "/staff/"
    );
    expect(getStaffPwaLaunchDestination([workspace("driver")], "driver")).toBe("/staff/");
    expect(getStaffPwaLaunchDestination([workspace("utility")], "utility")).toBe("/staff/");
    expect(getStaffPwaLaunchDestination([workspace("owner")], null)).toBeNull();
    expect(getStaffPwaLaunchDestination([workspace("owner")], "provider")).toBeNull();
  });

  it("keeps supported Provider attendance links inside the installed scope", () => {
    expect(staffPwaAttendanceHref("/staff-portal/profile#attendance-phone")).toBe(
      "/staff/profile#attendance-phone"
    );
    expect(staffPwaAttendanceHref("/staff-portal/schedule")).toBe("/staff/schedule");
    expect(staffPwaAttendanceHref("/staff-portal/attendance")).toBe("/staff/attendance");
    expect(staffPwaAttendanceHref("/staff-portal/unknown")).toBe("/staff-portal/unknown");
  });

  it("does not show a prior identity's summary after staff or branch changes", () => {
    const view = render(
      <StaffSafeMemoryProvider identity="user-a:staff-a:therapist:branch-a">
        <CacheProbe />
      </StaffSafeMemoryProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    expect(screen.getByTestId("count").textContent).toBe("2");
    view.rerender(
      <StaffSafeMemoryProvider identity="user-b:staff-b:therapist:branch-b">
        <CacheProbe />
      </StaffSafeMemoryProvider>
    );
    expect(screen.getByTestId("count").textContent).toBe("empty");
  });
});
