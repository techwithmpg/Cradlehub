import { NextResponse } from "next/server";
import { clockOutFromStaffPortalAction } from "@/app/(dashboard)/staff-portal/actions";

export async function POST() {
  try {
    const result = await clockOutFromStaffPortalAction();
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        title: "Clock-out unavailable",
        message: "Please retry or ask CRM for help.",
      },
      { status: 500 }
    );
  }
}
