"use server";

import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { getUserWorkspaceAccess } from "@/lib/auth/get-user-workspace-access";
import {
  getWorkspaceSwitchDestination,
  resolveStaffPwaOperationalGroup,
} from "@/lib/auth/workspace-access";
import { resolveAuthenticatedStaffLogin } from "@/lib/auth/google-staff-access";
import { getStaffPwaLaunchDestination } from "@/lib/auth/staff-pwa-launch";
import { redirect } from "next/navigation";
import { z } from "zod";
import { logError } from "@/lib/logger";
import { LOGIN_FAILURE_MESSAGE } from "./messages";

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

function sanitizeReturnTo(raw: FormDataEntryValue | string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/login") || trimmed.startsWith("/auth")) {
    return null;
  }
  return trimmed;
}

export type LoginState = {
  error?: string;
  fieldErrors?: { email?: string; password?: string };
};

export type GoogleLoginCompletion =
  | { ok: true; redirectTo: string }
  | { ok: false; error: string; code?: string };

async function getLoginDestinationForUser(
  user: User,
  supabase: Awaited<ReturnType<typeof createClient>>,
  staffPwa = false
): Promise<string | LoginState> {
  const userId = user.id;
  try {
    const workspaces = await getUserWorkspaceAccess(userId, { user, client: supabase });
    if (staffPwa) {
      const { data: staff, error: staffError } = await supabase
        .from("staff")
        .select("system_role, staff_type")
        .eq("auth_user_id", userId)
        .eq("is_active", true)
        .maybeSingle();
      if (!staffError && staff) {
        const group = resolveStaffPwaOperationalGroup(staff.system_role, staff.staff_type);
        const launchDestination = getStaffPwaLaunchDestination(workspaces, group);
        if (launchDestination) return launchDestination;
      }
    }
    return getWorkspaceSwitchDestination(workspaces);
  } catch (error) {
    logError("auth.workspace_access_failed", {
      userId,
      error,
    });
    return {
      error: "Workspace access query failed. Please contact your administrator.",
    };
  }
}

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const raw = {
    email: formData.get("email") as string,
    password: formData.get("password") as string,
  };

  // Validate
  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return {
      fieldErrors: {
        email: fieldErrors.email?.[0],
        password: fieldErrors.password?.[0],
      },
    };
  }

  const supabase = await createClient();

  // Sign in
  const { data: { user }, error: authError } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (authError) {
    const authStatus =
      typeof (authError as { status?: unknown }).status === "number"
        ? (authError as { status: number }).status
        : undefined;
    const authCode =
      typeof (authError as { code?: unknown }).code === "string"
        ? (authError as { code: string }).code
        : undefined;

    const isTransientUpstreamError =
      authError.name === "AuthRetryableFetchError" ||
      authStatus === 0 ||
      authStatus === 408 ||
      authStatus === 522 ||
      (typeof authStatus === "number" && authStatus >= 500);

    if (isTransientUpstreamError) {
      logError("auth.login_upstream_failed", {
        status: authStatus,
        code: authCode,
        error: authError,
      });
      return {
        error:
          "Authentication service timed out or is temporarily unavailable. Please try again in a moment.",
      };
    }

    if (authStatus === 429 || authCode === "over_request_limit") {
      logError("auth.login_rate_limited", {
        status: authStatus,
        code: authCode,
      });
      return {
        error: "Too many sign-in attempts. Please wait a moment and try again.",
      };
    }

    logError("auth.login_rejected", {
      status: authStatus,
      code: authCode,
      name: authError.name,
    });
    return { error: LOGIN_FAILURE_MESSAGE };
  }

  if (!user) return { error: "Authentication failed. Please try again." };

  const requestedReturnTo = sanitizeReturnTo(formData.get("returnTo"));
  const destination = await getLoginDestinationForUser(user, supabase, formData.get("staffPwa") === "1");
  if (typeof destination !== "string") return destination;

  redirect(requestedReturnTo ?? destination);
}

export async function completeGoogleLoginAction(
  input: boolean | { staffPwa?: boolean; returnTo?: string | null } = false
): Promise<GoogleLoginCompletion> {
  const staffPwa = typeof input === "boolean" ? input : Boolean(input.staffPwa);
  const returnTo = typeof input === "boolean" ? null : (input.returnTo ?? null);

  const resolution = await resolveAuthenticatedStaffLogin({
    staffPwa,
    returnTo,
    requireVerifiedEmail: true,
    authProvider: "google",
  });

  if (!resolution.ok) {
    return {
      ok: false,
      code: resolution.code,
      error: resolution.error,
    };
  }

  return {
    ok: true,
    redirectTo: resolution.redirectTo,
  };
}
