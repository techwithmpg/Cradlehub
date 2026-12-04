import { NextResponse } from "next/server";
import { getStaffNotices } from "@/lib/staff-pwa/notices-runtime";
import {
  markAllStaffNoticesReadAction,
  markStaffNoticeRead,
  respondToStaffAttendanceNotice,
} from "@/lib/staff-pwa/notice-actions";

export async function GET() {
  const result = await getStaffNotices();
  return NextResponse.json({
    items: result.items,
    error: result.error,
    unreadCount: result.items.filter((item) => item.status === "unread").length,
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      action?: string;
      id?: string;
      response?: string;
    };

    if (body.action === "mark_all_read") {
      const result = await markAllStaffNoticesReadAction();
      return NextResponse.json(result, { status: result.ok ? 200 : 400 });
    }

    if (body.action === "mark_read" && typeof body.id === "string") {
      const result = await markStaffNoticeRead(body.id);
      return NextResponse.json(result, { status: result.ok ? 200 : 400 });
    }

    if (
      body.action === "respond" &&
      typeof body.id === "string" &&
      typeof body.response === "string"
    ) {
      const result = await respondToStaffAttendanceNotice(body.id, body.response);
      return NextResponse.json(result, { status: result.ok ? 200 : 400 });
    }

    return NextResponse.json({ ok: false, error: "Invalid notification action." }, { status: 400 });
  } catch {
    return NextResponse.json(
      { ok: false, error: "Could not process notification request." },
      { status: 500 }
    );
  }
}
