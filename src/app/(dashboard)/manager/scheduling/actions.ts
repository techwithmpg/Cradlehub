"use server";

import { createClient } from "@/lib/supabase/server";
import { isDevAuthBypassEnabled } from "@/lib/dev-bypass";
import { resolveSuperAdminContext, resolveDevBypassBranchId } from "@/lib/auth/super-admin";
import { revalidatePath } from "next/cache";
import { invalidateCrmWorkspace, invalidateManagerWorkspace } from "@/lib/cache/cache-tags";
import { scheduleBranchOptimizationReevaluation } from "@/lib/optimization/auto-reevaluate";
import { logBusinessEvent } from "@/lib/logger";
import {
  SchedulingRulesUpsertSchema,
  ApproveSuggestionSchema,
  RejectSuggestionSchema,
  EvaluateHealthInputSchema,
  GenerateSuggestionsInputSchema,
} from "@/lib/scheduling/schemas";
import { getSchedulingRules } from "@/lib/scheduling/rules/get-scheduling-rules";
import { generateScheduleSuggestions } from "@/lib/scheduling/rules/generate-schedule-suggestions";
import { applyApprovedSuggestion } from "@/lib/scheduling/rules/apply-approved-suggestion";
import {
  notifyStaffSuggestionApproved,
  notifyStaffSuggestionRejected,
} from "@/lib/scheduling/rules/notify-affected-staff";
import type { ScheduleSuggestion } from "@/lib/scheduling/types";

// ── Auth helper ───────────────────────────────────────────────
async function requireManager() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  // Super-admin: owner-level access with a real branch, no staff record required.
  const superAdmin = await resolveSuperAdminContext(user.id);
  if (superAdmin) return { supabase, me: superAdmin };

  if (isDevAuthBypassEnabled()) {
    // Dev bypass: resolve first real active branch instead of fake UUID.
    const branchId = await resolveDevBypassBranchId();
    if (!branchId) return null;
    return {
      supabase,
      me: {
        id: "00000000-0000-0000-0000-000000000000",
        branch_id: branchId,
        system_role: "manager",
        full_name: "Dev User",
        branches: null,
      },
    };
  }

  const { data: me } = await supabase
    .from("staff")
    .select("id, branch_id, system_role")
    .eq("auth_user_id", user.id)
    .eq("is_active", true)
    .maybeSingle();

  if (!me || !["manager", "owner"].includes(me.system_role)) return null;
  return { supabase, me };
}

// ── Upsert scheduling rules ───────────────────────────────────
export async function upsertSchedulingRulesAction(rawInput: unknown) {
  const parsed = SchedulingRulesUpsertSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await requireManager();
  if (!ctx) return { success: false, error: "Unauthorized" };

  const branchId = ctx.me.branch_id;

  if (!branchId) {
    return {
      success: false,
      error:
        "Your manager account is not assigned to a valid branch. Ask the owner to assign you to a branch before saving scheduling rules.",
    };
  }

  // Confirm the branch exists before attempting the FK-constrained upsert.
  const { data: branch } = await ctx.supabase
    .from("branches")
    .select("id")
    .eq("id", branchId)
    .maybeSingle();

  if (!branch) {
    return {
      success: false,
      error:
        "The branch assigned to your account does not exist. Ask the owner to assign you to an active branch.",
    };
  }

  const { error } = await ctx.supabase.from("scheduling_rules").upsert(
    { branch_id: branchId, ...parsed.data },
    { onConflict: "branch_id" },
  );

  if (error) return { success: false, error: error.message };

  invalidateCrmWorkspace(branchId);
  invalidateManagerWorkspace(branchId);
  revalidatePath("/manager/settings");
  revalidatePath("/manager");
  revalidatePath("/crm/schedule");
  revalidatePath("/crm/live-operations");
  scheduleBranchOptimizationReevaluation({ branchId, reason: "scheduling_rules_updated" });
  logBusinessEvent("scheduling.rules_updated", { branchId, actorId: ctx.me.id, workspace: ctx.me.system_role });
  return { success: true };
}

// ── Get scheduling rules (server action for client components) ─
export async function getSchedulingRulesAction() {
  const ctx = await requireManager();
  if (!ctx) return { success: false as const, error: "Unauthorized" };

  const rules = await getSchedulingRules(ctx.me.branch_id);
  return { success: true as const, data: rules };
}

// ── Evaluate schedule health for a date ──────────────────────
export async function evaluateScheduleHealthAction(rawInput: unknown) {
  const parsed = EvaluateHealthInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await requireManager();
  if (!ctx) return { success: false, error: "Unauthorized" };

  // Verify the branch matches the manager's branch (owners can pass any)
  const branchId =
    ctx.me.system_role === "owner" ? parsed.data.branch_id : ctx.me.branch_id;

  const { data: healthRow } = await ctx.supabase
    .from("schedule_health_checks")
    .select("*")
    .eq("branch_id", branchId)
    .eq("check_date", parsed.data.date)
    .maybeSingle();

  return { success: true, data: healthRow };
}

