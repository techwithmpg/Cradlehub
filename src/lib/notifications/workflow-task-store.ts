import { createAdminClient } from "@/lib/supabase/admin";
import type { CreateWorkflowTaskInput, ResolveWorkflowTaskInput } from "./types";
import {
  isUniqueViolation,
  OPEN_TASK_STATUSES,
  taskDedupeKey,
  validateSignalHref,
} from "./workflow-dedupe";
import { logError } from "@/lib/logger";
import type { Json } from "@/types/supabase";

function taskPayload(input: CreateWorkflowTaskInput, dedupeKey: string) {
  return {
    branch_id: input.branchId ?? null,
    workspace_scope: input.workspaceScope,
    assigned_to_staff_id: input.assignedToStaffId ?? null,
    assigned_to_role: input.assignedToRole ?? null,
    task_type: input.taskType,
    title: input.title,
    body: input.body ?? null,
    entity_type: input.entityType,
    entity_id: input.entityId,
    action_href: validateSignalHref(input.actionHref),
    priority: input.priority ?? "normal",
    status: "open",
    due_at: input.dueAt ?? null,
    completed_at: null,
    completed_by_staff_id: null,
    dedupe_key: dedupeKey,
    metadata: (input.metadata ?? {}) as Json,
  };
}

export async function createOrUpdateWorkflowTask(input: CreateWorkflowTaskInput): Promise<boolean> {
  const admin = createAdminClient();
  const dedupeKey = taskDedupeKey(input);
  const payload = taskPayload(input, dedupeKey);
  // Re-emission must not unclaim an in-progress task or overwrite its owner.
  const refresh = {
    title: payload.title,
    body: payload.body,
    action_href: payload.action_href,
    priority: payload.priority,
    due_at: payload.due_at,
    metadata: payload.metadata,
  };
  const existing = await admin
    .from("workflow_tasks")
    .select("id")
    .eq("dedupe_key", dedupeKey)
    .in("status", [...OPEN_TASK_STATUSES])
    .maybeSingle();

  if (existing.data) {
    const { error } = await admin
      .from("workflow_tasks")
      .update(refresh)
      .eq("id", existing.data.id)
      .in("status", [...OPEN_TASK_STATUSES]);
    if (error) {
      logError("workflow_task.update_failed", { taskType: input.taskType, error });
      return false;
    }
    return true;
  }

  const { error } = await admin.from("workflow_tasks").insert(payload);
  if (!error) return true;
  if (isUniqueViolation(error)) {
    const retry = await admin.from("workflow_tasks").update(refresh).eq("dedupe_key", dedupeKey).in("status", [...OPEN_TASK_STATUSES]);
    if (retry.error) {
      logError("workflow_task.race_update_failed", { taskType: input.taskType, error: retry.error });
      return false;
    }
    return true;
  }
  logError("workflow_task.insert_failed", { taskType: input.taskType, error });
  return false;
}

/**
 * Adds tasks known to be new in one call. If another server added one of them
 * first, each is saved on its own so that none is lost. Returns how many were saved.
 */
export async function createWorkflowTasks(inputs: CreateWorkflowTaskInput[]): Promise<number> {
  if (inputs.length === 0) return 0;
  const { error } = await createAdminClient()
    .from("workflow_tasks")
    .insert(inputs.map((input) => taskPayload(input, taskDedupeKey(input))));
  if (!error) return inputs.length;
  let saved = 0;
  for (const input of inputs) if (await createOrUpdateWorkflowTask(input)) saved += 1;
  return saved;
}

export async function resolveWorkflowTask(input: ResolveWorkflowTaskInput): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("workflow_tasks")
    .update({
      status: input.status ?? "completed",
      completed_at: new Date().toISOString(),
      completed_by_staff_id: input.completedByStaffId ?? null,
    })
    .eq("dedupe_key", taskDedupeKey(input))
    .in("status", [...OPEN_TASK_STATUSES]);
  if (error) logError("workflow_task.resolve_failed", { error });
}
