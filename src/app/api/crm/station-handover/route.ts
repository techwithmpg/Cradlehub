import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCrmApiContext } from "@/lib/api/get-api-context";
import { createNotificationOnce, resolveNotificationsForEntity } from "@/lib/notifications/create";
import { getFrontDeskReadiness } from "@/lib/queries/front-desk-readiness";
import type { WorkstationRole } from "@/lib/queries/front-desk-readiness-contract";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const uuidLike = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Invalid identifier");

const acceptSchema = z.object({
  action: z.literal("accept"),
  branchId: uuidLike,
  stationRoles: z.array(z.enum(["intake", "cashier"])).min(1).max(2),
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dutySessionKey: z.string().min(1).max(255),
  expectedVersions: z.array(z.number().int().positive()).optional(),
  mode: z.enum(["opening", "handover", "dual_duty", "unattended_takeover"]).default("handover"),
  incomingStaffId: uuidLike.optional().nullable(),
  shiftLabel: z.string().max(120).optional().nullable(),
  cashSessionId: uuidLike.optional().nullable(),
  countedCash: z.number().min(0).optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  reviewedSummary: z.record(z.string(), z.unknown()).optional(),
  preferredStationRole: z.enum(["intake", "cashier"]).optional(),
  idempotencyKey: z.string().min(4).max(255),
});

const dayCloseSchema = z.object({
  action: z.literal("day_close"),
  branchId: uuidLike,
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  cashSessionId: uuidLike.optional().nullable(),
  countedCash: z.number().min(0).optional().nullable(),
  closingNote: z.string().max(1000).optional().nullable(),
  preferredStationRole: z.enum(["intake", "cashier"]).optional(),
  idempotencyKey: z.string().min(4).max(255),
});

const payloadSchema = z.discriminatedUnion("action", [acceptSchema, dayCloseSchema]);

function mapStationRpcError(message: string): { status: number; code: string; userMessage: string } {
  if (message.includes("STATION_VERSION_CONFLICT")) {
    return {
      status: 409,
      code: "STATION_VERSION_CONFLICT",
      userMessage:
        "Another operator accepted or updated this workstation while you were reviewing. Current ownership has been refreshed.",
    };
  }
  if (
    message.includes("INCOMING_STAFF_NOT_CLOCKED_IN") ||
    message.includes("INCOMING_STAFF_NOT_ELIGIBLE")
  ) {
    return {
      status: 422,
      code: message.includes("NOT_CLOCKED_IN")
        ? "INCOMING_STAFF_NOT_CLOCKED_IN"
        : "INCOMING_STAFF_NOT_ELIGIBLE",
      userMessage:
        "Workstation handover and cash custody require an active branch clock-in and eligible shift. Clock in via Attendance QR first.",
    };
  }
  if (message.includes("BRANCH_UNAUTHORIZED") || message.includes("BRANCH_MISMATCH")) {
    return {
      status: 403,
      code: "BRANCH_UNAUTHORIZED",
      userMessage: "Cross-branch workstation takeover is not permitted.",
    };
  }
  if (message.includes("COUNTED_CASH_REQUIRED")) {
    return {
      status: 400,
      code: "COUNTED_CASH_REQUIRED",
      userMessage: "Enter the physical cash count before assuming Cashier drawer custody.",
    };
  }
  if (message.includes("IDEMPOTENCY_PAYLOAD_MISMATCH")) {
    return {
      status: 409,
      code: "IDEMPOTENCY_PAYLOAD_MISMATCH",
      userMessage:
        "This submission key was already used with different details. Refresh station state before trying again.",
    };
  }
  if (message.includes("IDENTICAL_CUSTODIAN")) {
    return {
      status: 409,
      code: "IDENTICAL_CUSTODIAN",
      userMessage: "Selected incoming custodian already holds cash drawer custody.",
    };
  }
  return {
    status: 400,
    code: "HANDOVER_FAILED",
    userMessage: message || "Unable to complete workstation handover.",
  };
}

