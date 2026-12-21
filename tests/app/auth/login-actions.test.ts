import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getUserWorkspaceAccess: vi.fn(),
  getWorkspaceSwitchDestination: vi.fn(),
  resolveStaffPwaOperationalGroup: vi.fn(),
  logError: vi.fn(),
  redirect: vi.fn(),
  signInWithPassword: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));

vi.mock("@/lib/auth/get-user-workspace-access", () => ({
  getUserWorkspaceAccess: mocks.getUserWorkspaceAccess,
}));

vi.mock("@/lib/auth/workspace-access", () => ({
  getWorkspaceSwitchDestination: mocks.getWorkspaceSwitchDestination,
  resolveStaffPwaOperationalGroup: mocks.resolveStaffPwaOperationalGroup,
}));

vi.mock("@/lib/logger", () => ({
  logError: mocks.logError,
}));

import { completeGoogleLoginAction, loginAction } from "@/app/(auth)/login/actions";
import { LOGIN_FAILURE_MESSAGE } from "@/app/(auth)/login/messages";

function loginFormData() {
  const formData = new FormData();
  formData.set("email", "staff@example.com");
  formData.set("password", "wrong-password");
  return formData;
}

beforeEach(() => {
  mocks.signInWithPassword.mockResolvedValue({ data: { user: null }, error: new Error("invalid") });
  mocks.createClient.mockResolvedValue({
    auth: {
      signInWithPassword: mocks.signInWithPassword,
      getUser: vi.fn(),
    },
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("loginAction", () => {
  it("returns the generic reset-guided error on auth failure", async () => {
    const result = await loginAction({}, loginFormData());

    expect(result.error).toBe(LOGIN_FAILURE_MESSAGE);
    expect(result.error).toContain("reset your password");
  });

  it("surfaces an upstream timeout/availability message instead of wrong-password on 504 errors", async () => {
    const upstreamError = Object.assign(new Error("upstream timeout"), {
      name: "AuthRetryableFetchError",
      status: 504,
    });
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: upstreamError,
    });

    const result = await loginAction({}, loginFormData());

    expect(result.error).toContain("timed out or is temporarily unavailable");
    expect(result.error).not.toBe(LOGIN_FAILURE_MESSAGE);
    expect(mocks.logError).toHaveBeenCalledWith(
      "auth.login_upstream_failed",
      expect.objectContaining({ status: 504 })
    );
  });

  it("returns a verified Provider sign-in to the in-scope Staff entry", async () => {
    const form = loginFormData();
    form.set("staffPwa", "1");
    mocks.signInWithPassword.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
    const getUser = vi.fn();
    mocks.getUserWorkspaceAccess.mockResolvedValue([{ key: "staff_portal" }]);
    mocks.resolveStaffPwaOperationalGroup.mockReturnValue("provider");
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { system_role: "staff", staff_type: "therapist" },
        error: null,
      }),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    const client = {
      auth: {
        signInWithPassword: mocks.signInWithPassword,
        getUser,
      },
      from: vi.fn().mockReturnValue(query),
    };
    mocks.createClient.mockResolvedValue(client);

    await loginAction({}, form);

    expect(getUser).not.toHaveBeenCalled();
    expect(mocks.getUserWorkspaceAccess).toHaveBeenCalledWith("user-1", { user: { id: "user-1" }, client });
    expect(mocks.redirect).toHaveBeenCalledWith("/staff/");
  });

  it("returns google_disabled from completeGoogleLoginAction without establishing a workspace session", async () => {
    const result = await completeGoogleLoginAction({ staffPwa: false, returnTo: "/crm/today" });

    expect(result).toEqual({
      ok: false,
      code: "google_disabled",
      error: "Google sign-in is disabled. Please sign in with your email and password.",
    });
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
