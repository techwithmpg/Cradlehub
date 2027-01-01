import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";

/** A branch's rooms, asked for in one way so several parts can share it (see withSharedReads). */
export function selectBranchRooms(supabase: SupabaseClient<Database>, branchId: string) {
  return supabase
    .from("branch_resources")
    .select("id,name,capacity,is_active", { count: "exact" })
    .eq("branch_id", branchId);
}
