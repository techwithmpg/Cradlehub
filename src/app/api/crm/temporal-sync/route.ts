import { NextRequest, NextResponse } from "next/server";
import { getCrmApiContext } from "@/lib/api/get-api-context";
import { createClient } from "@/lib/supabase/server";
import { getBranchBusinessDate } from "@/lib/engine/slot-time";
import { logError } from "@/lib/logger";
import { getCrmBookingsOperationalData } from "@/lib/queries/crm-bookings-operational";
import { getDailySchedule } from "@/lib/queries/schedule";
import { getManagerDashboardStats } from "@/lib/queries/bookings";
import { getCrmReadiness } from "@/lib/queries/crm-readiness";
import { getSchedulingRules } from "@/lib/scheduling/rules/get-scheduling-rules";
import { getDispatchData } from "@/lib/queries/dispatch-queries";
import { getAttendanceWorkspaceData } from "@/lib/attendance/queries";
import { loadCrmCashFlowWorkspaceData } from "@/lib/queries/crm-cash-flow-workspace";
import { crmCashFlowRequestKey } from "@/components/features/cash-flow/crm-cash-flow-workspace-data";
import { loadCrmCustomersWorkspaceData } from "@/lib/queries/crm-customers-workspace";
import { customerWorkspaceRequestKey } from "@/components/features/crm/customers/customer-workspace-data";
import { getCrmTodayOperationalData } from "@/lib/queries/crm-today-operational";
import type { RetainedModuleId } from "@/components/features/dashboard/workspace-retention-policy";
import { getRequestOrigin } from "@/lib/http/request-origin";

const MAX_DELTA_WINDOW_MS = 12 * 60 * 60 * 1000;
const DELTA_SAFETY_OVERLAP_MS = 2_000;
const MAX_DELTA_ROWS = 200;

type BootstrapModuleName =
  | "today"
  | "bookings"
  | "schedule"
  | "attendance"
  | "dispatch"
  | "cash-flow"
  | "customers";

export type TemporalBootstrapEntry = {
  moduleId: RetainedModuleId;
  requestKey: string;
  payload: unknown;
};

export type TemporalSyncDeltaResponse = {
  ok: true;
  mode: "delta";
  serverTime: string;
  date: string;
  branchId: string;
  changes: {
    bookings: Array<{
      id: string;
      branch_id: string;
      booking_date: string;
      order_id: string | null;
      status: string;
      booking_progress_status: string;
      payment_status: string;
      payment_method: string | null;
      amount_paid: number;
      staff_id: string | null;
      driver_id: string | null;
      resource_id: string | null;
      start_time: string;
      end_time: string;
      delivery_type: string | null;
      updated_at: string;
    }>;
    workflowTasks: Array<{
      id: string;
      branch_id: string | null;
      task_type: string;
      entity_id: string;
      status: string;
      updated_at: string;
    }>;
    shiftCheckins: Array<{
      id: string;
      branch_id: string;
      staff_id: string;
      attendance_status: string;
      checked_in_at: string;
      checked_out_at: string | null;
      shift_date: string;
      updated_at: string;
    }>;
    financialTransactions: Array<{
      id: string;
      branch_id: string;
      business_date: string;
      source_type: string | null;
      source_id: string | null;
      status: string;
      created_at: string;
    }>;
    bookingOrders: Array<{
      id: string;
      branch_id: string;
      booking_date: string;
      updated_at: string;
    }>;
  };
  staleModules: RetainedModuleId[];
  truncated: boolean;
};

export type TemporalSyncBootstrapResponse = {
  ok: true;
  mode: "bootstrap";
  serverTime: string;
  date: string;
  branchId: string;
  modules: TemporalBootstrapEntry[];
};

const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_BOOTSTRAP_MODULES: readonly BootstrapModuleName[] = [
  "bookings",
  "schedule",
  "cash-flow",
  "attendance",
  "dispatch",
  "customers",
];

function parseModulesParam(raw: string | null): BootstrapModuleName[] {
  if (!raw) return [...DEFAULT_BOOTSTRAP_MODULES];
  const valid = new Set<BootstrapModuleName>([
    "today",
    "bookings",
    "schedule",
    "attendance",
    "dispatch",
    "cash-flow",
    "customers",
  ]);
  const parsed = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item): item is BootstrapModuleName => valid.has(item as BootstrapModuleName));
  return parsed.length > 0 ? [...new Set(parsed)] : [...DEFAULT_BOOTSTRAP_MODULES];
}

function resolveBusinessDateParam(raw: string | null, fallback: string): string {
  if (!raw || !VALID_DATE_RE.test(raw)) return fallback;
  return raw;
}

