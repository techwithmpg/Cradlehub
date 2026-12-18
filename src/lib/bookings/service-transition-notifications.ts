import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { resolveStaffPwaOperationalGroup } from "@/lib/auth/workspace-access";
import { createNotificationOnce } from "@/lib/notifications/create";
import { logError } from "@/lib/logger";
import { drainServiceTransitionPushOutbox } from "@/lib/notifications/push/service-transition-outbox";
import { serviceTransitionEventId } from "./service-transition-event";

type Transition = "started" | "completed";
type Relation<T> = T | T[] | null;

function first<T>(value: Relation<T>): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}

function timeLabel(timestamp: string): string {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit",
  }).format(new Date(timestamp));
}

/** Publish only after the lifecycle RPC commits. The persisted timestamp is the event identity. */
export async function publishServiceTransition(input: {
  bookingId: string;
  branchId: string;
  actorStaffId: string | null;
  transition: Transition;
}): Promise<void> {
  const admin = createAdminClient();
  const [{ data, error }, actorRes] = await Promise.all([
    admin.from("bookings")
      .select(`id, branch_id, staff_id, resource_id, type, delivery_type, booking_progress_status, session_started_at, session_completed_at, session_completion_source, metadata,
        customers(full_name), booking_attendees!attendee_id(display_name), services(name), staff:staff!bookings_staff_id_fkey(full_name, nickname)`)
      .eq("id", input.bookingId).eq("branch_id", input.branchId).maybeSingle(),
    input.actorStaffId
      ? admin.from("staff").select("id, full_name, nickname, system_role, staff_type").eq("id", input.actorStaffId).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  if (error || !data) {
    logError("service_transition.notification_lookup_failed", { bookingId: input.bookingId, error });
    return;
  }
  const timestamp = input.transition === "started" ? data.session_started_at : data.session_completed_at;
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return;
  const recipient = first(data.booking_attendees as Relation<{ display_name: string | null }>)?.display_name?.trim()
    || first(data.customers as Relation<{ full_name: string | null }>)?.full_name?.trim() || "Guest";
  const service = first(data.services as Relation<{ name: string | null }>)?.name?.trim() || "Service";
  const assignedStaff = first(data.staff as Relation<{ full_name: string | null; nickname: string | null }>);
  const actorStaff = actorRes.data;
  const actorName =
    actorStaff?.nickname?.trim() ||
    actorStaff?.full_name?.trim() ||
    assignedStaff?.nickname?.trim() ||
    assignedStaff?.full_name?.trim() ||
    null;
  const isRemoteTherapistAction =
    Boolean(input.actorStaffId) &&
    Boolean(data.staff_id) &&
    input.actorStaffId === data.staff_id;
  const meta =
    data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
      ? (data.metadata as Record<string, unknown>)
      : {};
  const startSource =
    typeof meta.session_start_source === "string"
      ? meta.session_start_source
      : isRemoteTherapistAction
        ? "staff_portal"
        : "crm";
  const startOriginTag =
    startSource === "room_qr"
      ? "via Room QR"
      : isRemoteTherapistAction || startSource === "staff_portal"
        ? "remotely via Therapist App"
        : "by Front Desk";

  const automatic = input.transition === "completed" && data.session_completion_source === "auto_due";
  const title =
    input.transition === "started"
      ? actorName && (isRemoteTherapistAction || startSource === "room_qr")
        ? `${actorName} started service (${startOriginTag})`
        : "Service Started"
      : automatic
        ? "Service Ended Automatically"
        : actorName && (isRemoteTherapistAction || data.session_completion_source === "staff_manual")
          ? `${actorName} completed service`
          : "Service Completed";
  const body = `${recipient} — ${service} · ${input.transition === "started" ? `Started ${startOriginTag}` : "Ended"} at ${timeLabel(timestamp)}`;
  const eventId = serviceTransitionEventId(input.transition, input.bookingId, timestamp);
  const common = {
    branchId: input.branchId,
    actorStaffId: input.actorStaffId,
    type: "booking_status_changed" as const,
    title,
    body,
    entityType: "booking",
    entityId: input.bookingId,
    priority: "normal" as const,
    requiresAction: false,
    metadata: {
      service_transition: input.transition,
      service_transition_event_id: eventId,
      service_transition_at: timestamp,
      service_completion_source: data.session_completion_source,
    },
  };
  // Utility needs occupancy awareness, not permission to clean.
  // Only a committed, current onsite service can trigger this update.
  if (
    input.transition === "started" &&
    data.booking_progress_status === "in_service" &&
    !data.session_completed_at &&
    data.resource_id &&
    data.type !== "home_service" &&
    data.delivery_type !== "home_service"
  ) {
    try {
      const admin = createAdminClient();

      const { data: room, error: roomError } = await admin
        .from("branch_resources")
        .select("id, name, branch_id, is_active")
        .eq("id", data.resource_id)
        .eq("branch_id", input.branchId)
        .eq("is_active", true)
        .maybeSingle();

      if (roomError) throw roomError;

      if (room && room.branch_id === input.branchId && room.is_active) {
        const { data: staff, error: staffError } = await admin
          .from("staff")
          .select("id, auth_user_id, system_role, staff_type, branch_id, is_active, archived_at, merged_into_staff_id")
          .eq("branch_id", input.branchId)
          .eq("is_active", true);

        if (staffError) throw staffError;

        const recipients = (staff ?? []).filter((person) =>
          person.branch_id === input.branchId &&
          person.is_active &&
          Boolean(person.auth_user_id) &&
          !person.archived_at &&
          !person.merged_into_staff_id &&
          resolveStaffPwaOperationalGroup(
            person.system_role,
            person.staff_type
          ) === "utility"
        );

        await Promise.all(recipients.map((person) =>
          createNotificationOnce({
            branchId: input.branchId,
            targetWorkspace: "utility",
            recipientStaffId: person.id,
            actorStaffId: input.actorStaffId,
            type: "booking_status_changed",
            title: `Service started - ${room.name}`,
            body: `${service} started at ${timeLabel(timestamp)}. Room occupied; wait for the turnover assignment before cleaning.`,
            entityType: "booking",
            entityId: input.bookingId,
            actionHref: "/staff/utility/work",
            priority: "normal",
            requiresAction: false,
            dedupeKey: `${eventId}:utility:${person.id}`,
            metadata: {
              utility_service_started: true,
              resource_id: room.id,
              service_started_at: timestamp,
            },
          })
        ));
      }
    } catch (error) {
      // Notification failure must not undo a committed service.
      logError("service_transition.utility_notification_failed", {
        bookingId: input.bookingId,
        error,
      });
    }
  }

  await Promise.all([
    createNotificationOnce({
      ...common, targetWorkspace: "crm", actionHref: "/crm/bookings",
      dedupeKey: `${eventId}:crm:${input.branchId}`,
    }),
    createNotificationOnce({
      ...common, targetWorkspace: "manager", actionHref: "/manager/bookings",
      dedupeKey: `${eventId}:manager:${input.branchId}`,
    }),
    ...(data.staff_id ? [createNotificationOnce({
      ...common, targetWorkspace: "staff", recipientStaffId: data.staff_id,
      actionHref: "/staff-portal/today",
      dedupeKey: `${eventId}:staff:${data.staff_id}`,
    })] : []),
  ]);
  try {
    await drainServiceTransitionPushOutbox({ eventId, limit: 3 });
    // Each committed transition also gives older failed or automatic-completion
    // jobs a bounded retry opportunity without adding a browser privilege.
    await drainServiceTransitionPushOutbox({ limit: 3 });
  } catch (error) {
    logError("service_transition.push_retry_failed", { bookingId: input.bookingId, error });
  }
}

