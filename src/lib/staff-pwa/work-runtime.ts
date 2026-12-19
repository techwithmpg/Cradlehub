import "server-only";
import { canManageBookings } from "@/lib/auth/crm-permissions";
import {
  getCrmMobileSharedSource,
  type CrmMobileSharedSource,
} from "./crm-runtime";
import { bookingWorkItems, workflowWorkItems, type StaffWorkResult } from "./work-model";

export async function getStaffWork(
  sharedSource?: PromiseLike<CrmMobileSharedSource>
): Promise<StaffWorkResult> {
  try {
    const { context, date, bookingResult } = await (sharedSource ?? getCrmMobileSharedSource());
    const { db, staff, group } = context;
    if (group !== "crm_general") throw new Error("Work access denied.");
    const crm = canManageBookings(staff.system_role);
    let tasks = db.from("workflow_tasks").select("*").eq("branch_id", staff.branch_id)
      .in("status", ["open", "in_progress"]).order("created_at", { ascending: false }).limit(50);
    tasks = crm ? tasks.eq("workspace_scope", "crm").or(`assigned_to_staff_id.is.null,assigned_to_staff_id.eq.${staff.id}`)
      : tasks.eq("assigned_to_staff_id", staff.id);
    const [bookingOutcome, taskResult, exceptionResult] = await Promise.allSettled([
      bookingResult,
      tasks,
      crm ? db.from("attendance_exceptions").select("id, branch_id, message, status, detected_at")
        .eq("branch_id", staff.branch_id).eq("status", "open").eq("is_test", false)
        .eq("resolution_owner", "crm").order("detected_at", { ascending: false }).limit(30)
        : Promise.resolve({ data: [], error: null }),
    ]);
    const items: StaffWorkResult["items"] = [];
    const errors: string[] = [];
    if (bookingOutcome.status === "rejected" || bookingOutcome.value.error) errors.push("Booking attention unavailable.");
    else items.push(...bookingWorkItems(bookingOutcome.value.data ?? [], staff.branch_id, staff.system_role, date));
    if (taskResult.status === "rejected" || taskResult.value.error) errors.push("Workflow attention unavailable.");
    else items.push(...workflowWorkItems(taskResult.value.data ?? [], staff));
    if (exceptionResult.status === "rejected" || exceptionResult.value.error) errors.push("Attendance support unavailable.");
    else items.push(...(exceptionResult.value.data ?? []).filter(row => row.branch_id === staff.branch_id && row.status === "open").map(row => ({
      id: row.id, source: "attendance_exceptions" as const, entityId: row.id, title: "Attendance support",
      detail: row.message, href: "/crm/attendance?tab=exceptions",
    })));
    return { items, errors };
  } catch (error) {
    return { items: [], errors: [error instanceof Error ? error.message : "Work unavailable."] };
  }
}