// ── Generate suggestions ──────────────────────────────────────
export async function generateSuggestionsAction(rawInput: unknown) {
  const parsed = GenerateSuggestionsInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await requireManager();
  if (!ctx) return { success: false, error: "Unauthorized" };

  const branchId =
    ctx.me.system_role === "owner" ? parsed.data.branch_id : ctx.me.branch_id;

  const result = await generateScheduleSuggestions(
    branchId,
    parsed.data.date,
    parsed.data.dry_run,
  );

  revalidatePath("/manager");
  revalidatePath("/manager/scheduling");
  return { success: true, data: result };
}

// ── List pending suggestions ──────────────────────────────────
export async function listPendingSuggestionsAction(date?: string) {
  const ctx = await requireManager();
  if (!ctx) return { success: false as const, error: "Unauthorized" };

  let query = ctx.supabase
    .from("schedule_suggestions")
    .select("*, staff:staff_id(full_name, nickname, system_role)")
    .eq("branch_id", ctx.me.branch_id)
    .eq("status", "pending")
    .order("priority", { ascending: false })
    .order("target_date", { ascending: true });

  if (date) query = query.eq("target_date", date);

  const { data, error } = await query;
  if (error) return { success: false as const, error: error.message };

  return { success: true as const, data: data ?? [] };
}

// ── Approve a suggestion ──────────────────────────────────────
export async function approveSuggestionAction(rawInput: unknown) {
  const parsed = ApproveSuggestionSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await requireManager();
  if (!ctx) return { success: false, error: "Unauthorized" };

  const { error } = await ctx.supabase
    .from("schedule_suggestions")
    .update({
      status:      "approved",
      approved_by: parsed.data.approved_by,
      approved_at: new Date().toISOString(),
    })
    .eq("id", parsed.data.suggestion_id)
    .eq("branch_id", ctx.me.branch_id)
    .eq("status", "pending");

  if (error) return { success: false, error: error.message };

  // Fetch the updated suggestion to notify staff
  const { data: suggestion } = await ctx.supabase
    .from("schedule_suggestions")
    .select("*")
    .eq("id", parsed.data.suggestion_id)
    .maybeSingle();

  if (suggestion) {
    await notifyStaffSuggestionApproved(suggestion as ScheduleSuggestion, ctx.me.branch_id);

    // Auto-apply immediately
    await applyApprovedSuggestion(parsed.data.suggestion_id, ctx.me.branch_id);
  }

  revalidatePath("/manager");
  revalidatePath("/manager/scheduling");
  revalidatePath("/crm/schedule");
  revalidatePath("/crm/live-operations");
  revalidatePath("/staff-portal/schedule");
  invalidateCrmWorkspace(ctx.me.branch_id);
  invalidateManagerWorkspace(ctx.me.branch_id);
  scheduleBranchOptimizationReevaluation({ branchId: ctx.me.branch_id, reason: "schedule_suggestion_approved" });
  logBusinessEvent("scheduling.suggestion_approved", {
    suggestionId: parsed.data.suggestion_id,
    branchId: ctx.me.branch_id,
    actorId: ctx.me.id,
    workspace: ctx.me.system_role,
  });
  return { success: true };
}

// ── Reject a suggestion ───────────────────────────────────────
export async function rejectSuggestionAction(rawInput: unknown) {
  const parsed = RejectSuggestionSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await requireManager();
  if (!ctx) return { success: false, error: "Unauthorized" };

  const { error } = await ctx.supabase
    .from("schedule_suggestions")
    .update({
      status:      "rejected",
      rejected_by: parsed.data.rejected_by,
      rejected_at: new Date().toISOString(),
    })
    .eq("id", parsed.data.suggestion_id)
    .eq("branch_id", ctx.me.branch_id)
    .eq("status", "pending");

  if (error) return { success: false, error: error.message };

  const { data: suggestion } = await ctx.supabase
    .from("schedule_suggestions")
    .select("*")
    .eq("id", parsed.data.suggestion_id)
    .maybeSingle();

  if (suggestion) {
    await notifyStaffSuggestionRejected(suggestion as ScheduleSuggestion, ctx.me.branch_id);
  }

  revalidatePath("/manager");
  revalidatePath("/manager/scheduling");
  logBusinessEvent("scheduling.suggestion_rejected", {
    suggestionId: parsed.data.suggestion_id,
    branchId: ctx.me.branch_id,
    actorId: ctx.me.id,
    workspace: ctx.me.system_role,
  });
  return { success: true };
}
