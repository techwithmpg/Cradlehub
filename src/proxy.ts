import { type NextRequest, NextResponse } from "next/server";
import { updateSession, isSupabaseConfigured } from "@/lib/supabase/middleware";
import { isDevAuthBypassEnabled } from "@/lib/dev-bypass";
import { logError } from "@/lib/logger";
import {
  buildWorkspaceAccessFromStaffProfile,
  canAccessWorkspacePath,
  getWorkspaceSwitchDestination,
  type WorkspaceStaffProfile,
} from "@/lib/auth/workspace-access";
import {
  copyResponseCookies,
  getCachedProxyStaff,
  setCachedProxyStaff,
  type CachedProxyStaff,
} from "@/lib/auth/proxy-staff-cache";

const SESSION_FREE_READS = new Set([
  "/login",
  "/staff/login",
  "/crm/login",
  "/crm/offline",
  "/owner/login",
  "/owner/offline",
  "/forgot-password",
  "/reset-password",
  "/manifest-staff.webmanifest",
  "/manifest-crm.webmanifest",
  "/manifest-owner.webmanifest",
  "/sw.js",
  "/staff-sw.js",
  "/crm-sw.js",
  "/owner-sw.js",
  "/cradlehub-push-sw.js",
]);

const SESSION_FREE_ACTIONS = new Set([
  "/login",
  "/staff/login",
  "/crm/login",
  "/owner/login",
  "/forgot-password",
  "/reset-password",
]);

function unauthenticatedLoginUrl(request: NextRequest, pathname: string): URL {
  if (pathname === "/staff/" || pathname.startsWith("/staff/")) {
    return new URL("/staff/login", request.url);
  }
  const fullTarget = `${pathname}${request.nextUrl.search}`;
  if (pathname === "/crm" || pathname.startsWith("/crm/")) {
    const target = new URL("/crm/login", request.url);
    target.searchParams.set("returnTo", pathname === "/crm" ? "/crm/today" : fullTarget);
    return target;
  }
  if (pathname === "/owner" || pathname.startsWith("/owner/")) {
    const target = new URL("/owner/login", request.url);
    target.searchParams.set("returnTo", fullTarget);
    return target;
  }
  return new URL("/login", request.url);
}

const PROTECTED_PREFIXES = [
  "/owner",
  "/marketing",
  "/manager",
  "/crm",
  "/staff-portal",
  "/staff",
  "/driver",
  "/utility",
  "/scan",
  "/dev",
  "/select-workspace",
];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === "/staff") {
    return NextResponse.redirect(new URL(`/staff/${request.nextUrl.search}`, request.url), 308);
  }
  if (pathname !== "/" && pathname !== "/staff/" && pathname.endsWith("/")) {
    const url = new URL(request.url);
    url.pathname = pathname.slice(0, -1);
    return NextResponse.redirect(url, 308);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete("x-cradle-staff-pwa-route");
  requestHeaders.delete("x-cradle-live-external");
  requestHeaders.delete("x-cradle-verified-user-id");
  requestHeaders.delete("x-cradle-verified-staff-json");

  const isStaffPwaRoute = pathname === "/staff/" || pathname.startsWith("/staff/");
  if (isStaffPwaRoute) requestHeaders.set("x-cradle-staff-pwa-route", "1");
  const isExternalLiveBoard =
    (pathname === "/crm/live-operations" || pathname.startsWith("/crm/live-operations/")) &&
    request.nextUrl.searchParams.get("external") === "1";
  if (isExternalLiveBoard) requestHeaders.set("x-cradle-live-external", "1");

  const devBypass = isDevAuthBypassEnabled();
  const isProtected = PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );

  // API routes handle their own bearer/session auth.
  if (pathname.startsWith("/api/")) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // Server Action POSTs on auth entry/recovery routes run their own sign-in/reset
  // logic and must not refresh stale pre-login session cookies beforehand.
  if (request.headers.has("next-action")) {
    if (SESSION_FREE_ACTIONS.has(pathname) || !isSupabaseConfigured()) {
      return NextResponse.next({ request: { headers: requestHeaders } });
    }
    const { supabaseResponse } = await updateSession(request, requestHeaders);
    return supabaseResponse;
  }

  // These read-only responses do not use a session. Installed Chrome may
  // request the manifest and worker while the first workspace page is loading.
  if ((request.method === "GET" || request.method === "HEAD") && SESSION_FREE_READS.has(pathname)) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  if (!isSupabaseConfigured()) {
    if (process.env.NODE_ENV === "production" && isProtected) {
      logError("proxy.supabase_not_configured", { pathname });
      return NextResponse.redirect(new URL("/login?error=configuration", request.url));
    }
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // Single session check + user resolution
  const { supabaseResponse: response, supabase, user } = await updateSession(request, requestHeaders);

  const isPwaPublicSubroute =
    pathname === "/staff/login" ||
    pathname === "/crm/login" ||
    pathname === "/crm/offline" ||
    pathname === "/owner/login" ||
    pathname === "/owner/offline";

  if (!isProtected || isPwaPublicSubroute) return response;

  if (!user || !supabase) {
    return NextResponse.redirect(unauthenticatedLoginUrl(request, pathname));
  }

  requestHeaders.set("x-cradle-verified-user-id", user.id);

  if (devBypass) {
    const nextRes = NextResponse.next({ request: { headers: requestHeaders } });
    copyResponseCookies(response, nextRes);
    return nextRes;
  }

  let staffRecord = getCachedProxyStaff(user.id);

  if (!staffRecord) {
    const { data, error: staffError } = await supabase
      .from("staff")
      .select("id, full_name, nickname, system_role, staff_type, branch_id, avatar_url, branches(name)")
      .eq("auth_user_id", user.id)
      .eq("is_active", true)
      .maybeSingle();

    if (staffError) {
      logError("proxy.staff_lookup_failed", { pathname, userId: user.id, error: staffError });
      return NextResponse.redirect(unauthenticatedLoginUrl(request, pathname));
    }

    if (data) {
      staffRecord = data as CachedProxyStaff["staffRecord"];
      setCachedProxyStaff(user.id, staffRecord);
    }
  }

  if (!staffRecord) {
    return NextResponse.redirect(new URL("/account/setup", request.url));
  }

  const systemRole = staffRecord.system_role;
  const workspaces = buildWorkspaceAccessFromStaffProfile(staffRecord as WorkspaceStaffProfile);
  if (workspaces.length === 0) {
    return NextResponse.redirect(new URL("/account/setup", request.url));
  }

  if (!canAccessWorkspacePath(pathname, systemRole, workspaces, staffRecord.staff_type)) {
    return NextResponse.redirect(new URL(getWorkspaceSwitchDestination(workspaces), request.url));
  }

  // Forward verified user + staff context to Server Components so layouts/pages do 0 extra auth/staff queries
  requestHeaders.set("x-cradle-verified-staff-json", encodeURIComponent(JSON.stringify(staffRecord)));
  const finalResponse = NextResponse.next({ request: { headers: requestHeaders } });
  copyResponseCookies(response, finalResponse);
  return finalResponse;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