export async function POST(request: NextRequest) {
  try {
    const auth = await getCrmApiContext();
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }
    const { context } = auth;
    const rawBody = await request.json().catch(() => null);
    const parsed = payloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid handover payload." },
        { status: 400 }
      );
    }

    const input = parsed.data;
    if (context.role !== "owner" && context.branchId !== input.branchId) {
      return NextResponse.json(
        { ok: false, error: "Cross-branch workstation operations are not permitted." },
        { status: 403 }
      );
    }

    const supabase = await createClient();
    const { data: staffProfile } = context.staffId
      ? await supabase
          .from("staff")
          .select("full_name, nickname")
          .eq("id", context.staffId)
          .maybeSingle()
      : { data: null };
    const currentStaffName = staffProfile
      ? staffProfile.nickname || staffProfile.full_name
      : null;

    const preferredStationRole: WorkstationRole =
      input.preferredStationRole === "cashier" ? "cashier" : "intake";

    if (input.action === "accept") {
      const rpcClient = supabase as unknown as {
        rpc: (
          fn: string,
          args: Record<string, unknown>
        ) => Promise<{
          data: {
            ok?: boolean;
            idempotentReplay?: boolean;
            cashTransferred?: boolean;
            cashHandoverId?: string | null;
            expectedCash?: number | null;
            countedCash?: number | null;
            variance?: number | null;
            stations?: unknown[];
          } | null;
          error: { message: string; code?: string } | null;
        }>;
      };

      const { data, error } = await rpcClient.rpc("accept_crm_station_assignment_atomic", {
        p_branch_id: input.branchId,
        p_station_roles: input.stationRoles,
        p_business_date: input.businessDate,
        p_duty_session_key: input.dutySessionKey,
        p_expected_versions: input.expectedVersions ?? null,
        p_mode: input.mode,
        p_incoming_staff_id: input.incomingStaffId ?? context.staffId,
        p_shift_label: input.shiftLabel ?? null,
        p_cash_session_id: input.cashSessionId ?? null,
        p_counted_cash: input.countedCash ?? null,
        p_notes: input.notes?.trim() || null,
        p_reviewed_summary: input.reviewedSummary ?? {},
        p_idempotency_key: input.idempotencyKey,
      });

      if (error || !data?.ok) {
        const mapped = mapStationRpcError(error?.message ?? "Workstation acceptance failed.");
        const readiness = await getFrontDeskReadiness({
          supabase,
          branchId: input.branchId,
          currentStaffId: context.staffId,
          currentStaffName,
          currentRole: context.role,
          preferredStationRole,
          businessDate: input.businessDate,
        }).catch(() => null);

        return NextResponse.json(
          { ok: false, code: mapped.code, error: mapped.userMessage, readiness },
          { status: mapped.status, headers: { "Cache-Control": "no-store" } }
        );
      }

      if (!data.idempotentReplay && data.cashTransferred && input.cashSessionId) {
        await resolveNotificationsForEntity(
          "cash_session",
          input.cashSessionId,
          undefined,
          "reconciliation_submitted"
        ).catch(() => undefined);

        const targetId = input.incomingStaffId ?? context.staffId;
        if (targetId) {
          await createNotificationOnce({
            branchId: input.branchId,
            targetWorkspace: "crm",
            recipientStaffId: targetId,
            type: "reconciliation_submitted",
            title: "Workstation & Cash Custody Confirmed",
            body: `Cash drawer handover confirmed (counted ₱${(Number(data.countedCash) || 0).toFixed(2)}).`,
            entityType: "cash_session",
            entityId: input.cashSessionId,
            actionHref: "/crm/cash-flow",
            priority: "normal",
            requiresAction: false,
            dedupeKey: `station_cash_handover:${data.cashHandoverId ?? input.idempotencyKey}`,
            metadata: {
              handover_id: data.cashHandoverId ?? null,
              variance: Number(data.variance) || 0,
              station_roles: input.stationRoles,
            },
          }).catch(() => undefined);
        }
      }

      const readiness = await getFrontDeskReadiness({
        supabase,
        branchId: input.branchId,
        currentStaffId: context.staffId,
        currentStaffName,
        currentRole: context.role,
        preferredStationRole,
        businessDate: input.businessDate,
      });

      revalidatePath("/crm/today");
      revalidatePath("/crm/bookings");
      revalidatePath("/crm/cash-flow");
      revalidatePath("/crm/reconciliation");
      revalidatePath("/manager");
      revalidatePath("/owner/cash-flow");

      return NextResponse.json(
        {
          ok: true,
          idempotentReplay: Boolean(data.idempotentReplay),
          cashTransferred: Boolean(data.cashTransferred),
          cashHandoverId: data.cashHandoverId ?? null,
          expectedCash: data.expectedCash ?? null,
          countedCash: data.countedCash ?? null,
          variance: data.variance ?? null,
          readiness,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    // Explicit Day Close flow: closes active drawer if supplied, then cleanly releases branch stations
    const rpcClient = supabase as unknown as {
      rpc: (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: Record<string, unknown> | null; error: { message: string } | null }>;
    };

    let cashCloseData: Record<string, unknown> | null = null;
    if (input.cashSessionId) {
      if (input.countedCash === null || input.countedCash === undefined || input.countedCash < 0) {
        return NextResponse.json(
          { ok: false, error: "Physical cash drawer count is required for Day Close." },
          { status: 400 }
        );
      }

      const { data: closeResult, error: closeError } = await rpcClient.rpc(
        "close_cash_session_atomic",
        {
          p_session_id: input.cashSessionId,
          p_counted_cash: Number(input.countedCash),
          p_closing_note: input.closingNote?.trim() || null,
          p_idempotency_key: `${input.idempotencyKey}:cash_close`,
        }
      );

      if (closeError || !closeResult?.sessionId) {
        return NextResponse.json(
          { ok: false, error: closeError?.message ?? "Unable to close active cash drawer." },
          { status: 400 }
        );
      }
      cashCloseData = closeResult;
    }

    const { error: releaseError } = await rpcClient.rpc("release_crm_stations_on_day_close_atomic", {
      p_branch_id: input.branchId,
      p_business_date: input.businessDate,
      p_notes: input.closingNote?.trim() || null,
      p_idempotency_key: input.idempotencyKey,
    });

    if (releaseError) {
      return NextResponse.json(
        { ok: false, error: releaseError.message || "Unable to release stations on Day Close." },
        { status: 400 }
      );
    }

    const readiness = await getFrontDeskReadiness({
      supabase,
      branchId: input.branchId,
      currentStaffId: context.staffId,
      currentStaffName,
      currentRole: context.role,
      preferredStationRole,
      businessDate: input.businessDate,
    });

    revalidatePath("/crm/today");
    revalidatePath("/crm/bookings");
    revalidatePath("/crm/cash-flow");
    revalidatePath("/crm/reconciliation");
    revalidatePath("/manager");
    revalidatePath("/owner/cash-flow");

    return NextResponse.json(
      {
        ok: true,
        cashClose: cashCloseData,
        readiness,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "Station handover request failed." },
      { status: 500 }
    );
  }
}
