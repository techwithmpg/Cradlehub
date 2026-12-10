import { NextRequest, NextResponse } from "next/server";

import { staffNotificationWorkspace } from "@/lib/staff-pwa/notice-policy";
import { canonicalizeSystemRole } from "@/constants/staff";
import { getApiContext } from "@/lib/api/get-api-context";
import { isWebPushConfigured } from "@/lib/notifications/push/config";
import { syncStaffReadinessNotificationsForStaff } from "@/lib/staff/profile-readiness-notifications";
import { isSameOriginPushRequest, readLimitedPushJson } from "@/lib/notifications/push/request";
import { pushEndpointSchema, pushSubscriptionSchema } from "@/lib/notifications/push/schemas";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

async function workspaceForContext(context: {
  role: string;
  staffId: string | null;
  userId: string;
  branchId: string;
}) {
  if (canonicalizeSystemRole(context.role) === "owner") return "owner";
  if (!context.staffId) return null;
  const db = await createClient();
  const { data: staff, error } = await db
    .from("staff")
    .select("id, branch_id, system_role, staff_type")
    .eq("id", context.staffId)
    .eq("auth_user_id", context.userId)
    .eq("is_active", true)
    .maybeSingle();
  if (error || !staff || staff.branch_id !== context.branchId) return null;
  const staffRole = canonicalizeSystemRole(staff.system_role);
  if (
    staffRole === "manager" ||
    staffRole === "assistant_manager" ||
    staffRole === "store_manager"
  ) {
    return "manager";
  }
  return staffNotificationWorkspace(staff);
}

function noStoreJson(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET() {
  const context = await getApiContext();
  if (!context) return noStoreJson({ error: "Unauthorized" }, 401);
  const workspace = await workspaceForContext(context);
  if (!workspace) return noStoreJson({ error: "Unsupported workspace" }, 403);

  const supabase = await createClient();
  const { count, error } = await supabase
    .from("web_push_subscriptions")
    .select("id", { count: "exact", head: true })
    .eq("is_active", true);
  if (error) return noStoreJson({ error: "Could not load notification status" }, 500);

  return noStoreJson({
    configured: isWebPushConfigured(),
    activeSubscriptionCount: count ?? 0,
    workspace,
  });
}

export async function POST(request: NextRequest) {
  if (!isSameOriginPushRequest(request)) {
    return noStoreJson({ error: "Invalid request origin" }, 403);
  }
  const context = await getApiContext();
  if (!context) return noStoreJson({ error: "Unauthorized" }, 401);
  const workspace = await workspaceForContext(context);
  if (!workspace) return noStoreJson({ error: "Unsupported workspace" }, 403);
  if (!isWebPushConfigured()) {
    return noStoreJson({ error: "Browser notifications are not configured" }, 503);
  }

  try {
    const parsed = pushSubscriptionSchema.safeParse(await readLimitedPushJson(request));
    if (!parsed.success) {
      return noStoreJson({ error: "Invalid push subscription" }, 400);
    }

    const subscriptionRecord = {
      auth_user_id: context.userId,
      staff_id: context.staffId,
      branch_id: workspace === "owner" ? null : context.branchId,
      workspace,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth_secret: parsed.data.keys.auth,
      user_agent: request.headers.get("user-agent")?.slice(0, 1024) ?? null,
      device_label: parsed.data.deviceLabel ?? null,
      is_active: true,
      failure_count: 0,
      last_failure_at: null,
    };

    const supabase = await createClient();
    let { data, error } = await supabase
      .from("web_push_subscriptions")
      .upsert(subscriptionRecord, { onConflict: "endpoint" })
      .select("id, is_active")
      .single();

    // Shared-PC operator takeover: transfer an existing browser endpoint owned by a previous
    // authenticated operator on this machine after context/origin verification passed.
    if (error?.code === "42501") {
      const admin = createAdminClient();
      const rebound = await admin
        .from("web_push_subscriptions")
        .upsert(subscriptionRecord, { onConflict: "endpoint" })
        .select("id, is_active")
        .single();
      data = rebound.data;
      error = rebound.error;
    }

    if (error || !data) {
      return noStoreJson({ error: "Could not save this browser subscription" }, 409);
    }
    if (context.staffId) {
      void syncStaffReadinessNotificationsForStaff(context.staffId);
    }
    return noStoreJson({ ok: true, subscriptionId: data.id, active: data.is_active });
  } catch (error) {
    const status = error instanceof Error && error.message === "PAYLOAD_TOO_LARGE" ? 413 : 400;
    return noStoreJson({ error: "Invalid request body" }, status);
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameOriginPushRequest(request)) {
    return noStoreJson({ error: "Invalid request origin" }, 403);
  }
  const context = await getApiContext();
  if (!context) return noStoreJson({ error: "Unauthorized" }, 401);

  try {
    const parsed = pushEndpointSchema.safeParse(await readLimitedPushJson(request));
    if (!parsed.success) return noStoreJson({ error: "Invalid endpoint" }, 400);
    const supabase = await createClient();
    const { error } = await supabase
      .from("web_push_subscriptions")
      .update({ is_active: false })
      .eq("endpoint", parsed.data.endpoint);
    if (error) return noStoreJson({ error: "Could not disable notifications" }, 500);
    if (context.staffId) {
      void syncStaffReadinessNotificationsForStaff(context.staffId);
    }
    return noStoreJson({ ok: true });
  } catch (error) {
    const status = error instanceof Error && error.message === "PAYLOAD_TOO_LARGE" ? 413 : 400;
    return noStoreJson({ error: "Invalid request body" }, status);
  }
}
