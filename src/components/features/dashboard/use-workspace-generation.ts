"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import useSWR from "swr";
import type { WorkspaceRuntimeModuleId } from "./workspace-domain-events";
import {
  INITIAL_GENERATION,
  reconcileWorkspaceGeneration,
  type WorkspaceGenerationStore,
} from "./workspace-generation";
import {
  getWorkspaceBusinessDate,
  parseWorkspaceScopeKey,
  useWorkspaceSWRKey,
  WorkspaceSWRScopeContext,
} from "./workspace-swr-cache";
import {
  readTemporalSnapshot,
  writeTemporalSnapshot,
} from "@/lib/workspace/crm-temporal-db";

export const WorkspaceGenerationContext = createContext<WorkspaceGenerationStore | null>(null);

export function useWorkspaceGeneration(moduleId: WorkspaceRuntimeModuleId) {
  const store = useContext(WorkspaceGenerationContext);
  const getSnapshot = useCallback(
    () => store?.getSnapshot(moduleId) ?? INITIAL_GENERATION,
    [store, moduleId]
  );
  const subscribe = useCallback(
    (listener: () => void) => store?.subscribe(listener) ?? (() => undefined),
    [store]
  );
  const state = useSyncExternalStore(subscribe, getSnapshot, () => INITIAL_GENERATION);
  return { store, ...state };
}

export function useGenerationAwareWorkspaceSWR<T>(
  moduleId: WorkspaceRuntimeModuleId,
  requestKey: string,
  fetcher: () => Promise<T>,
  fallbackData?: T
) {
  const scope = useContext(WorkspaceSWRScopeContext);
  const generation = useWorkspaceGeneration(moduleId);
  const { store, isActive, isDirty, isRefreshing, invalidationGeneration } = generation;
  const key = useWorkspaceSWRKey([moduleId, requestKey] as const);

  const swr = useSWR<T>(store && scope ? key : null, null, {
    fallbackData,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateOnMount: false,
    revalidateIfStale: false,
    shouldRetryOnError: false,
  });

  const { mutate } = swr;
  const persistCrmSnapshot = useCallback(
    (payload: T) => {
      if (!scope || !moduleId.startsWith("crm-") || payload === undefined) return;
      // The saved copy's time says what it includes, so never save one that is behind.
      if (store?.getSnapshot(moduleId).isDirty) return;
      const parsedScope = parseWorkspaceScopeKey(scope);
      if (!parsedScope) return;
      void writeTemporalSnapshot({
        scopeKey: scope,
        branchId: parsedScope.branchId,
        businessDate: getWorkspaceBusinessDate(),
        moduleId,
        requestKey,
        payload,
      });
    },
    [moduleId, requestKey, scope, store]
  );

  // Hydrate missing SWR entry from the local IndexedDB temporal store immediately,
  // or write fresh fallbackData to IndexedDB when this route renders cleanly.
  const persistedFallbackRef = useRef<T | undefined>(undefined);
  useEffect(() => {
    if (!store || !scope || !moduleId.startsWith("crm-")) return;
    const parsedScope = parseWorkspaceScopeKey(scope);
    if (!parsedScope) return;

    if (swr.data === undefined && fallbackData === undefined) {
      let cancelled = false;
      void readTemporalSnapshot<T>({
        scopeKey: scope,
        businessDate: getWorkspaceBusinessDate(),
        moduleId,
        requestKey,
      }).then((snapshot) => {
        if (cancelled || !snapshot?.payload) return;
        void mutate(snapshot.payload, { revalidate: false });
      });
      return () => {
        cancelled = true;
      };
    }

    const latest = swr.data ?? fallbackData;
    if (latest !== undefined && persistedFallbackRef.current !== latest) {
      persistedFallbackRef.current = latest;
      persistCrmSnapshot(latest);
    }
    return undefined;
  }, [fallbackData, moduleId, mutate, persistCrmSnapshot, requestKey, scope, store, swr.data]);

  const fetchRef = useRef(fetcher);
  useEffect(() => {
    fetchRef.current = fetcher;
  }, [fetcher]);

  const attempt = useRef<number | null>(null);
  const requestVersion = useRef(0);
  const lastKey = useRef(requestKey);
  const [failure, setFailure] = useState<{ key: string; error: unknown } | null>(null);

  useLayoutEffect(() => {
    if (lastKey.current !== requestKey) {
      lastKey.current = requestKey;
      store?.invalidate(moduleId);
    }
    attempt.current = null;
    return () => {
      attempt.current = null;
      requestVersion.current += 1;
      store?.cancelValidation(moduleId);
    };
  }, [store, moduleId, requestKey, isActive]);

  /**
   * Surgically patches the module's in-memory SWR cache in <1ms without a server round-trip.
   * It never cancels a refresh that another change still needs. One already running may
   * have been read before this patch, so it is asked to run again.
   */
  const patchData = useCallback(
    (updater: (current: T) => T) => {
      let didPatch = false;
      let nextValue: T | undefined;
      void mutate(
        (currentData) => {
          const base = currentData ?? fallbackData;
          if (base === undefined) return currentData;
          const next = updater(base);
          if (Object.is(next, base)) return currentData;
          didPatch = true;
          nextValue = next;
          return next;
        },
        { revalidate: false }
      );
      if (didPatch) {
        if (nextValue !== undefined) {
          persistCrmSnapshot(nextValue);
        }
        if (store?.getSnapshot(moduleId).isRefreshing) store.invalidate(moduleId);
      }
    },
    [fallbackData, moduleId, mutate, persistCrmSnapshot, store]
  );

  const revalidate = useCallback(async () => {
    if (!store || !scope) return "skipped" as const;
    const current = store.getSnapshot(moduleId);
    if (!current.isActive || current.isRefreshing) return "skipped" as const;
    const version = ++requestVersion.current;
    const result = reconcileWorkspaceGeneration(
      store,
      moduleId,
      () => fetchRef.current(),
      async (data, isCurrent) => {
        await mutate((currentData) => (isCurrent() ? data : currentData), { revalidate: false });
        if (isCurrent()) {
          persistCrmSnapshot(data);
        }
      }
    );
    attempt.current = store.getSnapshot(moduleId).invalidationGeneration;
    try {
      const outcome = await result;
      if (outcome === "validated" && version === requestVersion.current) setFailure(null);
      return outcome;
    } catch (error) {
      if (version === requestVersion.current) setFailure({ key: requestKey, error });
      throw error;
    }
  }, [store, scope, moduleId, requestKey, mutate, persistCrmSnapshot]);

  useEffect(() => {
    if (!isActive || isRefreshing || !isDirty) return;
    if (attempt.current === invalidationGeneration) return;
    void revalidate().catch(() => {
      /* Retain last successful data; explicit retry remains available. */
    });
  }, [isActive, isDirty, isRefreshing, invalidationGeneration, revalidate]);

  return {
    data: swr.data ?? fallbackData,
    error: failure?.key === requestKey ? failure.error : undefined,
    generation,
    revalidate,
    patchData,
  };
}
