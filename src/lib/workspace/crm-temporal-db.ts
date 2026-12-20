"use client";

export const CRM_TEMPORAL_DB_NAME = "cradlehub-crm-temporal-db";
export const CRM_TEMPORAL_DB_VERSION = 1;
export const CRM_TEMPORAL_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const SNAPSHOT_STORE = "snapshots";
const SYNC_STATE_STORE = "syncState";

export type TemporalSnapshotRecord<T = unknown> = {
  id: string;
  scopeKey: string;
  branchId: string;
  businessDate: string;
  moduleId: string;
  requestKey: string;
  payload: T;
  updatedAtMs: number;
  cursorIso: string | null;
};

export type TemporalSyncStateRecord = {
  id: string;
  scopeKey: string;
  branchId: string;
  businessDate: string;
  cursorIso: string;
  lastBootstrapAtMs: number | null;
  lastDeltaSyncAtMs: number | null;
};

export function buildTemporalScopeKey(userId: string, role: string, branchId: string): string {
  return `${userId}:${role}:${branchId}`;
}

export function buildTemporalSnapshotId(params: {
  scopeKey: string;
  businessDate: string;
  moduleId: string;
  requestKey: string;
}): string {
  return `${params.scopeKey}::${params.businessDate}::${params.moduleId}::${params.requestKey}`;
}

export function buildTemporalSyncStateId(scopeKey: string, businessDate: string): string {
  return `${scopeKey}::${businessDate}`;
}

