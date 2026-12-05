"use server";

import { getBranchBusinessDate } from "@/lib/engine/slot-time";
import { getFrontDeskContext } from "@/lib/queries/crm-context";
import { createClient } from "@/lib/supabase/server";
import { CashFlowRequiredDataError } from "./cash-flow-errors";
import { getCashFlowData } from "./cash-flow-queries";
import type { CashFlowWorkspaceData } from "./cash-flow-types";

export type FinancialEntryContext = Pick<
  CashFlowWorkspaceData,
  | "branchId"
  | "businessDate"
  | "accounts"
  | "expenseCategories"
  | "staffOptions"
  | "payableOrders"
  | "cashSessions"
>;

export async function loadFinancialEntryContextAction(options?: {
  branchId?: string;
}): Promise<
  | { ok: true; data: FinancialEntryContext }
  | { ok: false; error: string }
> {
  const ctx = await getFrontDeskContext();
  let branchId = ctx.branchId;
  let branchName = ctx.branchName;
  if (options?.branchId && options.branchId !== ctx.branchId && ctx.role === "owner") {
    const supabase = await createClient();
    const { data: branch } = await supabase
      .from("branches")
      .select("id, name")
      .eq("id", options.branchId)
      .maybeSingle();
    if (!branch) {
      return { ok: false, error: "Selected branch could not be resolved for Cash Flow." };
    }
    branchId = branch.id;
    branchName = branch.name;
  }
  const businessDate = getBranchBusinessDate();

  try {
    // Reuse the same branch-scoped options and payable-order calculation as Cash Flow.
    const data = await getCashFlowData(branchId, branchName, businessDate);
    return {
      ok: true,
      data: {
        branchId: data.branchId,
        businessDate: data.businessDate,
        accounts: data.accounts,
        expenseCategories: data.expenseCategories,
        staffOptions: data.staffOptions,
        payableOrders: data.payableOrders,
        cashSessions: data.cashSessions,
      },
    };
  } catch (error) {
    if (error instanceof CashFlowRequiredDataError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}
