import { describe, expect, it } from "vitest";
import {
  buildTemporalScopeKey,
  clearCrmTemporalDb,
  pruneStaleTemporalData,
  readAllTemporalSnapshotsForScope,
  readTemporalSnapshot,
  readTemporalSyncState,
  writeTemporalSnapshot,
  writeTemporalSyncState,
} from "@/lib/workspace/crm-temporal-db";

type StoredRow = Record<string, unknown>;

function createFakeIdbFactory(): IDBFactory {
  const stores = new Map<string, Map<string, StoredRow>>();
  const storeIndexes = new Map<string, Map<string, string | string[]>>();

  const makeRequest = <T,>(run: () => T): IDBRequest<T> => {
    const req: Partial<IDBRequest<T>> & {
      onsuccess: ((this: IDBRequest<T>, ev: Event) => unknown) | null;
      onerror: ((this: IDBRequest<T>, ev: Event) => unknown) | null;
      result?: T;
    } = {
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      req.result = run();
      req.onsuccess?.call(req as IDBRequest<T>, new Event("success"));
    });
    return req as IDBRequest<T>;
  };

  const makeStore = (storeName: string, txDone: () => void): IDBObjectStore => {
    const map = stores.get(storeName) ?? new Map<string, StoredRow>();
    stores.set(storeName, map);

    const storeObj = {
      createIndex(indexName: string, keyPath: string | string[]) {
        const idxMap = storeIndexes.get(storeName) ?? new Map<string, string | string[]>();
        idxMap.set(indexName, keyPath);
        storeIndexes.set(storeName, idxMap);
        return {} as IDBIndex;
      },
      get(key: string) {
        return makeRequest(() => {
          const val = map.get(key);
          txDone();
          return val;
        });
      },
      getAll() {
        return makeRequest(() => {
          const rows = [...map.values()];
          txDone();
          return rows;
        });
      },
      put(value: StoredRow) {
        return makeRequest(() => {
          map.set(String(value.id), structuredClone(value));
          txDone();
          return value.id;
        });
      },
      delete(key: string) {
        return makeRequest(() => {
          map.delete(key);
          txDone();
          return undefined;
        });
      },
      clear() {
        return makeRequest(() => {
          map.clear();
          txDone();
          return undefined;
        });
      },
      index(indexName: string) {
        const keyPath = storeIndexes.get(storeName)?.get(indexName);
        return {
          getAll(query: unknown) {
            return makeRequest(() => {
              const all = [...map.values()];
              const filtered = Array.isArray(keyPath) && Array.isArray(query)
                ? all.filter((row) =>
                    keyPath.every((k, idx) => row[k] === query[idx])
                  )
                : all;
              txDone();
              return filtered;
            });
          },
        } as unknown as IDBIndex;
      },
    };
    return storeObj as unknown as IDBObjectStore;
  };

  const makeDb = (): IDBDatabase => {
    const db = {
      objectStoreNames: {
        contains: (name: string) => stores.has(name),
      },
      createObjectStore(name: string) {
        if (!stores.has(name)) stores.set(name, new Map());
        return makeStore(name, () => undefined);
      },
      transaction(storeNames: string | string[]) {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        for (const name of names) {
          if (!stores.has(name)) stores.set(name, new Map());
        }
        const tx: Partial<IDBTransaction> & {
          oncomplete: ((this: IDBTransaction, ev: Event) => unknown) | null;
        } = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore(name: string) {
            return makeStore(name, scheduleComplete);
          },
        };
        let scheduled = false;
        function scheduleComplete() {
          if (scheduled) return;
          scheduled = true;
          setTimeout(() => {
            tx.oncomplete?.call(tx as IDBTransaction, new Event("complete"));
          }, 0);
        }
        scheduleComplete();
        return tx as IDBTransaction;
      },
      close() {
        // No-op for in-memory fake IDB.
      },
    };
    return db as unknown as IDBDatabase;
  };

  const factory: Partial<IDBFactory> = {
    open() {
      const req: Partial<IDBOpenDBRequest> & {
        onupgradeneeded: ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null;
        onsuccess: ((this: IDBOpenDBRequest, ev: Event) => unknown) | null;
        result?: IDBDatabase;
      } = {
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        const db = makeDb();
        req.result = db;
        if (!stores.has("snapshots") || !stores.has("syncState")) {
          req.onupgradeneeded?.call(
            req as IDBOpenDBRequest,
            new Event("upgradeneeded") as IDBVersionChangeEvent
          );
        }
        req.onsuccess?.call(req as IDBOpenDBRequest, new Event("success"));
      });
      return req as IDBOpenDBRequest;
    },
  };

  return factory as IDBFactory;
}

