import { describe, expect, it } from "vitest";
import {
  evaluateStaffOperationalProfileReadiness,
  evaluateStaffProfileCompleteness,
} from "@/lib/staff/profile-completeness";

describe("CRM backwards-compatible profile completeness", () => {
  it("keeps legacy CRM evaluation contract intact", () => {
    const res = evaluateStaffProfileCompleteness({
      fullName: "Maria",
      phone: "09171234567",
      staffType: "therapist",
      branchId: "branch-1",
      isActive: true,
      tier: "senior",
      serviceCount: 2,
      scheduleExists: true,
    });
    expect(res.isComplete).toBe(true);
    expect(res.percentComplete).toBe(100);
    expect(res.missingItems).toHaveLength(0);
  });
});

describe("Staff PWA role-aware profile readiness evaluator", () => {
  it("excludes non-applicable clinical fields for drivers without lowering percentage", () => {
    const result = evaluateStaffOperationalProfileReadiness({
      fullName: "Driver One",
      avatarUrl: "https://cdn.example.com/a.jpg",
      phone: "09170000001",
      systemRole: "driver",
      staffType: "driver",
      branchId: "branch-1",
      isActive: true,
      tier: "n/a",
      serviceCount: 0,
      scheduleExists: true,
      hasRegisteredDevice: true,
      notificationPermission: "granted",
      pushSubscribed: true,
      pushConfigured: true,
    });

    expect(result.roleGroup).toBe("driver");
    expect(result.percentComplete).toBe(100);
    expect(result.outstandingCount).toBe(0);
    expect(result.items.find((i) => i.id === "professional_level")?.status).toBe("not_applicable");
    expect(result.items.find((i) => i.id === "service_capabilities")?.status).toBe(
      "not_applicable"
    );
  });

  it("excludes schedule and phone checks for exempt management roles", () => {
    const result = evaluateStaffOperationalProfileReadiness({
      fullName: "Branch Owner",
      avatarUrl: "https://cdn.example.com/o.jpg",
      phone: "09170000002",
      systemRole: "owner",
      staffType: "managerial",
      branchId: "branch-1",
      isActive: true,
      scheduleExists: false,
      hasRegisteredDevice: false,
      notificationPermission: "granted",
      pushSubscribed: true,
      pushConfigured: true,
    });

    expect(result.roleGroup).toBe("exempt_management");
    expect(result.percentComplete).toBe(100);
    expect(result.items.find((i) => i.id === "working_schedule")?.status).toBe("not_applicable");
    expect(result.items.find((i) => i.id === "attendance_phone")?.status).toBe("not_applicable");
  });

  it("requires tier and approved service capabilities for therapists/aestheticians as management-managed", () => {
    const incomplete = evaluateStaffOperationalProfileReadiness({
      fullName: "Jane Therapist",
      avatarUrl: null,
      phone: "09170000003",
      systemRole: "staff",
      staffType: "aesthetician",
      branchId: "branch-1",
      isActive: true,
      tier: null,
      serviceCount: 0,
      scheduleExists: true,
      hasRegisteredDevice: true,
      notificationPermission: "granted",
      pushSubscribed: true,
      pushConfigured: true,
    });

    const tierItem = incomplete.items.find((i) => i.id === "professional_level");
    const svcItem = incomplete.items.find((i) => i.id === "service_capabilities");
    const photoItem = incomplete.items.find((i) => i.id === "avatar_url");

    expect(tierItem?.status).toBe("requires_management");
    expect(tierItem?.managementManaged).toBe(true);
    expect(svcItem?.status).toBe("requires_management");
    expect(photoItem?.status).toBe("incomplete");
    expect(photoItem?.actionHref).toBe("/staff/profile");
    expect(incomplete.percentComplete).toBeLessThan(100);

    const fixedPhoto = evaluateStaffOperationalProfileReadiness({
      fullName: "Jane Therapist",
      avatarUrl: "https://cdn.example.com/j.jpg",
      phone: "09170000003",
      systemRole: "staff",
      staffType: "aesthetician",
      branchId: "branch-1",
      isActive: true,
      tier: null,
      serviceCount: 0,
      scheduleExists: true,
      hasRegisteredDevice: true,
      notificationPermission: "granted",
      pushSubscribed: true,
      pushConfigured: true,
    });
    expect(fixedPhoto.percentComplete).toBeGreaterThan(incomplete.percentComplete);
  });

  it("never classifies unavailable metrics as confirmed missing requirements", () => {
    const result = evaluateStaffOperationalProfileReadiness({
      fullName: "Utility Staff",
      avatarUrl: "https://cdn.example.com/u.jpg",
      phone: "09170000004",
      systemRole: "utility",
      staffType: "utility",
      branchId: "branch-1",
      isActive: true,
      scheduleExists: null,
      hasRegisteredDevice: null,
      notificationPermission: "unavailable",
      pushSubscribed: null,
      pushConfigured: true,
    });

    expect(result.unavailableCount).toBe(4);
    expect(result.outstandingCount).toBe(0);
    expect(result.percentComplete).toBe(100);
    expect(result.items.find((i) => i.id === "working_schedule")?.status).toBe("unavailable");
  });

  it("keeps persistent profile completion at 100% during temporary realtime or notification issues", () => {
    const result = evaluateStaffOperationalProfileReadiness({
      staffId: "stf-1",
      surface: "crm",
      fullName: "Therapist Complete",
      avatarUrl: "https://cdn.example.com/t.jpg",
      phone: "09171234567",
      systemRole: "staff",
      staffType: "therapist",
      branchId: "branch-1",
      isActive: true,
      tier: "mid",
      serviceCount: 3,
      scheduleExists: true,
      hasRegisteredDevice: true,
      deviceStatus: "trusted",
      notificationPermission: "denied",
      pushSubscribed: false,
      pushConfigured: true,
      realtimeStatus: "offline",
    });

    expect(result.percentComplete).toBe(100);
    expect(result.outstandingCount).toBe(0);
    expect(result.operationalOutstandingCount).toBe(2);
    expect(result.operationalReadiness.status).toBe("action_required");
    expect(result.operationalReadiness.realtimeConnectivityStatus).toBe("offline");
  });

  it("treats placeholder contact numbers as missing management-controlled requirement", () => {
    const result = evaluateStaffOperationalProfileReadiness({
      fullName: "Placeholder Phone Staff",
      avatarUrl: "https://cdn.example.com/p.jpg",
      phone: "0000000000",
      systemRole: "crm",
      staffType: "csr",
      branchId: "branch-1",
      isActive: true,
      scheduleExists: true,
      hasRegisteredDevice: true,
    });

    expect(result.percentComplete).toBeLessThan(100);
    expect(result.items.find((i) => i.id === "contact_phone")?.status).toBe("requires_management");
  });
});
