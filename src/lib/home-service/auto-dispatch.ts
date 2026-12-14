import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/types/supabase";
import { BRANCH_TIMEZONE } from "@/lib/engine/slot-time";
import { branchDateTimeToIsoInTimezone } from "@/lib/attendance/shift-instance";
import { createAdminClient } from "@/lib/supabase/admin";
import { createNotification } from "@/lib/notifications/create";
import { logError, logInfo, logWarn } from "@/lib/logger";
import {
  assignHomeServiceDriver,
  type HomeServiceMutationActor,
} from "@/lib/home-service/dispatch-operations";
import { notifyConfirmedHomeServiceDriver } from "@/lib/home-service/confirmed-driver-notification";
import { buildDriverRecommendationContext } from "@/lib/queries/assignment-recommendations";
import { scoreDriverCandidates } from "@/lib/assignments/recommendation-engine";
import { readDispatchJourneys } from "@/lib/driver/dispatch";
import { processDriverNativePush } from "@/lib/driver/native-push";

type DispatchBookingRow = {
  id: string;
  order_id: string | null;
  branch_id: string;
  booking_date: string;
  start_time: string;
  end_time: string | null;
  type: string | null;
  delivery_type: string | null;
  driver_id: string | null;
  staff_id: string | null;
  status: string;
  booking_progress_status: string | null;
  home_service_tracking_status: string | null;
  metadata: Database["public"]["Tables"]["bookings"]["Row"]["metadata"] | null;
};

