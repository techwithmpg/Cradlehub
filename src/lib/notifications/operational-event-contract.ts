export type OperationalEventCategory =
  | "attendance"
  | "scheduling"
  | "crm"
  | "treatments"
  | "rooms"
  | "home_service"
  | "dispatch"
  | "bookings"
  | "finance"
  | "system_health";

export type OperationalEventSeverity = "success" | "info" | "warning" | "critical";

export type OperationalEventAudience = "staff" | "crm" | "manager" | "owner" | "cradle_live";

export type OperationalEventStatus = "active" | "acknowledged" | "resolved";

export type OperationalEvent = {
  id: string;
  category: OperationalEventCategory;
  sourceModule: string;
  branchId: string;
  occurredAt: string;
  severity: OperationalEventSeverity;
  title: string;
  explanation: string;
  systemResponse: string;
  interventionRequired: boolean;
  resolutionOwner: "automatic" | "staff" | "crm" | "manager" | "owner";
  audience: OperationalEventAudience[];
  entityType: string;
  entityId: string;
  actionHref: string;
  status: OperationalEventStatus;
  dedupeKey: string;
  resolutionCondition: string;
  transient?: boolean;
};

export type OperationalPresentationSurface = "staff" | "crm" | "cradle_live";

export type PresentedOperationalEvent = {
  id: string;
  dedupeKey: string;
  category: OperationalEventCategory;
  moduleLabel: string;
  severity: OperationalEventSeverity;
  title: string;
  body: string;
  systemResponse: string;
  interventionRequired: boolean;
  occurredAt: string;
  actionHref: string | null;
  actionLabel: string | null;
  durationMs: number | null;
};

const CATEGORY_LABELS: Record<OperationalEventCategory, string> = {
  attendance: "Attendance",
  scheduling: "Scheduling",
  crm: "CRM",
  treatments: "Treatments",
  rooms: "Rooms",
  home_service: "Home Service",
  dispatch: "Dispatch",
  bookings: "Bookings",
  finance: "Finance",
  system_health: "System Health",
};

const SEVERITY_RANK: Record<OperationalEventSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
  success: 3,
};

/**
 * Presentation dwell recommendations (Section 21):
 * - Success & info: 7s (5–8s)
 * - Warning: 16s (12–20s)
 * - Critical: persistent until resolved or explicitly acknowledged
 */
export function getOverlayDurationMs(severity: OperationalEventSeverity): number | null {
  switch (severity) {
    case "success":
    case "info":
      return 7_000;
    case "warning":
      return 16_000;
    case "critical":
      return null;
  }
}

export function buildAuthorizedShiftExtensionEvent(input: {
  branchId: string;
  checkinId: string;
  staffId: string;
  staffName: string;
  bookingId: string;
  serviceName: string;
  scheduledEndLabel: string;
  extensionMinutes: number;
  occurredAt: string;
}): OperationalEvent {
  const mins = Math.max(1, Math.round(input.extensionMinutes));
  return {
    id: `ext:${input.checkinId}`,
    category: "attendance",
    sourceModule: "attendance",
    branchId: input.branchId,
    occurredAt: input.occurredAt,
    severity: "warning",
    title: "Authorized Shift Extension",
    explanation: `${input.staffName}'s scheduled shift ended at ${input.scheduledEndLabel}, while ${input.serviceName} is still in progress (${mins} min extension).`,
    systemResponse: "System monitoring — clock-out deferred until service completion.",
    interventionRequired: false,
    resolutionOwner: "automatic",
    audience: ["staff", "crm", "manager", "cradle_live"],
    entityType: "booking",
    entityId: input.bookingId,
    actionHref: `/crm/bookings?bookingId=${encodeURIComponent(input.bookingId)}`,
    status: "active",
    dedupeKey: `authorized-shift-extension:${input.checkinId}`,
    resolutionCondition: "Service completed or attendance closed.",
  };
}

export function buildRouteDelayEvent(input: {
  branchId: string;
  driverId: string;
  driverLabel: string;
  bookingId?: string | null;
  verifiedTraffic: boolean;
  baselineMinutes: number;
  updatedMinutes: number;
  occurredAt: string;
}): OperationalEvent {
  const delta = Math.max(1, Math.round(input.updatedMinutes - input.baselineMinutes));
  return {
    id: `route-delay:${input.driverId}:${input.bookingId ?? "active"}`,
    category: "dispatch",
    sourceModule: "dispatch",
    branchId: input.branchId,
    occurredAt: input.occurredAt,
    severity: "warning",
    title: input.verifiedTraffic ? "Traffic Delay Detected" : "Route ETA Increased",
    explanation: input.verifiedTraffic
      ? `${input.driverLabel} is experiencing a verified traffic delay (${input.baselineMinutes} min baseline → ${input.updatedMinutes} min updated, +${delta} min).`
      : `${input.driverLabel}'s route ETA increased from ${input.baselineMinutes} min to ${input.updatedMinutes} min (+${delta} min).`,
    systemResponse: "Monitoring route ETA; review customer arrival expectations if needed.",
    interventionRequired: false,
    resolutionOwner: "crm",
    audience: ["crm", "cradle_live"],
    entityType: input.bookingId ? "booking" : "driver",
    entityId: input.bookingId ?? input.driverId,
    actionHref: input.bookingId
      ? `/crm/dispatch?view=map&bookingId=${encodeURIComponent(input.bookingId)}`
      : "/crm/dispatch?view=map",
    status: "active",
    dedupeKey: `route-eta-delay:${input.branchId}:${input.driverId}`,
    resolutionCondition: "ETA stabilizes or trip leg completes.",
  };
}

