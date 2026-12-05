import { NextResponse } from "next/server";

export type CachedProxyStaff = {
  staffRecord: {
    id: string;
    full_name: string;
    nickname: string | null;
    system_role: string;
    staff_type: string | null;
    branch_id: string;
    avatar_url: string | null;
    branches: { name: string } | { name: string }[] | null;
  };
  expiresAt: number;
};

export const PROXY_STAFF_TTL_MS = 30_000;
const proxyStaffCache = new Map<string, CachedProxyStaff>();

export function getCachedProxyStaff(authUserId: string, now = Date.now()) {
  const cached = proxyStaffCache.get(authUserId);
  if (!cached) return null;
  if (cached.expiresAt <= now) {
    proxyStaffCache.delete(authUserId);
    return null;
  }
  return cached.staffRecord;
}

export function setCachedProxyStaff(
  authUserId: string,
  staffRecord: CachedProxyStaff["staffRecord"],
  now = Date.now(),
): void {
  proxyStaffCache.set(authUserId, {
    staffRecord,
    expiresAt: now + PROXY_STAFF_TTL_MS,
  });
}

/** Invalidates the in-process proxy staff cache after role or activation updates. */
export function invalidateProxyStaffCache(authUserId?: string): void {
  if (authUserId) {
    proxyStaffCache.delete(authUserId);
    return;
  }
  proxyStaffCache.clear();
}

export function copyResponseCookies(source: NextResponse, target: NextResponse): void {
  source.cookies.getAll().forEach((cookie) => {
    target.cookies.set(cookie);
  });
}