export async function GET(req: NextRequest) {
  const auth = await getCrmApiContext();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const ctx = auth.context;
  const searchParams = req.nextUrl.searchParams;
  const serverNowMs = Date.now();
  const serverTime = new Date(serverNowMs).toISOString();
  const businessDate = getBranchBusinessDate();
  const date = resolveBusinessDateParam(searchParams.get("date"), businessDate);
  const bootstrapRequested = searchParams.get("bootstrap") === "1";
  const sinceRaw = searchParams.get("since");

  const sinceMs = sinceRaw ? Date.parse(sinceRaw) : Number.NaN;
  const canUseDelta =
    !bootstrapRequested &&
    Number.isFinite(sinceMs) &&
    sinceMs <= serverNowMs + 60_000 &&
    serverNowMs - sinceMs <= MAX_DELTA_WINDOW_MS;

  try {
    const supabase = await createClient();

    if (canUseDelta) {
      const watermark = new Date(Math.max(0, sinceMs - DELTA_SAFETY_OVERLAP_MS)).toISOString();

      const [bookingsRes, tasksRes, checkinsRes, txRes, ordersRes] = await Promise.all([
        supabase
          .from("bookings")
          .select(
            "id, branch_id, booking_date, order_id, status, booking_progress_status, payment_status, payment_method, amount_paid, staff_id, driver_id, resource_id, start_time, end_time, delivery_type, updated_at"
          )
          .eq("branch_id", ctx.branchId)
          .gte("updated_at", watermark)
          .order("updated_at", { ascending: true })
          .limit(MAX_DELTA_ROWS),
        supabase
          .from("workflow_tasks")
          .select("id, branch_id, task_type, entity_id, status, updated_at")
          .eq("branch_id", ctx.branchId)
          .gte("updated_at", watermark)
          .order("updated_at", { ascending: true })
          .limit(MAX_DELTA_ROWS),
        supabase
          .from("staff_shift_checkins")
          .select(
            "id, branch_id, staff_id, attendance_status, checked_in_at, checked_out_at, shift_date, updated_at"
          )
          .eq("branch_id", ctx.branchId)
          .gte("updated_at", watermark)
          .order("updated_at", { ascending: true })
          .limit(MAX_DELTA_ROWS),
        supabase
          .from("financial_transactions")
          .select("id, branch_id, business_date, source_type, source_id, status, created_at")
          .eq("branch_id", ctx.branchId)
          .eq("status", "posted")
          .gte("created_at", watermark)
          .order("created_at", { ascending: true })
          .limit(MAX_DELTA_ROWS),
        supabase
          .from("booking_orders")
          .select("id, branch_id, booking_date, updated_at")
          .eq("branch_id", ctx.branchId)
          .gte("updated_at", watermark)
          .order("updated_at", { ascending: true })
          .limit(MAX_DELTA_ROWS),
      ]);

      if (
        bookingsRes.error ||
        tasksRes.error ||
        checkinsRes.error ||
        txRes.error ||
        ordersRes.error
      ) {
        logError("api.crm.temporal_sync_delta_failed", {
          branchId: ctx.branchId,
          bookingsError: bookingsRes.error,
          tasksError: tasksRes.error,
          checkinsError: checkinsRes.error,
          txError: txRes.error,
          ordersError: ordersRes.error,
        });
        return NextResponse.json(
          { error: "Delta sync query failed." },
          { status: 500, headers: { "Cache-Control": "private, no-store" } }
        );
      }

      const bookings = bookingsRes.data ?? [];
      const workflowTasks = tasksRes.data ?? [];
      const shiftCheckins = checkinsRes.data ?? [];
      const financialTransactions = txRes.data ?? [];
      const bookingOrders = ordersRes.data ?? [];

      const truncated =
        bookings.length >= MAX_DELTA_ROWS ||
        workflowTasks.length >= MAX_DELTA_ROWS ||
        shiftCheckins.length >= MAX_DELTA_ROWS ||
        financialTransactions.length >= MAX_DELTA_ROWS ||
        bookingOrders.length >= MAX_DELTA_ROWS;

      const staleSet = new Set<RetainedModuleId>();
      if (bookings.length > 0 || bookingOrders.length > 0) {
        staleSet.add("crm-work-queue");
        staleSet.add("crm-bookings");
        staleSet.add("crm-schedule");
        staleSet.add("crm-customers");
        if (bookings.some((b) => b.delivery_type === "home_service")) {
          staleSet.add("crm-dispatch");
        }
      }
      if (financialTransactions.length > 0) {
        staleSet.add("crm-cash-flow");
        staleSet.add("crm-bookings");
        staleSet.add("crm-work-queue");
      }
      if (workflowTasks.length > 0) {
        staleSet.add("crm-work-queue");
        staleSet.add("crm-schedule");
      }
      if (shiftCheckins.length > 0) {
        staleSet.add("crm-attendance");
        staleSet.add("crm-schedule");
      }

      const payload: TemporalSyncDeltaResponse = {
        ok: true,
        mode: "delta",
        serverTime,
        date,
        branchId: ctx.branchId,
        changes: {
          bookings,
          workflowTasks,
          shiftCheckins,
          financialTransactions,
          bookingOrders,
        },
        staleModules: [...staleSet],
        truncated,
      };

      return NextResponse.json(payload, {
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    // Bootstrap mode: pre-warm core operational module snapshots in one concurrent batch.
    const requestedModules = parseModulesParam(searchParams.get("modules"));
    const origin = getRequestOrigin(req.headers);

    const loaders: Promise<TemporalBootstrapEntry | null>[] = requestedModules.map(
      async (mod): Promise<TemporalBootstrapEntry | null> => {
        try {
          switch (mod) {
            case "today": {
              const data = await getCrmTodayOperationalData({ branchId: ctx.branchId, date });
              return { moduleId: "crm-work-queue", requestKey: "/crm/today", payload: data };
            }
            case "bookings": {
              const data = await getCrmBookingsOperationalData({
                branchId: ctx.branchId,
                branchName: ctx.branchName,
                role: ctx.role,
                date,
                client: supabase,
              });
              return {
                moduleId: "crm-bookings",
                requestKey: `${date}:daily`,
                payload: data,
              };
            }
            case "schedule": {
              const dailySchedulePromise = getDailySchedule({ branchId: ctx.branchId, date });
              const [staffRows, stats, resourcesResult, readiness, schedulingRules] =
                await Promise.all([
                  dailySchedulePromise,
                  getManagerDashboardStats(ctx.branchId, date),
                  supabase
                    .from("branch_resources")
                    .select("*")
                    .eq("branch_id", ctx.branchId)
                    .eq("is_active", true)
                    .order("sort_order"),
                  getCrmReadiness(ctx.branchId, {
                    dailySchedule: date === businessDate ? dailySchedulePromise : undefined,
                  }).catch(() => null),
                  getSchedulingRules(ctx.branchId).catch(() => null),
                ]);
              return {
                moduleId: "crm-schedule",
                requestKey: `/api/crm/schedule?date=${encodeURIComponent(date)}`,
                payload: {
                  branchId: ctx.branchId,
                  branchName: ctx.branchName,
                  staffRows,
                  branchResources: resourcesResult.data ?? [],
                  stats,
                  readiness,
                  schedulingRules,
                },
              };
            }
            case "dispatch": {
              const data = await getDispatchData({
                branchId: ctx.branchId,
                date,
                upcoming: false,
                throwOnError: false,
              });
              return {
                moduleId: "crm-dispatch",
                requestKey: `/crm/dispatch?date=${encodeURIComponent(date)}&tab=today&bookingId=`,
                payload: data,
              };
            }
            case "attendance": {
              const data = await getAttendanceWorkspaceData({
                branchId: ctx.branchId,
                branchName: ctx.branchName,
                origin,
                historyDays: 0,
                openExceptionsOnly: true,
              });
              return {
                moduleId: "crm-attendance",
                requestKey: "/crm/attendance",
                payload: data,
              };
            }
            case "cash-flow": {
              const result = await loadCrmCashFlowWorkspaceData({ date });
              return {
                moduleId: "crm-cash-flow",
                requestKey: crmCashFlowRequestKey(result.payload.request),
                payload: result.payload,
              };
            }
            case "customers": {
              const reqPayload = { tab: "all" as const, page: 1 };
              const data = await loadCrmCustomersWorkspaceData({
                branchId: ctx.branchId,
                request: reqPayload,
              });
              return {
                moduleId: "crm-customers",
                requestKey: customerWorkspaceRequestKey(reqPayload),
                payload: data,
              };
            }
          }
        } catch (err) {
          logError("api.crm.temporal_bootstrap_module_failed", {
            module: mod,
            branchId: ctx.branchId,
            error: err,
          });
          return null;
        }
      }
    );

    const results = await Promise.all(loaders);
    const modules = results.filter((entry): entry is TemporalBootstrapEntry => entry !== null);

    const payload: TemporalSyncBootstrapResponse = {
      ok: true,
      mode: "bootstrap",
      serverTime,
      date,
      branchId: ctx.branchId,
      modules,
    };

    return NextResponse.json(payload, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    logError("api.crm.temporal_sync_failed", {
      branchId: ctx.branchId,
      error: err,
    });
    return NextResponse.json(
      { error: "Temporal sync failed." },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}
