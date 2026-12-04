import { sanitizeStaffNoticeText } from "./notice-formatting";
import { staffNoticeHref } from "./notice-policy";

export type StaffToastCategory =
  | "service_assignment"
  | "booking_update"
  | "driver_assignment"
  | "pickup_instruction"
  | "room_turnover"
  | "shift_request"
  | "shift_approval"
  | "attendance_reminder"
  | "announcement"
  | "success"
  | "error";

export type StaffToastImportance = "info" | "actionable" | "critical";

export type IncomingStaffToastInput = {
  id?: string | null;
  dedupeKey?: string | null;
  type?: string | null;
  priority?: string | null;
  requiresAction?: boolean | null;
  title?: string | null;
  body?: string | null;
  actionHref?: string | null;
  createdAt?: string | null;
  metadata?: unknown;
  workspace?: "staff" | "driver" | "utility" | "crm" | string;
  entityType?: string | null;
  entityId?: string | null;
  fallbackHref?: string;
};

export type ClassifiedStaffToast = {
  dedupeIds: string[];
  category: StaffToastCategory;
  importance: StaffToastImportance;
  duration: number;
  title: string;
  body: string | null;
  actionHref: string | null;
  actionLabel: string | null;
};

export const MAX_SIMULTANEOUS_STAFF_TOASTS = 2;
const MAX_SEEN_KEYS = 150;
const SEEN_STORAGE_PREFIX = "cradlehub:staff-toast-seen:";

function safeInternalHref(href: string | null | undefined): string | null {
  if (!href || typeof href !== "string") return null;
  const trimmed = href.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  return trimmed;
}

function resolveToastCategory(
  type: string,
  priority: string,
  entityType?: string | null
): StaffToastCategory {
  if (priority === "critical" || type === "system_warning" || type === "home_service_dispatch_conflict") {
    return "error";
  }
  if (type === "home_service_assigned") return "driver_assignment";
  if (type === "home_service_location_review") return "pickup_instruction";
  if (type.includes("turnover") || entityType === "workflow_task") return "room_turnover";
  if (type === "booking_assigned" || type === "booking_created" || type === "staff_progress_required") {
    return "service_assignment";
  }
  if (
    type === "booking_cancelled" ||
    type === "booking_rescheduled" ||
    type === "booking_reassigned" ||
    type === "booking_status_changed" ||
    type === "customer_arrived"
  ) {
    return "booking_update";
  }
  if (type === "shift_swap_request" || type === "interbranch_assistance_requested") {
    return "shift_request";
  }
  if (
    type === "shift_swap_accepted" ||
    type === "shift_swap_declined" ||
    type.startsWith("schedule_") ||
    type === "interbranch_assistance_approved" ||
    type === "interbranch_assistance_closed" ||
    type === "staff_onboarding_approved"
  ) {
    return "shift_approval";
  }
  if (type.startsWith("attendance_") || type === "staff_schedule_exception") {
    return "attendance_reminder";
  }
  return "announcement";
}

function resolveActionLabel(category: StaffToastCategory, type: string): string {
  if (type === "attendance_clock_in_reminder") return "Scan QR";
  if (type === "attendance_issue_question") return "Answer";
  switch (category) {
    case "driver_assignment":
    case "pickup_instruction":
      return "Open trip";
    case "room_turnover":
      return "Open room";
    case "shift_request":
      return "Review";
    case "attendance_reminder":
      return "Check";
    case "service_assignment":
    case "booking_update":
      return "View";
    default:
      return "Open";
  }
}

export function classifyStaffToastNotification(
  input: IncomingStaffToastInput
): ClassifiedStaffToast {
  const type = typeof input.type === "string" ? input.type : "announcement";
  const priority = typeof input.priority === "string" ? input.priority : "normal";
  const category = resolveToastCategory(type, priority, input.entityType);

  const isCritical =
    priority === "critical" ||
    type === "attendance_closing_escalation" ||
    type === "home_service_dispatch_conflict";
  const isActionable =
    Boolean(input.requiresAction) ||
    priority === "high" ||
    category === "service_assignment" ||
    category === "driver_assignment" ||
    category === "pickup_instruction" ||
    category === "room_turnover" ||
    category === "shift_request" ||
    type === "attendance_clock_in_reminder" ||
    type === "attendance_clock_out_reminder" ||
    type === "attendance_issue_question" ||
    type === "customer_arrived";

  const importance: StaffToastImportance = isCritical
    ? "critical"
    : isActionable
      ? "actionable"
      : "info";

  const duration =
    importance === "critical" ? Infinity : importance === "actionable" ? 9000 : 4500;

  const sanitized = sanitizeStaffNoticeText({
    type,
    title: input.title?.trim() || "New notification",
    body: input.body ?? null,
    createdAt: input.createdAt ?? new Date().toISOString(),
    metadata: input.metadata,
  });

  const canonicalActionHref = safeInternalHref(input.actionHref);
  const resolvedHref =
    canonicalActionHref &&
    (canonicalActionHref.startsWith("/staff/") ||
      canonicalActionHref === "/staff" ||
      (input.workspace === "crm" && canonicalActionHref.startsWith("/crm")))
      ? canonicalActionHref
      : input.type || input.entityType
        ? safeInternalHref(
            staffNoticeHref(
              {
                type,
                entity_type: input.entityType ?? null,
                entity_id: input.entityId ?? null,
                action_href: input.actionHref ?? null,
              },
              input.workspace ?? "staff"
            )
          )
        : canonicalActionHref;

  const computedHref =
    resolvedHref ??
    safeInternalHref(input.fallbackHref) ??
    "/staff/notices";

  const dedupeIds: string[] = [];
  if (typeof input.id === "string" && input.id.trim()) {
    dedupeIds.push(`id:${input.id.trim()}`);
  }
  if (typeof input.dedupeKey === "string" && input.dedupeKey.trim()) {
    dedupeIds.push(`key:${input.dedupeKey.trim()}`);
  }
  if (dedupeIds.length === 0) {
    dedupeIds.push(
      `msg:${sanitized.title}::${sanitized.body ?? ""}::${computedHref ?? ""}`
    );
  }

  return {
    dedupeIds,
    category,
    importance,
    duration,
    title: sanitized.title,
    body: sanitized.body,
    actionHref: computedHref,
    actionLabel: computedHref ? resolveActionLabel(category, type) : null,
  };
}

