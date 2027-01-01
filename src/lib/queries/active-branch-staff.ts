import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";

/**
 * A branch's active staff, always asked for in the same way, so that a screen
 * needing the list for several parts loads it once (see withSharedReads).
 * Archived and merged records are included; callers leave them out as needed.
 */
export function selectActiveBranchStaff(supabase: SupabaseClient<Database>, branchId: string) {
  return supabase
    .from("staff")
    .select(
      "id, full_name, nickname, tier, staff_type, system_role, branch_id, is_active, archived_at, merged_into_staff_id, metadata, is_head, phone"
    )
    .eq("branch_id", branchId)
    .eq("is_active", true)
    .order("tier")
    .order("full_name");
}
