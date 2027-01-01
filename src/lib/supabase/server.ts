import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { sharedReadFetch } from "@/lib/supabase/shared-reads";
import type { Database } from "@/types/supabase";
import {
  DESKTOP_PWA_SESSION_COOKIE,
  sanitizeDesktopPwaCookieOptions,
} from "@/lib/pwa/desktop-pwa-session";

export async function createClient(clientOptions?: { sessionOnly?: boolean }) {
  const cookieStore = await cookies();
  const sessionOnly =
    clientOptions?.sessionOnly ??
    cookieStore.get(DESKTOP_PWA_SESSION_COOKIE)?.value === "1";

  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { fetch: sharedReadFetch },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(
                name,
                value,
                sanitizeDesktopPwaCookieOptions(options, sessionOnly)
              )
            );
          } catch {
            // Server Component context — writes are ignored here
          }
        },
      },
    }
  );
}