export function buildPastDayBookingsEvent(input: {
  branchId: string;
  count: number;
  oldestDate: string;
  newestDate: string;
  occurredAt: string;
  firstBookingId?: string | null;
}): OperationalEvent {
  return {
    id: `past-day-bookings:${input.branchId}:${input.oldestDate}:${input.newestDate}`,
    category: "bookings",
    sourceModule: "bookings",
    branchId: input.branchId,
    occurredAt: input.occurredAt,
    severity: "warning",
    title: "Unresolved Previous-Day Bookings",
    explanation: `${input.count} previous-day booking${input.count === 1 ? "" : "s"} (${input.oldestDate}${input.oldestDate !== input.newestDate ? ` to ${input.newestDate}` : ""}) remain awaiting CRM confirmation or settlement review.`,
    systemResponse: "Isolated from today's active capacity; requires authorized CRM review.",
    interventionRequired: true,
    resolutionOwner: "crm",
    audience: ["crm", "manager", "cradle_live"],
    entityType: "booking",
    entityId: input.firstBookingId ?? input.branchId,
    actionHref: "/crm/bookings?tab=needs-action&dateScope=past",
    status: "active",
    dedupeKey: `past-day-unresolved-bookings:${input.branchId}`,
    resolutionCondition: "All past-day pending bookings are resolved.",
  };
}

function normalizeAlertTextTo12Hour(text: string): string {
  if (!text) return text;
  // Convert parenthesized (HH:mm) or standalone 24-hour HH:mm (not followed by AM/PM or :ss) to h:mm AM/PM
  return text.replace(
    /\b([01]?\d|2[0-3]):([0-5]\d)(?!:[0-5]\d|\s*(?:AM|PM|am|pm)\b)/g,
    (_match, hStr: string, mStr: string) => {
      const hour24 = Number(hStr);
      const suffix = hour24 >= 12 ? "PM" : "AM";
      const hour12 = hour24 % 12 || 12;
      return `${hour12}:${mStr} ${suffix}`;
    }
  );
}
function deriveActionLabelForEvent(event: OperationalEvent): string {
  const combined = `${event.title} ${event.explanation} ${event.systemResponse}`.toLowerCase();
  const driverMatch = combined.match(/assign driver\s+([a-z0-9_-]{1,24})/i);
  if (combined.includes("needs a driver") || combined.includes("assign driver") || combined.includes("missing driver")) {
    return driverMatch?.[1] ? `Assign driver ${driverMatch[1].toUpperCase()}` : "Assign driver";
  }
  if (combined.includes("pending payment") || combined.includes("payment overdue") || combined.includes("unpaid")) {
    return "Record payment";
  }
  if (combined.includes("therapist")) {
    return "Assign therapist";
  }
  if (combined.includes("room") || combined.includes("space")) {
    return "Assign room";
  }
  if (event.category === "bookings" || combined.includes("booking")) {
    return "Confirm booking";
  }
  if (event.category === "attendance") {
    return "Resolve attendance";
  }
  return event.interventionRequired ? "Take action" : "View details";
}
export function presentOperationalEventForSurface(
  event: OperationalEvent,
  surface: OperationalPresentationSurface
): PresentedOperationalEvent {
  const isCradleLive = surface === "cradle_live";
  // Shared-screen privacy: Cradle Live omits interactive deep-links and staff/customer private hints.
  return {
    id: event.id,
    dedupeKey: event.dedupeKey,
    category: event.category,
    moduleLabel: CATEGORY_LABELS[event.category],
    severity: event.severity,
    title: normalizeAlertTextTo12Hour(event.title),
    body: normalizeAlertTextTo12Hour(event.explanation),
    systemResponse: normalizeAlertTextTo12Hour(event.systemResponse),
    interventionRequired: event.interventionRequired,
    occurredAt: event.occurredAt,
    actionHref: isCradleLive ? null : event.actionHref,
    actionLabel: isCradleLive ? null : deriveActionLabelForEvent(event),
    durationMs: getOverlayDurationMs(event.severity),
  };
}

export function deduplicateAndPrioritizeEvents(
  events: readonly OperationalEvent[],
  maxVisible = 3
): {
  visible: OperationalEvent[];
  queuedCount: number;
  allDeduplicated: OperationalEvent[];
} {
  const byKey = new Map<string, OperationalEvent>();
  for (const event of events) {
    if (event.status === "resolved") continue;
    const existing = byKey.get(event.dedupeKey);
    if (!existing || event.occurredAt >= existing.occurredAt) {
      byKey.set(event.dedupeKey, event);
    }
  }
  const sorted = Array.from(byKey.values()).sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      b.occurredAt.localeCompare(a.occurredAt)
  );
  return {
    visible: sorted.slice(0, maxVisible),
    queuedCount: Math.max(0, sorted.length - maxVisible),
    allDeduplicated: sorted,
  };
}


