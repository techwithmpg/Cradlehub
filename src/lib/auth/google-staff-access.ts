import { createClient } from "@/lib/supabase/server";
import { resolveSuperAdminContext } from "@/lib/auth/super-admin";
import {
  buildWorkspaceAccessFromStaffProfile,
  canAccessWorkspacePath,
  getWorkspaceSwitchDestination,
  resolveStaffPwaOperationalGroup,
  type WorkspaceAccess,
} from "@/lib/auth/workspace-access";
import { getStaffPwaLaunchDestination } from "@/lib/auth/staff-pwa-launch";
import { logBusinessEvent, logError } from "@/lib/logger";

export type StaffLoginResolution =
  | { ok: true; redirectTo: string; staffId: string | null }
  | {
      ok: false;
      code: "missing_user" | "google_unverified" | "staff_inactive" | "staff_unlinked" | "workspace_error";
      error: string;
    };

export function sanitizePostLoginReturnTo(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    trimmed.includes("\r") ||
    trimmed.includes("\n") ||
    trimmed.startsWith("/login") ||
    trimmed.startsWith("/staff/login") ||
    trimmed.startsWith("/auth")
  ) {
    return null;
  }
  return trimmed;
}

function resolveAuthorizedReturnTo(
  returnTo: string | null | undefined,
  systemRole: string,
  workspaces: readonly WorkspaceAccess[],
  fallbackDestination: string,
  staffType?: string | null
): string {
  const sanitized = sanitizePostLoginReturnTo(returnTo);
  if (!sanitized) return fallbackDestination;
  if (canAccessWorkspacePath(sanitized, systemRole, [...workspaces], staffType)) {
    return sanitized;
  }
  return fallbackDestination;
}

function isUserEmailVerified(user: {
  email?: string | null;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
  app_metadata?: Record<string, unknown> | null;
}): boolean {
  if (!user.email) return false;
  if (user.email_confirmed_at || user.confirmed_at) return true;
  const providers = Array.isArray(user.app_metadata?.providers)
    ? user.app_metadata?.providers
    : [];
  return providers.includes("email") || providers.includes("google");
}

export async function resolveAuthenticatedStaffLogin(options?: {
  staffPwa?: boolean;
  returnTo?: string | null;
  requireVerifiedEmail?: boolean;
  authProvider?: "google" | "password";
}): Promise<StaffLoginResolution> {
  const staffPwa = options?.staffPwa ?? false;
  const authProvider = options?.authProvider ?? "password";

  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return {
        ok: false,
        code: "missing_user",
        error: "Authentication failed. Please try again.",
      };
    }

    if (options?.requireVerifiedEmail && !isUserEmailVerified(user)) {
      logBusinessEvent("auth.google_unverified_email_blocked", {
        userId: user.id,
        staffPwa,
      });
      await supabase.auth.signOut().catch(() => undefined);
      return {
        ok: false,
        code: "google_unverified",
        error: "Your Google account email must be verified before signing in to CradleHub.",
      };
    }

    const superAdmin = await resolveSuperAdminContext(user.id);
    if (superAdmin) {
      const workspaces = buildWorkspaceAccessFromStaffProfile({
        id: user.id,
        full_name: superAdmin.full_name,
        system_role: "owner",
        staff_type: "managerial",
        branch_id: superAdmin.branch_id,
        branches: superAdmin.branches,
      });
      const defaultDestination = getWorkspaceSwitchDestination(workspaces);
      const redirectTo = resolveAuthorizedReturnTo(
        options?.returnTo,
        "owner",
        workspaces,
        defaultDestination
      );
      logBusinessEvent("auth.staff_login_succeeded", {
        userId: user.id,
        provider: authProvider,
        superAdmin: true,
        staffPwa,
      });
      return { ok: true, redirectTo, staffId: null };
    }

    const { data: staffRecord, error: staffError } = await supabase
      .from("staff")
      .select(
        "id, full_name, is_active, archived_at, merged_into_staff_id, system_role, staff_type, branch_id, branches(name)"
      )
      .eq("auth_user_id", user.id)
      .maybeSingle();

    if (staffError) {
      logError("auth.staff_login_lookup_failed", { userId: user.id, error: staffError });
      return {
        ok: false,
        code: "workspace_error",
        error: "Workspace access query failed. Please contact your administrator.",
      };
    }

    if (staffRecord) {
      const isInactive =
        staffRecord.is_active === false ||
        Boolean(staffRecord.archived_at) ||
        Boolean(staffRecord.merged_into_staff_id);

      if (isInactive) {
        logBusinessEvent("auth.inactive_staff_login_blocked", {
          userId: user.id,
          staffId: staffRecord.id,
          provider: authProvider,
          isActive: staffRecord.is_active,
          archived: Boolean(staffRecord.archived_at),
          merged: Boolean(staffRecord.merged_into_staff_id),
        });
        await supabase.auth.signOut().catch(() => undefined);
        return {
          ok: false,
          code: "staff_inactive",
          error:
            "This staff account is inactive or archived and cannot access CradleHub workspaces. Contact your branch manager or owner.",
        };
      }

      const workspaces = buildWorkspaceAccessFromStaffProfile({
        id: staffRecord.id,
        full_name: staffRecord.full_name,
        system_role: staffRecord.system_role,
        staff_type: staffRecord.staff_type,
        branch_id: staffRecord.branch_id,
        branches: staffRecord.branches,
      });

      if (workspaces.length === 0) {
        await supabase.auth.signOut().catch(() => undefined);
        return {
          ok: false,
          code: "staff_inactive",
          error:
            "This staff profile has no usable workspace permissions. Contact your branch manager or owner.",
        };
      }

      let defaultDestination = getWorkspaceSwitchDestination(workspaces);
      if (staffPwa) {
        const group = resolveStaffPwaOperationalGroup(
          staffRecord.system_role,
          staffRecord.staff_type
        );
        const launchDestination = getStaffPwaLaunchDestination(workspaces, group);
        if (launchDestination) {
          defaultDestination = launchDestination;
        }
      }

      const redirectTo = resolveAuthorizedReturnTo(
        options?.returnTo,
        staffRecord.system_role,
        workspaces,
        defaultDestination,
        staffRecord.staff_type
      );

      logBusinessEvent("auth.staff_login_succeeded", {
        userId: user.id,
        staffId: staffRecord.id,
        provider: authProvider,
        systemRole: staffRecord.system_role,
        staffPwa,
      });

      return { ok: true, redirectTo, staffId: staffRecord.id };
    }

    // No staff profile is linked to this authenticated user.
    // Check if an explicit onboarding application exists before routing to /account/setup;
    // otherwise reject unauthorized/unlinked access cleanly without creating any staff profile.
    const { data: onboardingRequest } = await supabase
      .from("staff_onboarding_requests")
      .select("id, status")
      .eq("auth_user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (onboardingRequest) {
      return { ok: true, redirectTo: "/account/setup", staffId: null };
    }

    logBusinessEvent("auth.unlinked_staff_login_blocked", {
      userId: user.id,
      provider: authProvider,
      staffPwa,
    });
    await supabase.auth.signOut().catch(() => undefined);
    return {
      ok: false,
      code: "staff_unlinked",
      error:
        "This Google account is not connected to an active CradleHub staff profile.\n\nIf you already have a staff account under a different email, sign in below with your CradleHub email and password (or reset your password) and link Google from your profile.",
    };
  } catch (error) {
    logError("auth.staff_login_resolution_failed", { error });
    return {
      ok: false,
      code: "workspace_error",
      error: "Workspace access query failed. Please contact your administrator.",
    };
  }
}
