import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getUser: vi.fn(),
  signOut: vi.fn(),
  resolveSuperAdminContext: vi.fn(),
  logBusinessEvent: vi.fn(),
  logError: vi.fn(),
  staffMaybeSingle: vi.fn(),
  onboardingMaybeSingle: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));

vi.mock("@/lib/auth/super-admin", () => ({
  resolveSuperAdminContext: mocks.resolveSuperAdminContext,
}));

vi.mock("@/lib/logger", () => ({
  logBusinessEvent: mocks.logBusinessEvent,
  logError: mocks.logError,
}));

import { resolveAuthenticatedStaffLogin } from "@/lib/auth/google-staff-access";

function buildSupabaseMock() {
  return {
    auth: {
      getUser: mocks.getUser,
      signOut: mocks.signOut,
    },
    from: vi.fn((table: string) => {
      if (table === "staff") {
        const query = {
          select: vi.fn(),
          eq: vi.fn(),
          maybeSingle: mocks.staffMaybeSingle,
        };
        query.select.mockReturnValue(query);
        query.eq.mockReturnValue(query);
        return query;
      }
      const query = {
        select: vi.fn(),
        eq: vi.fn(),
        order: vi.fn(),
        limit: vi.fn(),
        maybeSingle: mocks.onboardingMaybeSingle,
      };
      query.select.mockReturnValue(query);
      query.eq.mockReturnValue(query);
      query.order.mockReturnValue(query);
      query.limit.mockReturnValue(query);
      return query;
    }),
  };
}

beforeEach(() => {
  mocks.resolveSuperAdminContext.mockResolvedValue(null);
  mocks.signOut.mockResolvedValue({ error: null });
  mocks.onboardingMaybeSingle.mockResolvedValue({ data: null, error: null });
  mocks.createClient.mockResolvedValue(buildSupabaseMock());
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("resolveAuthenticatedStaffLogin", () => {
  it("preserves existing active CRM staff identity and authorized returnTo", async () => {
    mocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: "auth-1",
          email: "crm@cradle.test",
          email_confirmed_at: "2026-01-01T00:00:00Z",
          app_metadata: { providers: ["email", "google"] },
        },
      },
      error: null,
    });
    mocks.staffMaybeSingle.mockResolvedValue({
      data: {
        id: "staff-crm-1",
        full_name: "CRM Lead",
        is_active: true,
        archived_at: null,
        merged_into_staff_id: null,
        system_role: "crm",
        staff_type: "csr",
        branch_id: "branch-1",
        branches: { name: "SM City" },
      },
      error: null,
    });

    const result = await resolveAuthenticatedStaffLogin({
      staffPwa: false,
      returnTo: "/crm/bookings",
      requireVerifiedEmail: true,
      authProvider: "google",
    });

    expect(result).toEqual({
      ok: true,
      redirectTo: "/crm/bookings",
      staffId: "staff-crm-1",
    });
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("ignores unauthorized returnTo paths outside the staff member's workspace role", async () => {
    mocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: "auth-driver",
          email: "driver@cradle.test",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    mocks.staffMaybeSingle.mockResolvedValue({
      data: {
        id: "staff-driver-1",
        full_name: "Driver One",
        is_active: true,
        archived_at: null,
        merged_into_staff_id: null,
        system_role: "driver",
        staff_type: "driver",
        branch_id: "branch-1",
        branches: { name: "SM City" },
      },
      error: null,
    });

    const result = await resolveAuthenticatedStaffLogin({
      staffPwa: true,
      returnTo: "/owner/staff",
      requireVerifiedEmail: true,
      authProvider: "google",
    });

    expect(result).toEqual({
      ok: true,
      redirectTo: "/staff/",
      staffId: "staff-driver-1",
    });
  });

  it.each([
    { label: "inactive", patch: { is_active: false } },
    { label: "archived", patch: { archived_at: "2026-08-01T00:00:00Z" } },
    { label: "merged", patch: { merged_into_staff_id: "staff-primary" } },
  ])("blocks $label staff accounts from logging in with Google and signs them out", async ({ patch }) => {
    mocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: "auth-inactive",
          email: "former@cradle.test",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    mocks.staffMaybeSingle.mockResolvedValue({
      data: {
        id: "staff-old",
        full_name: "Former Staff",
        is_active: true,
        archived_at: null,
        merged_into_staff_id: null,
        system_role: "crm",
        staff_type: "csr",
        branch_id: "branch-1",
        branches: null,
        ...patch,
      },
      error: null,
    });

    const result = await resolveAuthenticatedStaffLogin({
      requireVerifiedEmail: true,
      authProvider: "google",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("staff_inactive");
    }
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  it("blocks unauthorized or mismatched Google accounts without creating a staff record", async () => {
    mocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: "auth-outsider",
          email: "outsider@gmail.com",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    mocks.staffMaybeSingle.mockResolvedValue({ data: null, error: null });
    mocks.onboardingMaybeSingle.mockResolvedValue({ data: null, error: null });

    const result = await resolveAuthenticatedStaffLogin({
      requireVerifiedEmail: true,
      authProvider: "google",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("staff_unlinked");
    }
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  it("blocks unverified Google email users", async () => {
    mocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: "auth-unverified",
          email: "unverified@gmail.com",
          email_confirmed_at: null,
          confirmed_at: null,
          app_metadata: {},
        },
      },
      error: null,
    });

    const result = await resolveAuthenticatedStaffLogin({
      requireVerifiedEmail: true,
      authProvider: "google",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("google_unverified");
    }
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });
});