function getIndexedDbFactory(customFactory?: IDBFactory | null): IDBFactory | null {
  if (customFactory !== undefined) return customFactory;
  if (typeof globalThis === "undefined") return null;
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

function openTemporalDatabase(customFactory?: IDBFactory | null): Promise<IDBDatabase | null> {
  const factory = getIndexedDbFactory(customFactory);
  if (!factory) return Promise.resolve(null);

  return new Promise((resolve) => {
    try {
      const request = factory.open(CRM_TEMPORAL_DB_NAME, CRM_TEMPORAL_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
          const store = db.createObjectStore(SNAPSHOT_STORE, { keyPath: "id" });
          store.createIndex("by_scope_date", ["scopeKey", "businessDate"], { unique: false });
          store.createIndex("by_updated_at", "updatedAtMs", { unique: false });
        }
        if (!db.objectStoreNames.contains(SYNC_STATE_STORE)) {
          db.createObjectStore(SYNC_STATE_STORE, { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function withDatabase<T>(
  run: (db: IDBDatabase) => Promise<T>,
  fallback: T,
  customFactory?: IDBFactory | null
): Promise<T> {
  return openTemporalDatabase(customFactory).then(async (db) => {
    if (!db) return fallback;
    try {
      return await run(db);
    } catch {
      return fallback;
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close errors.
      }
    }
  });
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed."));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

export async function readTemporalSnapshot<T>(
  params: {
    scopeKey: string;
    businessDate: string;
    moduleId: string;
    requestKey: string;
    maxAgeMs?: number;
    nowMs?: number;
  },
  customFactory?: IDBFactory | null
): Promise<TemporalSnapshotRecord<T> | null> {
  const id = buildTemporalSnapshotId(params);
  const now = params.nowMs ?? Date.now();
  const maxAge = params.maxAgeMs ?? CRM_TEMPORAL_MAX_AGE_MS;

  return withDatabase<TemporalSnapshotRecord<T> | null>(
    async (db) => {
      const tx = db.transaction(SNAPSHOT_STORE, "readonly");
      const record = (await requestToPromise(
        tx.objectStore(SNAPSHOT_STORE).get(id)
      )) as TemporalSnapshotRecord<T> | undefined;
      await transactionDone(tx);
      if (!record) return null;
      if (record.scopeKey !== params.scopeKey || record.businessDate !== params.businessDate) {
        return null;
      }
      if (now - record.updatedAtMs > maxAge) {
        return null;
      }
      return record;
    },
    null,
    customFactory
  );
}

export async function writeTemporalSnapshot<T>(
  params: {
    scopeKey: string;
    branchId: string;
    businessDate: string;
    moduleId: string;
    requestKey: string;
    payload: T;
    cursorIso?: string | null;
    updatedAtMs?: number;
  },
  customFactory?: IDBFactory | null
): Promise<boolean> {
  const record: TemporalSnapshotRecord<T> = {
    id: buildTemporalSnapshotId(params),
    scopeKey: params.scopeKey,
    branchId: params.branchId,
    businessDate: params.businessDate,
    moduleId: params.moduleId,
    requestKey: params.requestKey,
    payload: params.payload,
    updatedAtMs: params.updatedAtMs ?? Date.now(),
    cursorIso: params.cursorIso ?? null,
  };

  return withDatabase<boolean>(
    async (db) => {
      const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
      tx.objectStore(SNAPSHOT_STORE).put(record);
      await transactionDone(tx);
      return true;
    },
    false,
    customFactory
  );
}

export async function readAllTemporalSnapshotsForScope(
  params: {
    scopeKey: string;
    businessDate: string;
    maxAgeMs?: number;
    nowMs?: number;
  },
  customFactory?: IDBFactory | null
): Promise<TemporalSnapshotRecord[]> {
  const now = params.nowMs ?? Date.now();
  const maxAge = params.maxAgeMs ?? CRM_TEMPORAL_MAX_AGE_MS;

  return withDatabase<TemporalSnapshotRecord[]>(
    async (db) => {
      const tx = db.transaction(SNAPSHOT_STORE, "readonly");
      const store = tx.objectStore(SNAPSHOT_STORE);
      const index = store.index("by_scope_date");
      const rows = (await requestToPromise(
        index.getAll([params.scopeKey, params.businessDate])
      )) as TemporalSnapshotRecord[] | undefined;
      await transactionDone(tx);
      return (rows ?? []).filter(
        (row) =>
          row.scopeKey === params.scopeKey &&
          row.businessDate === params.businessDate &&
          now - row.updatedAtMs <= maxAge
      );
    },
    [],
    customFactory
  );
}

export async function readTemporalSyncState(
  params: { scopeKey: string; businessDate: string },
  customFactory?: IDBFactory | null
): Promise<TemporalSyncStateRecord | null> {
  const id = buildTemporalSyncStateId(params.scopeKey, params.businessDate);

  return withDatabase<TemporalSyncStateRecord | null>(
    async (db) => {
      const tx = db.transaction(SYNC_STATE_STORE, "readonly");
      const record = (await requestToPromise(
        tx.objectStore(SYNC_STATE_STORE).get(id)
      )) as TemporalSyncStateRecord | undefined;
      await transactionDone(tx);
      return record ?? null;
    },
    null,
    customFactory
  );
}

export async function writeTemporalSyncState(
  params: {
    scopeKey: string;
    branchId: string;
    businessDate: string;
    cursorIso: string;
    lastBootstrapAtMs?: number | null;
    lastDeltaSyncAtMs?: number | null;
  },
  customFactory?: IDBFactory | null
): Promise<boolean> {
  const id = buildTemporalSyncStateId(params.scopeKey, params.businessDate);

  return withDatabase<boolean>(
    async (db) => {
      const tx = db.transaction(SYNC_STATE_STORE, "readwrite");
      const store = tx.objectStore(SYNC_STATE_STORE);
      const existing = (await requestToPromise(store.get(id))) as
        | TemporalSyncStateRecord
        | undefined;
      const next: TemporalSyncStateRecord = {
        id,
        scopeKey: params.scopeKey,
        branchId: params.branchId,
        businessDate: params.businessDate,
        cursorIso: params.cursorIso,
        lastBootstrapAtMs:
          params.lastBootstrapAtMs !== undefined
            ? params.lastBootstrapAtMs
            : (existing?.lastBootstrapAtMs ?? null),
        lastDeltaSyncAtMs:
          params.lastDeltaSyncAtMs !== undefined
            ? params.lastDeltaSyncAtMs
            : (existing?.lastDeltaSyncAtMs ?? null),
      };
      store.put(next);
      await transactionDone(tx);
      return true;
    },
    false,
    customFactory
  );
}

export async function pruneStaleTemporalData(
  params: {
    scopeKey: string;
    businessDate: string;
    maxAgeMs?: number;
    nowMs?: number;
  },
  customFactory?: IDBFactory | null
): Promise<void> {
  const now = params.nowMs ?? Date.now();
  const maxAge = params.maxAgeMs ?? CRM_TEMPORAL_MAX_AGE_MS;

  await withDatabase<void>(
    async (db) => {
      const tx = db.transaction([SNAPSHOT_STORE, SYNC_STATE_STORE], "readwrite");
      const snapshotStore = tx.objectStore(SNAPSHOT_STORE);
      const syncStore = tx.objectStore(SYNC_STATE_STORE);

      const allSnapshots = (await requestToPromise(
        snapshotStore.getAll()
      )) as TemporalSnapshotRecord[] | undefined;
      for (const row of allSnapshots ?? []) {
        const staleScope =
          row.scopeKey !== params.scopeKey || row.businessDate !== params.businessDate;
        const expired = now - row.updatedAtMs > maxAge;
        if (staleScope || expired) {
          snapshotStore.delete(row.id);
        }
      }

      const allSync = (await requestToPromise(
        syncStore.getAll()
      )) as TemporalSyncStateRecord[] | undefined;
      for (const row of allSync ?? []) {
        if (row.scopeKey !== params.scopeKey || row.businessDate !== params.businessDate) {
          syncStore.delete(row.id);
        }
      }

      await transactionDone(tx);
    },
    undefined,
    customFactory
  );
}

export async function clearCrmTemporalDb(customFactory?: IDBFactory | null): Promise<void> {
  await withDatabase<void>(
    async (db) => {
      const tx = db.transaction([SNAPSHOT_STORE, SYNC_STATE_STORE], "readwrite");
      tx.objectStore(SNAPSHOT_STORE).clear();
      tx.objectStore(SYNC_STATE_STORE).clear();
      await transactionDone(tx);
    },
    undefined,
    customFactory
  );
}
