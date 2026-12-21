import { NextRequest, NextResponse } from "next/server";
import {
  buildInvalidPasswordRecoveryPath,
  DEFAULT_AUTH_REDIRECT_PATH,
  getPasswordRecoveryCookieOptions,
  PASSWORD_RECOVERY_SESSION_MAX_AGE_SECONDS,
  PASSWORD_RECOVERY_SESSION_COOKIE,
  PASSWORD_RESET_PATH,
  sanitizeAuthRedirectPath,
  sanitizePublicAuthRedirectPath,
} from "@/lib/auth/auth-redirects";
import { resolveAuthenticatedStaffLogin } from "@/lib/auth/google-staff-access";
import { logError } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { DESKTOP_PWA_SESSION_COOKIE } from "@/lib/pwa/desktop-pwa-session";

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const tokenHash = requestUrl.searchParams.get("token_hash");
  const type = requestUrl.searchParams.get("type");
  const providerError =
    requestUrl.searchParams.get("error_description") ?? requestUrl.searchParams.get("error");
  const requestedNextPath = requestUrl.searchParams.get("next");
  const portal = requestUrl.searchParams.get("portal");
  const isStaffPwaPortal = portal === "staff_pwa";
  const isStaffPortal = portal === "staff" || isStaffPwaPortal;
  const isPublicPortal = portal === "public";
  const isRecoveryCallback = type === "recovery";
  const hasRecoveryIntent =
    isRecoveryCallback || Boolean(tokenHash) || requestedNextPath === PASSWORD_RESET_PATH;
  const staffFallbackLoginPath = isStaffPwaPortal ? "/staff/login" : "/login";
  const sanitizedNextPath = isPublicPortal
    ? sanitizePublicAuthRedirectPath(requestedNextPath, "/")
    : sanitizeAuthRedirectPath(
        requestedNextPath,
        isRecoveryCallback ? PASSWORD_RESET_PATH : DEFAULT_AUTH_REDIRECT_PATH
      );
  const nextPath =
    !isRecoveryCallback && sanitizedNextPath === PASSWORD_RESET_PATH
      ? DEFAULT_AUTH_REDIRECT_PATH
      : sanitizedNextPath;

  function clearRecoveryMarker(response: NextResponse) {
    response.cookies.set(PASSWORD_RECOVERY_SESSION_COOKIE, "", getPasswordRecoveryCookieOptions(0));
    return response;
  }

  function invalidRecoveryResponse() {
    return clearRecoveryMarker(
      NextResponse.redirect(new URL(buildInvalidPasswordRecoveryPath(), requestUrl.origin))
    );
  }

  if (providerError) {
    logError("auth.callback_provider_error", { error: providerError });
    if (hasRecoveryIntent) return invalidRecoveryResponse();
    if (isPublicPortal) {
      return clearRecoveryMarker(NextResponse.redirect(new URL(sanitizedNextPath, requestUrl.origin)));
    }
    return clearRecoveryMarker(
      NextResponse.redirect(new URL(`${staffFallbackLoginPath}?authError=oauth_failed`, requestUrl.origin))
    );
  }

  if (!code && !(tokenHash && isRecoveryCallback)) {
    if (hasRecoveryIntent) return invalidRecoveryResponse();
    if (isPublicPortal) {
      return clearRecoveryMarker(NextResponse.redirect(new URL(sanitizedNextPath, requestUrl.origin)));
    }
    return clearRecoveryMarker(NextResponse.redirect(new URL(staffFallbackLoginPath, requestUrl.origin)));
  }

  const supabase = await createClient();
  const { error } =
    code !== null
      ? await supabase.auth.exchangeCodeForSession(code)
      : await supabase.auth.verifyOtp({
          token_hash: tokenHash as string,
          type: "recovery",
        });

  if (error) {
    logError("auth.callback_code_exchange_failed", { error });
    if (isRecoveryCallback) return invalidRecoveryResponse();
    if (isPublicPortal) {
      return clearRecoveryMarker(NextResponse.redirect(new URL(sanitizedNextPath, requestUrl.origin)));
    }
    return clearRecoveryMarker(
      NextResponse.redirect(new URL(`${staffFallbackLoginPath}?authError=oauth_failed`, requestUrl.origin))
    );
  }

  if (isStaffPortal && !isRecoveryCallback) {
    const resolution = await resolveAuthenticatedStaffLogin({
      staffPwa: isStaffPwaPortal,
      returnTo: requestedNextPath,
      requireVerifiedEmail: true,
      authProvider: "google",
    });

    if (!resolution.ok) {
      return clearRecoveryMarker(
        NextResponse.redirect(
          new URL(
            `${staffFallbackLoginPath}?authError=${encodeURIComponent(resolution.code)}`,
            requestUrl.origin
          )
        )
      );
    }

    const redirectResponse = clearRecoveryMarker(
      NextResponse.redirect(new URL(resolution.redirectTo, requestUrl.origin))
    );
    if (
      !isStaffPwaPortal &&
      (resolution.redirectTo.startsWith("/crm") || resolution.redirectTo.startsWith("/owner"))
    ) {
      redirectResponse.cookies.set(DESKTOP_PWA_SESSION_COOKIE, "1", {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.NODE_ENV === "production",
      });
    } else {
      redirectResponse.cookies.set(DESKTOP_PWA_SESSION_COOKIE, "", {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 0,
      });
    }
    return redirectResponse;
  }

  if (isRecoveryCallback) {
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      logError("auth.callback_recovery_session_missing", { error: userError });
      return invalidRecoveryResponse();
    }
  }

  const response = NextResponse.redirect(new URL(nextPath, requestUrl.origin));

  if (isRecoveryCallback && nextPath === PASSWORD_RESET_PATH) {
    response.cookies.set(
      PASSWORD_RECOVERY_SESSION_COOKIE,
      "1",
      getPasswordRecoveryCookieOptions(PASSWORD_RECOVERY_SESSION_MAX_AGE_SECONDS)
    );
  } else {
    clearRecoveryMarker(response);
  }

  return response;
}