export type ToastHostAdapter = {
  show: (
    item: ClassifiedStaffToast,
    meta: { toastKey: string; consolidatedCount?: number; onDismiss: () => void }
  ) => string | number;
  dismiss?: (toastId: string | number) => void;
};

export type EnqueueOutcome = "shown" | "queued" | "consolidated" | "deduplicated";

export class StaffNotificationToastController {
  private seenKeys: string[] = [];
  private seenSet = new Set<string>();
  private active = new Map<string, string | number>();
  private queue: Array<{ toastKey: string; item: ClassifiedStaffToast; consolidatedCount: number }> =
    [];
  private storageKey: string | null;
  private adapter: ToastHostAdapter;

  constructor(options: { staffId?: string | null; adapter: ToastHostAdapter }) {
    this.adapter = options.adapter;
    this.storageKey = options.staffId ? `${SEEN_STORAGE_PREFIX}${options.staffId}` : null;
    this.hydrateSeenKeys();
  }

  private hydrateSeenKeys() {
    if (!this.storageKey || typeof window === "undefined") return;
    try {
      const raw = window.sessionStorage.getItem(this.storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const key of parsed) {
          if (typeof key === "string" && !this.seenSet.has(key)) {
            this.seenKeys.push(key);
            this.seenSet.add(key);
          }
        }
      }
    } catch {
      // Ignore storage access failures in private browsing or constrained WebViews.
    }
  }

  private persistSeenKeys() {
    if (!this.storageKey || typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(this.storageKey, JSON.stringify(this.seenKeys));
    } catch {
      // Ignore quota errors cleanly.
    }
  }

  private recordSeen(keys: string[]) {
    for (const key of keys) {
      if (this.seenSet.has(key)) continue;
      this.seenKeys.push(key);
      this.seenSet.add(key);
    }
    while (this.seenKeys.length > MAX_SEEN_KEYS) {
      const evicted = this.seenKeys.shift();
      if (evicted) this.seenSet.delete(evicted);
    }
    this.persistSeenKeys();
  }

  hasSeen(keys: string[]): boolean {
    return keys.some((key) => this.seenSet.has(key));
  }

  getActiveCount(): number {
    return this.active.size;
  }

  getQueuedCount(): number {
    return this.queue.length;
  }

  private showItem(
    toastKey: string,
    item: ClassifiedStaffToast,
    consolidatedCount = 0
  ) {
    let settled = false;
    const handleDismiss = () => {
      if (settled) return;
      settled = true;
      this.active.delete(toastKey);
      this.flushNext();
    };

    const toastId = this.adapter.show(item, {
      toastKey,
      consolidatedCount: consolidatedCount > 1 ? consolidatedCount : undefined,
      onDismiss: handleDismiss,
    });
    if (!settled) {
      this.active.set(toastKey, toastId);
    }
  }

  private flushNext() {
    while (this.active.size < MAX_SIMULTANEOUS_STAFF_TOASTS && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      this.showItem(next.toastKey, next.item, next.consolidatedCount);
    }
  }

  enqueue(input: IncomingStaffToastInput): EnqueueOutcome {
    const item = classifyStaffToastNotification(input);
    if (this.hasSeen(item.dedupeIds)) {
      return "deduplicated";
    }
    this.recordSeen(item.dedupeIds);

    const toastKey = item.dedupeIds[0]!;
    if (this.active.size < MAX_SIMULTANEOUS_STAFF_TOASTS) {
      this.showItem(toastKey, item);
      return "shown";
    }

    if (this.queue.length === 0) {
      this.queue.push({ toastKey, item, consolidatedCount: 1 });
      return "queued";
    }

    const existing = this.queue[this.queue.length - 1]!;
    const totalWaiting = existing.consolidatedCount + 1;
    const fallbackHref = safeInternalHref(input.fallbackHref) ?? "/staff/notices";
    const mergedImportance: StaffToastImportance =
      existing.item.importance === "critical" || item.importance === "critical"
        ? "critical"
        : "actionable";
    this.queue[this.queue.length - 1] = {
      toastKey: `consolidated:${Date.now()}`,
      consolidatedCount: totalWaiting,
      item: {
        dedupeIds: [`consolidated:${Date.now()}`],
        category: mergedImportance === "critical" ? "error" : "announcement",
        importance: mergedImportance,
        duration: mergedImportance === "critical" ? Infinity : 8000,
        title: `${totalWaiting} new notifications`,
        body: `Latest: ${item.title}`,
        actionHref: fallbackHref,
        actionLabel: "View all",
      },
    };
    return "consolidated";
  }

  clearActive() {
    for (const toastId of this.active.values()) {
      this.adapter.dismiss?.(toastId);
    }
    this.active.clear();
    this.queue = [];
  }
}
