"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getFrontDeskContext } from "@/lib/queries/crm-context";
import { isDevAuthBypassEnabled } from "@/lib/dev-bypass";
import { revalidateOperationalBookingSurfaces } from "@/lib/bookings/revalidate-booking-surfaces";
import {
  parsePendingBookingInput,
  pendingRequestErrorMessage,
  savePendingBookingRequestSchema,
  type PendingBookingDependency,
  type PendingBookingRequest,
} from "@/lib/bookings/pending-request-contract";
import type { Json } from "@/types/supabase";

type RequestRow = {
  id: string;
  branch_id: string;
  revision: number;
  status: PendingBookingRequest["status"];
  payload: unknown;
  dependencies: PendingBookingDependency[];
  updated_at: string;
  confirmed_order_id: string | null;
  confirmed_segments: Array<{attendee_ids?:string[]}>;
};
// Narrow adapter until the separately reviewed additive schema is installed and types regenerated.
type RequestReadClient = {
  from: (name: "crm_booking_requests") => {
    select: (
      columns: string,
      options?: { count?: "exact" }
    ) => {
      eq: (
        key: string,
        value: string
      ) => {
        eq: (
          key: string,
          value: string
        ) => {
          order: (
            key: string,
            options: { ascending: boolean }
          ) => {
            range: (
              from: number,
              to: number
            ) => Promise<{
              data: RequestRow[] | null;
              count?: number | null;
              error: { code: string } | null;
            }>;
          };
        };
      };
    };
  };
};

export async function listPendingBookingRequestsAction(params?: {
  limit?: number;
  offset?: number;
}): Promise<{
  ok: boolean;
  requests: PendingBookingRequest[];
  totalCount?: number;
  hasMore?: boolean;
  message?: string;
}> {
  const ctx = await getFrontDeskContext();
  if (!ctx.capabilities.canManageBookings || isDevAuthBypassEnabled())
    return {
      ok: false,
      requests: [],
      totalCount: 0,
      hasMore: false,
      message: "An authorized staff session is required.",
    };
  const limit = Math.max(1, Math.min(100, Math.trunc(params?.limit ?? 50)));
  const offset = Math.max(0, Math.trunc(params?.offset ?? 0));
  const db = await createClient();
  const { data, count, error } = await (db as unknown as RequestReadClient)
    .from("crm_booking_requests")
    .select(
      "id,branch_id,revision,status,payload,dependencies,updated_at,confirmed_order_id,confirmed_segments",
      { count: "exact" }
    )
    .eq("branch_id", ctx.branchId)
    .eq("status", "pending")
    .order("updated_at", { ascending: false })
    .range(offset, offset + limit - 1);
  if (error)
    return {
      ok: false,
      requests: [],
      totalCount: 0,
      hasMore: false,
      message: pendingRequestErrorMessage(error.code),
    };
  const requests: PendingBookingRequest[] = [];
  for (const row of data ?? []) {
    const input = parsePendingBookingInput(row.payload, ctx.branchId);
    if (input.success)
      requests.push({
        id: row.id,
        branchId: row.branch_id,
        revision: row.revision,
        status: row.status,
        input: input.data,
        dependencies: row.dependencies,
        updatedAt: row.updated_at,
        confirmedOrderId: row.confirmed_order_id,
        confirmedAttendeeIds: (row.confirmed_segments??[]).flatMap((segment)=>segment.attendee_ids??[]),
      });
  }
  const fetchedCount = data?.length ?? 0;
  const totalCount = typeof count === "number" ? count : offset + fetchedCount;
  const hasMore =
    typeof count === "number" ? offset + fetchedCount < count : fetchedCount === limit;
  return { ok: true, requests, totalCount, hasMore };
}

export async function savePendingBookingRequestAction(
  raw: unknown
): Promise<
  { ok: true; id: string; revision: number; updatedAt: string } | { ok: false; message: string }
> {
  const ctx = await getFrontDeskContext();
  if (!ctx.capabilities.canManageBookings || isDevAuthBypassEnabled())
    return { ok: false, message: "An authorized staff session is required." };
  const envelope = savePendingBookingRequestSchema.safeParse(raw);
  if (!envelope.success) return { ok: false, message: "Check the customer request and try again." };
  const original = envelope.data.input;
  if (
    !original ||
    typeof original !== "object" ||
    !("branchId" in original) ||
    original.branchId !== ctx.branchId
  ) {
    return {
      ok: false,
      message: "Front Desk branch changed. Reopen the request in the authorized branch.",
    };
  }
  const input = parsePendingBookingInput(original, ctx.branchId);
  if (!input.success)
    return {
      ok: false,
      message: input.error.issues[0]?.message ?? "Complete the customer request details.",
    };
  const admin = createAdminClient();
  const { data, error } = await (
    admin as unknown as {
      rpc: (
        name: string,
        args: Record<string, Json>
      ) => Promise<{
        data: { id: string; revision: number; updatedAt: string } | null;
        error: { code: string; message: string } | null;
      }>;
    }
  ).rpc("save_crm_booking_request", {
    p_actor_auth_user_id: ctx.userId,
    p_request_id: envelope.data.requestId,
    p_expected_revision: envelope.data.expectedRevision,
    p_branch_id: ctx.branchId,
    p_payload: JSON.parse(JSON.stringify(input.data)) as Json,
    p_dependencies: [...new Set(envelope.data.dependencies)].sort(),
  });
  if (error || !data)
    return { ok: false, message: pendingRequestErrorMessage(`${error?.code} ${error?.message}`) };
  revalidateOperationalBookingSurfaces(ctx.branchId);
  return { ok: true, ...data };
}
