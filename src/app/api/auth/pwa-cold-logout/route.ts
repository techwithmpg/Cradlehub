import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { DESKTOP_PWA_SESSION_COOKIE } from "@/lib/pwa/desktop-pwa-session";

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    await supabase.auth.signOut().catch(() => undefined);
  } catch {
    // Still expire auth cookies locally even if upstream signOut fails.
  }

  const response = NextResponse.json(
    { ok: true },
    {
      headers: {
        "Cache-Control": "private, no-store",
      },
    }
  );

  for (const cookie of request.cookies.getAll()) {
    if (
      cookie.name === DESKTOP_PWA_SESSION_COOKIE ||
      /^sb-.*-auth-token/.test(cookie.name)
    ) {
      response.cookies.set(cookie.name, "", {
        path: "/",
        maxAge: 0,
      });
    }
  }

  return response;
}
