"use client";

import { createContext, useContext } from "react";

const WORKSPACE_SWR_PREFIX = "cradlehub-workspace-scope";

export const WorkspaceSWRScopeContext = createContext<string | null>(null);

export type WorkspaceScopedSWRKey<T> =
  | T
  | readonly [typeof WORKSPACE_SWR_PREFIX, string, T];

/**
 * Prefixes SWR cache identities with the authenticated workspace scope while
 * leaving the request value available to existing fetchers.
 */
export function useWorkspaceSWRKey<T>(key: T): WorkspaceScopedSWRKey<T> {
  const scopeKey = useContext(WorkspaceSWRScopeContext);
  return scopeKey ? [WORKSPACE_SWR_PREFIX, scopeKey, key] : key;
}

export function unwrapWorkspaceSWRKey<T>(key: WorkspaceScopedSWRKey<T>): T {
  if (
    Array.isArray(key) &&
    key.length === 3 &&
    key[0] === WORKSPACE_SWR_PREFIX
  ) {
    return key[2] as T;
  }
  return key as T;
}

export function parseWorkspaceScopeKey(
  scopeKey: string | null | undefined
): { userId: string; role: string; branchId: string } | null {
  if (!scopeKey) return null;
  const parts = scopeKey.split(":");
  if (parts.length < 3) return null;
  const branchId = parts.at(-1);
  const role = parts.at(-2);
  const userId = parts.slice(0, -2).join(":");
  if (!userId || !role || !branchId) return null;
  return { userId, role, branchId };
}

export function getWorkspaceBusinessDate(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}
