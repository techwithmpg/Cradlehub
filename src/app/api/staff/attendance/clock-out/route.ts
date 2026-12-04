import type { NextRequest } from "next/server";
import { clockOutFromStaffPortalAction } from "@/app/(dashboard)/staff-portal/actions";
import {
  isTrustedSameOriginRequest,
  noStoreJson,
} from "@/lib/staff-pwa/api-request";

export async function POST(request: NextRequest) {
  if (!isTrustedSameOriginRequest(request)) {
    return noStoreJson(
      {
        ok: false,
        code: "forbidden_origin",
        title: "Invalid request origin",
        message: "Clock-out must be submitted from the CradleHub Staff app.",
      },
      403
    );
  }

  try {
    const result = await clockOutFromStaffPortalAction();
    const status = result.ok
      ? 200
      : result.code === "unauthorized"
        ? 401
        : result.code === "database_error"
          ? 500
          : 400;
    return noStoreJson(result, status);
  } catch {
    return noStoreJson(
      {
        ok: false,
        title: "Clock-out unavailable",
        message: "Please retry or ask CRM for help.",
      },
      500
    );
  }
}