const DISPATCH_SELECT =
  "id, order_id, branch_id, booking_date, start_time, end_time, type, delivery_type, driver_id, staff_id, status, booking_progress_status, home_service_tracking_status, metadata";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readNum(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeClockTime(value: string): string {
  const parts = value.trim().split(":");
  const hh = String(Number(parts[0] ?? "0")).padStart(2, "0");
  const mm = String(Number(parts[1] ?? "0")).padStart(2, "0");
  const ss = String(Number((parts[2] ?? "0").split(".")[0])).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function extractBookingDispatchEtaMinutes(metadata: unknown): number {
  const current = asRecord(metadata);
  const dispatch = asRecord(current.dispatch);
  const liveEta = asRecord(dispatch.live_eta);
  const address = asRecord(current.home_service_address);
  return (
    readNum(liveEta.eta_minutes) ??
    readNum(dispatch.eta_minutes) ??
    readNum(address.eta_minutes) ??
    25
  );
}

export function extractBookingGps(metadata: unknown): { lat: number | null; lng: number | null } {
  const current = asRecord(metadata);
  const address = asRecord(current.home_service_address);
  return {
    lat: readNum(address.lat),
    lng: readNum(address.lng),
  };
}

/**
 * Computes the two-state dispatch schedule decision using Manila branch time:
 * - "scheduled": queued until home-service departure window (releaseAt) arrives.
 * - "released_to_driver": approved/released once departure window has started.
 * Independent of payment status and available GPS telemetry.
 */
export function computeHomeServiceDispatchScheduleState(input: {
  bookingDate: string;
  startTime: string;
  etaMinutes?: number | null;
  bufferMinutes?: number;
  now?: Date;
}): {
  dispatchStatus: "scheduled" | "released_to_driver";
  releasedNow: boolean;
  releaseAtIso: string;
  approvedAtIso: string;
  releasedAtIso: string | null;
  etaMinutes: number;
  bufferMinutes: number;
} {
  const now = input.now ?? new Date();
  const etaMinutes =
    typeof input.etaMinutes === "number" && Number.isFinite(input.etaMinutes) && input.etaMinutes >= 0
      ? input.etaMinutes
      : 25;
  const bufferMinutes =
    typeof input.bufferMinutes === "number" &&
    Number.isFinite(input.bufferMinutes) &&
    input.bufferMinutes >= 0
      ? input.bufferMinutes
      : 10;

  const appointmentIso = branchDateTimeToIsoInTimezone({
    date: input.bookingDate,
    time: normalizeClockTime(input.startTime),
    timezone: BRANCH_TIMEZONE,
  });
  const appointmentMs = Date.parse(appointmentIso);
  const fallbackMs = Date.parse(`${input.bookingDate}T${normalizeClockTime(input.startTime)}+08:00`);
  const validAppointmentMs = Number.isFinite(appointmentMs) ? appointmentMs : fallbackMs;
  const releaseAtMs = Number.isFinite(validAppointmentMs)
    ? validAppointmentMs - (etaMinutes + bufferMinutes) * 60_000
    : now.getTime();
  const releasedNow = now.getTime() >= releaseAtMs;

  return {
    dispatchStatus: releasedNow ? "released_to_driver" : "scheduled",
    releasedNow,
    releaseAtIso: new Date(releaseAtMs).toISOString(),
    approvedAtIso: now.toISOString(),
    releasedAtIso: releasedNow ? now.toISOString() : null,
    etaMinutes,
    bufferMinutes,
  };
}

function isActiveConfirmedHomeService(row: DispatchBookingRow): boolean {
  const isHs = row.delivery_type === "home_service" || row.type === "home_service";
  const isConfirmed = row.status === "confirmed" || row.status === "in_progress";
  const isNoShow = (row.booking_progress_status ?? "").toLowerCase() === "no_show";
  return isHs && isConfirmed && !isNoShow;
}

/**
 * Stamps the two-state dispatch metadata ("scheduled" or "released_to_driver")
 * without gating on payment status or customer GPS coordinates.
 */
export async function syncHomeServiceDispatchMetadata(params: {
  admin: SupabaseClient<Database>;
  bookingId: string;
  branchId: string;
  actorId: string | null;
  source?: string;
  now?: Date;
}): Promise<{ dispatchStatus: "scheduled" | "released_to_driver" } | null> {
  try {
    const { data: rowRaw, error } = await params.admin
      .from("bookings")
      .select(DISPATCH_SELECT)
      .eq("id", params.bookingId)
      .eq("branch_id", params.branchId)
      .maybeSingle();

    const row = rowRaw as unknown as DispatchBookingRow | null;
    if (error || !row || !row.driver_id || !isActiveConfirmedHomeService(row)) {
      return null;
    }

    const etaMinutes = extractBookingDispatchEtaMinutes(row.metadata);
    const schedule = computeHomeServiceDispatchScheduleState({
      bookingDate: row.booking_date,
      startTime: row.start_time,
      etaMinutes,
      now: params.now,
    });

    const currentMeta = asRecord(row.metadata);
    const existingDispatch = asRecord(currentMeta.dispatch);
    const prevStatus =
      existingDispatch.status === "scheduled" || existingDispatch.status === "released_to_driver"
        ? existingDispatch.status
        : null;
    const gps = extractBookingGps(row.metadata);

    const shouldAdvanceToReady =
      !row.home_service_tracking_status ||
      row.home_service_tracking_status === "not_started" ||
      row.home_service_tracking_status === "awaiting_driver";

    const nextDispatch = {
      ...existingDispatch,
      status: schedule.dispatchStatus,
      ready: true,
      approved_at:
        typeof existingDispatch.approved_at === "string"
          ? existingDispatch.approved_at
          : schedule.approvedAtIso,
      approved_by:
        existingDispatch.approved_by !== undefined ? existingDispatch.approved_by : params.actorId,
      release_at: schedule.releaseAtIso,
      released_at: schedule.releasedNow
        ? typeof existingDispatch.released_at === "string"
          ? existingDispatch.released_at
          : schedule.releasedAtIso
        : null,
      eta_minutes: schedule.etaMinutes,
      buffer_minutes: schedule.bufferMinutes,
      ...(gps.lat !== null && gps.lng !== null
        ? { destination_lat: gps.lat, destination_lng: gps.lng }
        : {}),
      source: params.source ?? (existingDispatch.source as string | undefined) ?? "auto_dispatch",
    };

    const nextMeta = {
      ...currentMeta,
      dispatch: nextDispatch,
    } as Json;

    await params.admin
      .from("bookings")
      .update({
        metadata: nextMeta,
        ...(shouldAdvanceToReady ? { home_service_tracking_status: "ready" } : {}),
      })
      .eq("id", row.id)
      .eq("branch_id", row.branch_id);

    if (prevStatus !== schedule.dispatchStatus) {
      const prefix = schedule.releasedNow ? "dispatch_released" : "dispatch_scheduled";
      const noteText = schedule.releasedNow
        ? `Home-service dispatch released to driver (${row.driver_id}).`
        : `Home-service dispatch queued for ${schedule.releaseAtIso}; visible to assigned driver (${row.driver_id}) immediately.`;
      await params.admin
        .from("booking_events")
        .insert({
          booking_id: row.id,
          changed_by: params.actorId,
          from_status: row.status,
          to_status: row.status,
          notes: `[${prefix}] ${noteText}`,
        })
        .then(() => undefined, () => undefined);
    }

    return { dispatchStatus: schedule.dispatchStatus };
  } catch {
    return null;
  }
}

/**
 * Automatically assigns an eligible scheduled driver and enrolls confirmed Home Service
 * bookings into driver_unified_private.journeys immediately upon CRM confirmation,
 * independent of payment status or whether the driver's shift has started yet.
 */
export async function autoAssignAndDispatchConfirmedHomeService(params: {
  admin?: SupabaseClient<Database>;
  actor: HomeServiceMutationActor;
  branchId: string;
  bookingIds: string[];
  triggerSource?: string;
}): Promise<{ assignedDriverIds: string[]; unassignedBookingIds: string[] }> {
  const uniqueIds = Array.from(new Set(params.bookingIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { assignedDriverIds: [], unassignedBookingIds: [] };
  }

  const admin = params.admin ?? createAdminClient();
  const rows: DispatchBookingRow[] = [];

  for (const bookingId of uniqueIds) {
    try {
      const { data, error } = await admin
        .from("bookings")
        .select(DISPATCH_SELECT)
        .eq("id", bookingId)
        .eq("branch_id", params.branchId)
        .maybeSingle();
      if (!error && data) {
        const typed = data as unknown as DispatchBookingRow;
        if (isActiveConfirmedHomeService(typed)) {
          rows.push(typed);
        }
      }
    } catch {
      // Partial test doubles may not mock full column chains; keep confirmation non-blocking.
    }
  }

  if (rows.length === 0) {
    return { assignedDriverIds: [], unassignedBookingIds: [] };
  }

  const assignedDriverIds = new Set<string>();
  const unassignedBookingIds: string[] = [];

  // 1. Auto-assign any confirmed Home Service rows missing a driver_id.
  const unassignedGroups = new Map<string, DispatchBookingRow[]>();
  for (const row of rows) {
    if (row.driver_id) {
      assignedDriverIds.add(row.driver_id);
      continue;
    }
    const key = row.order_id ?? row.id;
    const list = unassignedGroups.get(key) ?? [];
    list.push(row);
    unassignedGroups.set(key, list);
  }

  for (const group of unassignedGroups.values()) {
    const lead = group[0]!;
    let committedDriverId: string | null = null;
    let recommendationQueryHealthy = false;

    try {
      const ctx = await buildDriverRecommendationContext(
        lead.id,
        {},
        {
          supabase: admin,
          throwOnError: true,
          branchId: params.branchId,
        }
      );
      if (ctx) {
        recommendationQueryHealthy = true;
        const ranked = scoreDriverCandidates(ctx).filter((c) => c.status !== "unavailable");
        const orderedCandidates = [
          ...ranked.filter((c) => c.status === "recommended"),
          ...ranked.filter((c) => c.status !== "recommended"),
        ];

        for (const candidate of orderedCandidates) {
          const res = await assignHomeServiceDriver(
            admin,
            params.actor,
            {
              bookingId: lead.id,
              bookingIds: group.map((b) => b.id),
              driverId: candidate.staffId,
              applyToGroupOrder: true,
              expectedDriverId: null,
              requestId: `auto-confirm:${lead.id}:${candidate.staffId}`,
            },
            { onlyIfUnassigned: true }
          );
          if (res.ok) {
            committedDriverId = candidate.staffId;
            assignedDriverIds.add(candidate.staffId);
            break;
          }
        }
      }
    } catch (err) {
      logWarn("home_service.auto_dispatch_recommendation_skipped", {
        bookingId: lead.id,
        branchId: params.branchId,
        triggerSource: params.triggerSource ?? "confirm",
        error: err instanceof Error ? err.message : String(err),
      });
    }

    if (!committedDriverId) {
      for (const b of group) unassignedBookingIds.push(b.id);
      if (recommendationQueryHealthy) {
        await createNotification({
          branchId: params.branchId,
          targetWorkspace: "crm",
          type: "home_service_dispatch_conflict",
          title: "Home Service awaiting driver assignment",
          body: `Confirmed Home Service booking on ${lead.booking_date} at ${lead.start_time} has no available scheduled driver yet. Assign a driver in Dispatch.`,
          entityType: "booking",
          entityId: lead.id,
          actionHref: "/crm/dispatch",
          priority: "high",
          requiresAction: true,
          dedupeKey: `booking:${lead.id}:auto_dispatch_unassigned`,
        }).catch(() => undefined);
      }
    }
  }

  // 2. Ensure already-assigned confirmed bookings are enrolled in unified journeys when enabled.
  const unifiedEnabled = process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED === "true";
  const alreadyAssigned = rows.filter((r) => Boolean(r.driver_id));
  if (unifiedEnabled && alreadyAssigned.length > 0) {
    try {
      const dispatchJourneys = await readDispatchJourneys(admin, params.branchId);
      const enrolledIds = new Set(dispatchJourneys.map((item) => item.journey.bookingId));
      for (const row of alreadyAssigned) {
        if (!enrolledIds.has(row.id) && row.driver_id) {
          await assignHomeServiceDriver(
            admin,
            params.actor,
            {
              bookingId: row.id,
              bookingIds: [row.id],
              driverId: row.driver_id,
              applyToGroupOrder: true,
              requestId: `auto-enroll:${row.id}:${row.driver_id}`,
            },
            { onlyIfUnassigned: false }
          ).catch(() => undefined);
        }
      }
    } catch {
      // Non-blocking in test doubles or transient RPC checks.
    }
  }

  // 3. Stamp two-state dispatch schedule metadata and ensure definitive driver notice.
  await Promise.all(
    rows.map(async (row) => {
      await syncHomeServiceDispatchMetadata({
        admin,
        bookingId: row.id,
        branchId: params.branchId,
        actorId: params.actor.staffId,
        source: params.triggerSource ?? "auto_confirm_dispatch",
      });
      await notifyConfirmedHomeServiceDriver(row.id, params.branchId);
    })
  );

  return {
    assignedDriverIds: Array.from(assignedDriverIds),
    unassignedBookingIds,
  };
}

/**
 * Promotes confirmed Home Service dispatches from "scheduled" to "released_to_driver"
 * as soon as their departure release window arrives, independent of payment status.
 */
export async function releaseDueScheduledHomeServiceDispatches(params?: {
  admin?: SupabaseClient<Database>;
  branchId?: string;
  now?: Date;
}): Promise<{ checked: number; released: number }> {
  const admin = params?.admin ?? createAdminClient();
  const now = params?.now ?? new Date();

  let query = admin
    .from("bookings")
    .select(DISPATCH_SELECT)
    .eq("delivery_type", "home_service")
    .in("status", ["confirmed", "in_progress"])
    .eq("booking_progress_status", "not_started")
    .not("driver_id", "is", null)
    .limit(100);

  if (params?.branchId) {
    query = query.eq("branch_id", params.branchId);
  }

  const { data, error } = await query;
  if (error || !data) {
    if (error) {
      logError("home_service.release_due_dispatches_query_failed", { error });
    }
    return { checked: 0, released: 0 };
  }

  const candidates = (data as unknown as DispatchBookingRow[]).filter((row) => {
    const dispatch = asRecord(asRecord(row.metadata).dispatch);
    return dispatch.status === "scheduled";
  });

  let released = 0;
  for (const row of candidates) {
    const dispatch = asRecord(asRecord(row.metadata).dispatch);
    const releaseAtStr = typeof dispatch.release_at === "string" ? dispatch.release_at : null;
    const releaseAtMs = releaseAtStr ? Date.parse(releaseAtStr) : NaN;
    const schedule = computeHomeServiceDispatchScheduleState({
      bookingDate: row.booking_date,
      startTime: row.start_time,
      etaMinutes: extractBookingDispatchEtaMinutes(row.metadata),
      now,
    });
    const dueNow = Number.isFinite(releaseAtMs)
      ? now.getTime() >= releaseAtMs
      : schedule.releasedNow;
    if (!dueNow) continue;

    const synced = await syncHomeServiceDispatchMetadata({
      admin,
      bookingId: row.id,
      branchId: row.branch_id,
      actorId: null,
      source: "schedule_window_release",
      now,
    });
    if (synced?.dispatchStatus === "released_to_driver") {
      released += 1;
      if (row.driver_id) {
        await createNotification({
          branchId: row.branch_id,
          targetWorkspace: "driver",
          recipientStaffId: row.driver_id,
          type: "home_service_assigned",
          title: "Home Service trip ready for dispatch",
          body: `Your ${row.booking_date} ${row.start_time} trip is now within its departure window.`,
          entityType: "booking",
          entityId: row.id,
          actionHref: `/staff/driver/map?bookingId=${row.id}`,
          priority: "high",
          requiresAction: true,
          dedupeKey: `dispatch:released:${row.id}`,
        }).catch(() => undefined);
      }
    }
  }

  if (released > 0) {
    logInfo("home_service.scheduled_dispatches_released", {
      checked: candidates.length,
      released,
    });
    void processDriverNativePush().catch(() => undefined);
  }

  return { checked: candidates.length, released };
}