describe("crm-temporal-db", () => {
  it("stores and reads scoped module snapshots and rejects stale dates or scopes", async () => {
    const idb = createFakeIdbFactory();
    const scopeA = buildTemporalScopeKey("user-1", "crm", "branch-1");
    const scopeB = buildTemporalScopeKey("user-2", "crm", "branch-1");

    await writeTemporalSnapshot(
      {
        scopeKey: scopeA,
        branchId: "branch-1",
        businessDate: "2026-12-20",
        moduleId: "crm-bookings",
        requestKey: "2026-12-20:daily",
        payload: { bookings: [{ id: "b-1" }] },
        cursorIso: "2026-12-20T04:00:00.000Z",
        updatedAtMs: 1_000_000,
      },
      idb
    );

    const hit = await readTemporalSnapshot<{ bookings: Array<{ id: string }> }>(
      {
        scopeKey: scopeA,
        businessDate: "2026-12-20",
        moduleId: "crm-bookings",
        requestKey: "2026-12-20:daily",
        nowMs: 1_010_000,
      },
      idb
    );
    expect(hit?.payload.bookings).toEqual([{ id: "b-1" }]);

    const wrongScope = await readTemporalSnapshot(
      {
        scopeKey: scopeB,
        businessDate: "2026-12-20",
        moduleId: "crm-bookings",
        requestKey: "2026-12-20:daily",
        nowMs: 1_010_000,
      },
      idb
    );
    expect(wrongScope).toBeNull();

    const wrongDate = await readTemporalSnapshot(
      {
        scopeKey: scopeA,
        businessDate: "2026-12-21",
        moduleId: "crm-bookings",
        requestKey: "2026-12-20:daily",
        nowMs: 1_010_000,
      },
      idb
    );
    expect(wrongDate).toBeNull();
  });

  it("prunes stale records and clears all data on logout", async () => {
    const idb = createFakeIdbFactory();
    const activeScope = buildTemporalScopeKey("user-1", "crm", "branch-1");
    const oldScope = buildTemporalScopeKey("user-old", "crm", "branch-1");

    await writeTemporalSnapshot(
      {
        scopeKey: activeScope,
        branchId: "branch-1",
        businessDate: "2026-12-20",
        moduleId: "crm-schedule",
        requestKey: "/api/crm/schedule?date=2026-12-20",
        payload: { staffRows: [] },
        updatedAtMs: 5_000,
      },
      idb
    );
    await writeTemporalSnapshot(
      {
        scopeKey: oldScope,
        branchId: "branch-1",
        businessDate: "2026-12-19",
        moduleId: "crm-schedule",
        requestKey: "/api/crm/schedule?date=2026-12-19",
        payload: { staffRows: [] },
        updatedAtMs: 5_000,
      },
      idb
    );
    await writeTemporalSyncState(
      {
        scopeKey: activeScope,
        branchId: "branch-1",
        businessDate: "2026-12-20",
        cursorIso: "2026-12-20T04:00:00.000Z",
        lastDeltaSyncAtMs: 5_000,
      },
      idb
    );

    await pruneStaleTemporalData(
      {
        scopeKey: activeScope,
        businessDate: "2026-12-20",
        nowMs: 10_000,
      },
      idb
    );

    expect(
      await readAllTemporalSnapshotsForScope(
        { scopeKey: activeScope, businessDate: "2026-12-20", nowMs: 10_000 },
        idb
      )
    ).toHaveLength(1);
    expect(
      await readAllTemporalSnapshotsForScope(
        { scopeKey: oldScope, businessDate: "2026-12-19", nowMs: 10_000 },
        idb
      )
    ).toHaveLength(0);
    expect(
      await readTemporalSyncState({ scopeKey: activeScope, businessDate: "2026-12-20" }, idb)
    ).not.toBeNull();

    await clearCrmTemporalDb(idb);
    expect(
      await readAllTemporalSnapshotsForScope(
        { scopeKey: activeScope, businessDate: "2026-12-20", nowMs: 10_000 },
        idb
      )
    ).toHaveLength(0);
    expect(
      await readTemporalSyncState({ scopeKey: activeScope, businessDate: "2026-12-20" }, idb)
    ).toBeNull();
  });
});
