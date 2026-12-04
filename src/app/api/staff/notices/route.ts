import type { NextRequest } from "next/server";
import { getStaffNotices } from "@/lib/staff-pwa/notices-runtime";
import {
  markAllStaffNoticesReadAction,
  markStaffNoticeRead,
  respondToStaffAttendanceNotice,
} from "@/lib/staff-pwa/notice-actions";
import { getStaffPwaContext } from "@/lib/staff-pwa/staff-context";
import {
  isTrustedSameOriginRequest,
  noStoreJson,
  staffAuthErrorStatus,
} from "@/lib/staff-pwa/api-request";

export async function GET() {
  try {
    await getStaffPwaContext();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unauthorized";
    return noStoreJson(
      { items: [], error: message, unreadCount: 0 },
      staffAuthErrorStatus(message)
    );
  }

  const result = await getStaffNotices();
  return noStoreJson({
    items: result.items,
    error: result.error,
    unreadCount: result.items.filter((item) => item.status === "unread").length,
  });
}

export async function POST(request: NextRequest) {
  if (!isTrustedSameOriginRequest(request)) {
    return noStoreJson({ ok: false, error: "Invalid request origin." }, 403);
  }

  try {
    await getStaffPwaContext();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unauthorized";
    return noStoreJson({ ok: false, error: message }, staffAuthErrorStatus(message));
  }

  let body: {
    action?: unknown;
    id?: unknown;
    response?: unknown;
  };
  try {
    body = (await request.json()) as {
      action?: unknown;
      id?: unknown;
      response?: unknown;
    };
  } catch {
    return noStoreJson({ ok: false, error: "Invalid JSON payload." }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return noStoreJson({ ok: false, error: "Invalid notification payload." }, 400);
  }

  try {
    if (body.action === "mark_all_read") {
      const result = await markAllStaffNoticesReadAction();
      return noStoreJson(result, result.ok ? 200 : 400);
    }

    if (body.action === "mark_read" && typeof body.id === "string" && body.id.trim().length > 0) {
      const result = await markStaffNoticeRead(body.id.trim());
      return noStoreJson(result, result.ok ? 200 : 400);
    }

    if (
      body.action === "respond" &&
      typeof body.id === "string" &&
      body.id.trim().length > 0 &&
      typeof body.response === "string" &&
      body.response.trim().length > 0
    ) {
      const result = await respondToStaffAttendanceNotice(body.id.trim(), body.response.trim());
      return noStoreJson(result, result.ok ? 200 : 400);
    }

    return noStoreJson({ ok: false, error: "Invalid notification action." }, 400);
  } catch {
    return noStoreJson({ ok: false, error: "Could not process notification request." }, 500);
  }
}
