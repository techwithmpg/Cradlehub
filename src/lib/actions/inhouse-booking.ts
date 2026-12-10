"use server";

import { createClient } from "@/lib/supabase/server";
import { canonicalizeSystemRole } from "@/constants/staff";
import { isDevAuthBypassEnabled } from "@/lib/dev-bypass";
import {
  executeInhouseBookingCreation,
  type CreateInhouseBookingResult,
  type InhouseBookingOperator,
} from "@/lib/bookings/inhouse-booking-engine";

type StaffAuthContext = {
  id: string;
  branch_id: string | null;
  system_role: string;
};

/**
 * Hosted CRM Server Action entry point.
 * Preserves the exact cookie-authenticated workflow used by the hosted CRM UI.
 * Delegates domain execution to the shared server-only booking engine.
 *
 * Inhouse CRM booking requirements:
 * - MANUAL_ARRANGEMENT_REQUIRED: selected provider is only the coordinator
 */
export async function createInhouseBookingMultiAction(
  rawInput: unknown
): Promise<CreateInhouseBookingResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      ok: false,
      code: "UNAUTHORIZED",
      title: "Session expired",
      message: "Please sign in and try again.",
      field: "general",
      correctiveAction: "Sign in to CradleHub again before submitting this booking.",
      retrySafety: "do_not_retry",
    };
  }

  const { data: me } = await supabase
    .from("staff")
    .select("id, branch_id, system_role")
    .eq("auth_user_id", user.id)
    .eq("is_active", true)
    .maybeSingle();

  const staff = (me ?? null) as StaffAuthContext | null;
  const staffRole = staff ? canonicalizeSystemRole(staff.system_role) : null;
  const isDevBypass = isDevAuthBypassEnabled();

  if (!isDevBypass && staffRole === "owner") {
    const { resolveOwnerFrontDeskBranch } = await import("@/lib/queries/front-desk-branch");
    const selectedBranch = await resolveOwnerFrontDeskBranch(user.id, staff?.branch_id ?? null);
    const requestedBranch =
      rawInput && typeof rawInput === "object" && "branchId" in rawInput
        ? (rawInput as { branchId?: unknown }).branchId
        : undefined;
    if (!selectedBranch || requestedBranch !== selectedBranch.id) {
      return {
        ok: false,
        code: "CRM_BRANCH_FORBIDDEN",
        title: "Branch context changed",
        message: "Front Desk branch changed. Refresh and try again.",
        field: "general",
        correctiveAction: "Refresh the page and reselect your active branch before saving.",
        retrySafety: "do_not_retry",
      };
    }
  }

  const operator: InhouseBookingOperator = {
    authUserId: user.id,
    staff,
    staffRole,
    isDevBypass,
    supabase,
  };

  return executeInhouseBookingCreation(rawInput, operator);
}
