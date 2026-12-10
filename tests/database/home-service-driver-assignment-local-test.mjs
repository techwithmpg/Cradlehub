import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const PG_MODULE_PATH =
  "E:/cradlehub/.worktrees/web-attendance-v2/.tmp/attendance-v2-postgres/node_modules/pg";
const PG_BIN_DIR =
  "E:/cradlehub/.worktrees/web-attendance-v2/.tmp/attendance-v2-postgres/node_modules/@embedded-postgres/windows-x64/native/bin";

const { Client } = require(PG_MODULE_PATH);
const ROOT = process.cwd();
const TMP_CLUSTER = path.join(ROOT, ".tmp", `pg-hs-assign-${process.pid}`);

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 55455;
      srv.close(() => resolve(port));
    });
  });
}

function readSql(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

async function waitForPostgres(port, dbName) {
  const deadline = Date.now() + 20_000;
  let lastErr = null;
  while (Date.now() < deadline) {
    const client = new Client({
      host: "127.0.0.1",
      port,
      user: "postgres",
      database: dbName,
    });
    try {
      await client.connect();
      await client.query("select 1");
      await client.end();
      return;
    } catch (err) {
      lastErr = err;
      await client.end().catch(() => {});
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw lastErr ?? new Error("PostgreSQL failed to start within timeout.");
}

async function withSession(poolConfig, claims, fn) {
  const client = new Client(poolConfig);
  await client.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query(
      "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)",
      [JSON.stringify(claims), claims.sub ?? ""]
    );
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

async function expectError(promise, substring) {
  try {
    await promise;
  } catch (err) {
    const msg = String(err?.message ?? err);
    assert.ok(msg.includes(substring), `Expected error containing "${substring}", got "${msg}"`);
    return;
  }
  assert.fail(`Expected failure containing "${substring}" but succeeded.`);
}

async function main() {
  if (!fs.existsSync(path.join(PG_BIN_DIR, "initdb.exe"))) {
    throw new Error(`Missing local PostgreSQL binary at ${PG_BIN_DIR}`);
  }

  fs.rmSync(TMP_CLUSTER, { recursive: true, force: true });
  fs.mkdirSync(TMP_CLUSTER, { recursive: true });

  const port = await freePort();
  const dataDir = path.join(TMP_CLUSTER, "data");

  execFileSync(
    path.join(PG_BIN_DIR, "initdb.exe"),
    ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"],
    { stdio: "ignore" }
  );

  const logFd = fs.openSync(path.join(TMP_CLUSTER, "pg.log"), "w");
  const pgProc = spawn(path.join(PG_BIN_DIR, "postgres.exe"), ["-D", dataDir, "-p", String(port)], {
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });

  const dbConfig = {
    host: "127.0.0.1",
    port,
    user: "postgres",
    database: "postgres",
  };

  try {
    await waitForPostgres(port, "postgres");
    const admin = new Client(dbConfig);
    await admin.connect();

    try {
      await admin.query(`
        do $$
        begin
          if not exists (select 1 from pg_roles where rolname = 'anon') then
            create role anon nologin;
          end if;
          if not exists (select 1 from pg_roles where rolname = 'authenticated') then
            create role authenticated nologin;
          end if;
          if not exists (select 1 from pg_roles where rolname = 'service_role') then
            create role service_role nologin bypassrls;
          end if;
        end $$;
        grant usage on schema public to anon, authenticated, service_role;
      `);

      await admin.query(readSql("tests/database/driver-unified-fixture.sql"));
      await admin.query(`
        alter table public.bookings
          add column if not exists order_id uuid,
          add column if not exists attendee_id uuid,
          add column if not exists type text default 'massage',
          add column if not exists end_time time default '11:30:00',
          add column if not exists home_service_tracking_status text default 'not_started',
          add column if not exists travel_buffer_mins integer,
          add column if not exists travel_started_at timestamptz,
          add column if not exists arrived_at timestamptz,
          add column if not exists session_started_at timestamptz,
          add column if not exists session_due_at timestamptz;
        alter table public.staff
          add column if not exists nickname text,
          add column if not exists metadata jsonb default '{}'::jsonb;
        alter table public.staff_location_snapshots
          add column if not exists metadata jsonb default '{}'::jsonb;
        alter table public.staff_location_snapshots add constraint sls_source_check
          check (source in ('gps', 'manual', 'system'));
        alter table public.bookings add constraint bookings_home_service_tracking_status_check
          check (home_service_tracking_status in ('not_started', 'awaiting_driver', 'ready', 'travel_started', 'arrived', 'session_started', 'completed'));
        alter table public.bookings alter column session_completion_source type text;

        create table if not exists public.staff_schedules (
          id uuid primary key default gen_random_uuid(),
          staff_id uuid not null references public.staff(id),
          day_of_week integer not null,
          shift_type text,
          start_time time,
          end_time time,
          is_active boolean default true,
          window_order integer,
          ends_next_day boolean default false
        );
        create table if not exists public.schedule_overrides (
          id uuid primary key default gen_random_uuid(),
          staff_id uuid not null references public.staff(id),
          override_date date not null,
          shift_type text,
          is_day_off boolean default false,
          start_time time,
          end_time time,
          ends_next_day boolean default false
        );
        create table if not exists public.blocked_times (
          id uuid primary key default gen_random_uuid(),
          staff_id uuid not null references public.staff(id),
          block_date date not null,
          start_time time not null,
          end_time time not null
        );
      `);

      await admin.query(`create database db_legacy`);
      const legacyAdmin = new Client({ ...dbConfig, database: "db_legacy" });
      await legacyAdmin.connect();
      try {
        await legacyAdmin.query(
          "grant usage on schema public to anon, authenticated, service_role"
        );
        await legacyAdmin.query(readSql("tests/database/driver-unified-fixture.sql"));
        await legacyAdmin.query(`
          alter table public.bookings
            add column if not exists order_id uuid,
            add column if not exists attendee_id uuid,
            add column if not exists type text default 'massage',
            add column if not exists end_time time default '11:30:00',
            add column if not exists home_service_tracking_status text default 'not_started',
            add column if not exists travel_buffer_mins integer;
          alter table public.staff
            add column if not exists nickname text,
            add column if not exists metadata jsonb default '{}'::jsonb;
          create table if not exists public.staff_schedules (
            id uuid primary key default gen_random_uuid(), staff_id uuid not null, day_of_week integer not null,
            shift_type text, start_time time, end_time time, is_active boolean default true, window_order integer, ends_next_day boolean default false
          );
          create table if not exists public.schedule_overrides (
            id uuid primary key default gen_random_uuid(), staff_id uuid not null, override_date date not null,
            shift_type text, is_day_off boolean default false, start_time time, end_time time, ends_next_day boolean default false
          );
          create table if not exists public.blocked_times (
            id uuid primary key default gen_random_uuid(), staff_id uuid not null, block_date date not null,
            start_time time not null, end_time time not null
          );
        `);
        // P0 Check: migration MUST compile, install, and run cleanly WITHOUT driver_unified_private schema!
        const migSqlCheck = readSql(
          "supabase/migrations/20261210140000_home_service_driver_assignment_integrity.sql"
        );
        await legacyAdmin.query(migSqlCheck);
        const legBranch = "10000000-0000-4000-8000-000000000099";
        const legCrmAuth = "20000000-0000-4000-8000-000000000099";
        const legCrmId = "30000000-0000-4000-8000-000000000099";
        const legDrvId = "30000000-0000-4000-8000-000000000098";
        const legBookId = "50000000-0000-4000-8000-000000000099";
        await legacyAdmin.query(`
          insert into public.branches(id, name) values ('${legBranch}', 'Legacy Branch');
          insert into public.staff(id, auth_user_id, branch_id, full_name, system_role, staff_type, is_active) values
            ('${legCrmId}', '${legCrmAuth}', '${legBranch}', 'Leg CRM', 'crm', 'staff', true),
            ('${legDrvId}', gen_random_uuid(), '${legBranch}', 'Leg Driver', 'driver', 'driver', true);
          insert into public.bookings(id, branch_id, delivery_type, status, start_time, end_time) values
            ('${legBookId}', '${legBranch}', 'home_service', 'confirmed', '10:00:00', '11:00:00');
        `);
        const legRes = await withSession(
          { ...dbConfig, database: "db_legacy" },
          { sub: legCrmAuth, role: "authenticated" },
          (c) =>
            c.query("select public.assign_home_service_driver_atomic($1, $2, $3) as res", [
              legBranch,
              [legBookId],
              legDrvId,
            ])
        );
        assert.equal(legRes.rows[0].res.ok, true);
        assert.equal(legRes.rows[0].res.unifiedJourneySynced, false);
        console.log(
          "[PASS] Clean-schema DDL check (compiles & executes without driver_unified_private)"
        );
      } finally {
        await legacyAdmin.end().catch(() => {});
      }

      await admin.query(readSql("supabase/operations/driver-unified-journeys.sql"));
      await admin.query(readSql("supabase/operations/driver-o4-journeys.sql"));

      // Apply exact migration twice? First apply sets DROP NOT NULL and 9-arg signature.
      const migrationSql = readSql(
        "supabase/migrations/20261210140000_home_service_driver_assignment_integrity.sql"
      );
      await admin.query(migrationSql);
      // Verify re-execution idempotency (second run must succeed cleanly with zero overloads).
      await admin.query(migrationSql);

      const fnCountRes = await admin.query(`
        select count(*)::int as cnt
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'assign_home_service_driver_atomic'
      `);
      assert.equal(fnCountRes.rows[0].cnt, 1, "Must leave exactly one function overload");

      const BRANCH_ID = "10000000-0000-4000-8000-000000000001";
      const OTHER_BRANCH_ID = "10000000-0000-4000-8000-000000000002";

      const CRM1_AUTH = "20000000-0000-4000-8000-000000000001";
      const CRM2_AUTH = "20000000-0000-4000-8000-000000000011";
      const DRV_A_AUTH = "20000000-0000-4000-8000-000000000002";
      const DRV_B_AUTH = "20000000-0000-4000-8000-000000000003";
      const OTHER_CRM_AUTH = "20000000-0000-4000-8000-000000000005";

      const CRM1_ID = "30000000-0000-4000-8000-000000000001";
      const CRM2_ID = "30000000-0000-4000-8000-000000000011";
      const DRV_MV_ID = "35614315-6688-4599-b234-60071945333e";
      const DRV_B_ID = "30000000-0000-4000-8000-000000000003";
      const TH1_ID = "30000000-0000-4000-8000-000000000004";
      const OTHER_CRM_ID = "30000000-0000-4000-8000-000000000007";

      const CUST_1 = "40000000-0000-4000-8000-000000000001";
      const CUST_2 = "40000000-0000-4000-8000-000000000002";
      const CUST_3 = "40000000-0000-4000-8000-000000000003";

      const SESS_A = "70000000-0000-4000-8000-000000000001";

      await admin.query(`
        insert into public.branches(id, name, latitude, longitude) values
          ('${BRANCH_ID}', 'Main Spa', 10.6765, 122.9509),
          ('${OTHER_BRANCH_ID}', 'Other Branch', 10.7375, 122.9675);

        insert into public.customers(id, full_name) values
          ('${CUST_1}', 'Customer One'),
          ('${CUST_2}', 'Customer Two'),
          ('${CUST_3}', 'Customer Three');

        insert into public.staff(id, auth_user_id, branch_id, full_name, nickname, system_role, staff_type, is_active, metadata) values
          ('${CRM1_ID}', '${CRM1_AUTH}', '${BRANCH_ID}', 'CRM One', 'CRM1', 'crm', 'staff', true, '{}'::jsonb),
          ('${CRM2_ID}', '${CRM2_AUTH}', '${BRANCH_ID}', 'CRM Two', 'CRM2', 'crm', 'staff', true, '{}'::jsonb),
          ('${DRV_MV_ID}', '${DRV_A_AUTH}', '${BRANCH_ID}', 'malcom patem', 'mv', 'driver', 'driver', true, '{"vehicle_capacity": 2}'::jsonb),
          ('${DRV_B_ID}', '${DRV_B_AUTH}', '${BRANCH_ID}', 'Driver Bravo', 'DrvB', 'driver', 'driver', true, '{"vehicle_capacity": 4}'::jsonb),
          ('${TH1_ID}', gen_random_uuid(), '${BRANCH_ID}', 'Therapist One', 'T1', 'therapist', 'therapist', true, '{}'::jsonb),
          ('${OTHER_CRM_ID}', '${OTHER_CRM_AUTH}', '${OTHER_BRANCH_ID}', 'Other CRM', 'OtherCRM', 'crm', 'staff', true, '{}'::jsonb);

        insert into auth.sessions(id, user_id) values ('${SESS_A}', '${DRV_A_AUTH}');
        insert into public.staff_shift_checkins(staff_id, branch_id, status, checked_out_at, is_test) values
          ('${DRV_MV_ID}', '${BRANCH_ID}', 'checked_in', null, false),
          ('${DRV_B_ID}', '${BRANCH_ID}', 'checked_in', null, false);

        insert into public.staff_schedules(staff_id, day_of_week, shift_type, start_time, end_time, is_active)
        select '${DRV_MV_ID}', d, 'single', '08:00:00', '22:00:00', true from generate_series(0, 6) as d;
        insert into public.staff_schedules(staff_id, day_of_week, shift_type, start_time, end_time, is_active)
        select '${DRV_B_ID}', d, 'single', '08:00:00', '22:00:00', true from generate_series(0, 6) as d;

        update driver_unified_private.control set enabled = true where id;
      `);

      const TODAY = (
        await admin.query("select (now() at time zone 'Asia/Manila')::date::text as d")
      ).rows[0].d;
      const FUTURE_S5 = (
        await admin.query("select ((now() at time zone 'Asia/Manila')::date + 2)::text as d")
      ).rows[0].d;
      const FUTURE_S6 = (
        await admin.query("select ((now() at time zone 'Asia/Manila')::date + 3)::text as d")
      ).rows[0].d;
      const FUTURE_S7 = (
        await admin.query("select ((now() at time zone 'Asia/Manila')::date + 4)::text as d")
      ).rows[0].d;
      const FUTURE_S8 = (
        await admin.query("select ((now() at time zone 'Asia/Manila')::date + 5)::text as d")
      ).rows[0].d;

      // Helper to seed a booking directly as superuser
      async function seedBooking(id, opts = {}) {
        const orderId = opts.orderId ?? null;
        const attendeeId = opts.attendeeId ?? null;
        const custId = opts.customerId ?? CUST_1;
        const start = opts.start ?? "10:00:00";
        const end = opts.end ?? "11:00:00";
        const bDate = opts.date ?? TODAY;
        const tracking = opts.tracking ?? "not_started";
        const branch = opts.branch ?? BRANCH_ID;
        const drv = opts.driverId ?? null;
        await admin.query(
          `insert into public.bookings(
             id, branch_id, order_id, attendee_id, staff_id, customer_id, driver_id,
             booking_date, start_time, end_time, status, booking_progress_status,
             delivery_type, home_service_tracking_status, travel_buffer_mins, metadata
           ) values (
             $1, $2, $3, $4, $5, $6, $7,
             $8::date, $9::time, $10::time, 'confirmed', 'not_started',
             'home_service', $11, 30,
             '{"home_service_address":{"lat":10.6800,"lng":122.9550,"full_address":"Bacolod City","barangay":"Mandalagan"}}'::jsonb
           )`,
          [id, branch, orderId, attendeeId, TH1_ID, custId, drv, bDate, start, end, tracking]
        );
      }

      // ── Auth & Security checks ─────────────────────────────────────────────────
      const B_SEC = crypto.randomUUID();
      await seedBooking(B_SEC);

      await expectError(
        (async () => {
          const anon = new Client(dbConfig);
          await anon.connect();
          try {
            await anon.query("begin");
            await anon.query("set local role anon");
            await anon.query("select public.assign_home_service_driver_atomic($1, $2, $3)", [
              BRANCH_ID,
              [B_SEC],
              DRV_MV_ID,
            ]);
          } finally {
            await anon.query("rollback").catch(() => {});
            await anon.end();
          }
        })(),
        "permission denied"
      );

      await expectError(
        withSession(dbConfig, { sub: DRV_A_AUTH, role: "authenticated" }, (c) =>
          c.query("select public.assign_home_service_driver_atomic($1, $2, $3)", [
            BRANCH_ID,
            [B_SEC],
            DRV_MV_ID,
          ])
        ),
        "crm_authorization_required"
      );

      await expectError(
        withSession(dbConfig, { sub: OTHER_CRM_AUTH, role: "authenticated" }, (c) =>
          c.query("select public.assign_home_service_driver_atomic($1, $2, $3)", [
            BRANCH_ID,
            [B_SEC],
            DRV_MV_ID,
          ])
        ),
        "branch_scope_mismatch"
      );
      console.log("[PASS] Security & branch authorization checks");

      // ── Scenario 1: Manual assignment vs manual assignment (concurrent conflicting slots) ──
      const S1_A = crypto.randomUUID();
      const S1_B = crypto.randomUUID();
      await seedBooking(S1_A, { start: "10:00:00", end: "11:00:00" });
      await seedBooking(S1_B, { start: "10:25:00", end: "11:25:00" });

      const s1Results = await Promise.allSettled([
        withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, null, true, null, $4)",
            [BRANCH_ID, [S1_A], DRV_MV_ID, "s1-req-a"]
          )
        ),
        withSession(dbConfig, { sub: CRM2_AUTH, role: "authenticated" }, (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, null, true, null, $4)",
            [BRANCH_ID, [S1_B], DRV_MV_ID, "s1-req-b"]
          )
        ),
      ]);
      const s1Ok = s1Results.filter((r) => r.status === "fulfilled");
      const s1Fail = s1Results.filter((r) => r.status === "rejected");
      assert.equal(s1Ok.length, 1, "Scenario 1: exactly 1 overlapping manual assignment must win");
      assert.equal(s1Fail.length, 1, "Scenario 1: competing manual assignment must fail");
      assert.match(String(s1Fail[0].reason.message), /driver_transport_window_conflict/);
      console.log("[PASS] Scenario 1: Manual vs Manual concurrent transport conflict");

      // ── Scenario 2: Manual assignment vs optimizer commitment (driver_o4_commit_plan lock sharing) ──
      const S2_O4 = crypto.randomUUID();
      const S2_MAN = crypto.randomUUID();
      await seedBooking(S2_O4, { start: "13:00:00", end: "14:00:00" });
      await seedBooking(S2_MAN, { start: "13:15:00", end: "14:15:00" });

      const c2O4 = new Client(dbConfig);
      await c2O4.connect();
      await c2O4.query("begin");
      await c2O4.query("set local role authenticated");
      await c2O4.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)",
        [JSON.stringify({ sub: CRM1_AUTH, role: "authenticated" }), CRM1_AUTH]
      );
      await c2O4.query("select public.driver_o4_commit_plan($1, $2)", [
        BRANCH_ID,
        {
          snapshotId: "snap-o4-s2",
          bookingUpdates: [
            {
              bookingId: S2_O4,
              vehicleJourneyId: crypto.randomUUID(),
              deliveryDriverId: DRV_B_ID,
              collectionDriverId: DRV_B_ID,
              stopOrder: 1,
              collectionDecision: "required",
            },
          ],
        },
      ]);

      const tStart = Date.now();
      let s2ManualErr = null;
      const s2ManualPromise = withSession(
        dbConfig,
        { sub: CRM2_AUTH, role: "authenticated" },
        (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, null, true, null, $4)",
            [BRANCH_ID, [S2_MAN], DRV_B_ID, "s2-man-req"]
          )
      ).catch((e) => {
        s2ManualErr = e;
      });

      // Hold the shared driver_o4_commit advisory lock briefly while Session 2 blocks waiting on it
      await new Promise((r) => setTimeout(r, 150));
      await c2O4.query("commit");
      await c2O4.end();
      await s2ManualPromise;
      const elapsed = Date.now() - tStart;
      assert.ok(
        elapsed >= 120,
        `Scenario 2: Manual RPC must block on shared driver_o4_commit lock (elapsed=${elapsed}ms)`
      );
      assert.ok(s2ManualErr && /driver_transport_window_conflict/.test(s2ManualErr.message));
      console.log("[PASS] Scenario 2: Manual vs Optimizer shared lock & conflict serialization");

      // ── Scenario 3: Assignment vs Unassignment + Unified Snapshot Access Revocation ──
      const S3_BOOKING = crypto.randomUUID();
      await seedBooking(S3_BOOKING, { date: TODAY, start: "15:00:00", end: "16:00:00" });

      await withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
        c.query(
          "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, null, true, null, $4)",
          [BRANCH_ID, [S3_BOOKING], DRV_MV_ID, "s3-assign"]
        )
      );

      // Verify MV sees S3_BOOKING in driver_unified_snapshot
      const mvSnapBefore = await withSession(
        dbConfig,
        { sub: DRV_A_AUTH, role: "authenticated" },
        (c) => c.query("select public.driver_unified_snapshot($1) as rows", [S3_BOOKING])
      );
      assert.equal(mvSnapBefore.rows[0].rows.length, 1, "MV should see trip after assignment");

      // Concurrent Unassign vs stale Reassign expecting DRV_MV_ID
      const s3Race = await Promise.allSettled([
        withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, null, null, true, $3, true, null, $4)",
            [BRANCH_ID, [S3_BOOKING], DRV_MV_ID, "s3-unassign"]
          )
        ),
        withSession(dbConfig, { sub: CRM2_AUTH, role: "authenticated" }, (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, $4, true, null, $5)",
            [BRANCH_ID, [S3_BOOKING], DRV_B_ID, DRV_MV_ID, "s3-reassign"]
          )
        ),
      ]);
      assert.equal(s3Race.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(s3Race.filter((r) => r.status === "rejected").length, 1);
      assert.match(
        String(s3Race.find((r) => r.status === "rejected").reason.message),
        /concurrent_assignment_modification/
      );

      // Now force clean unassign if CRM2 won the race, then assert MV snapshot access is revoked!
      const s3State = await admin.query(
        "select b.driver_id, j.driver_id as j_drv, j.delivery_driver_id, j.stage, j.reason from public.bookings b left join driver_unified_private.journeys j on j.booking_id = b.id where b.id = $1",
        [S3_BOOKING]
      );
      const currentDrv = s3State.rows[0].driver_id;
      if (currentDrv !== null) {
        await withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, null, null, true, $3, true, null, $4)",
            [BRANCH_ID, [S3_BOOKING], currentDrv, "s3-force-unassign"]
          )
        );
      }
      const afterUnassign = await admin.query(
        "select b.driver_id, b.metadata->'driver_collection'->'collectionDriverId' as meta_col_drv, j.driver_id as j_drv, j.delivery_driver_id, j.collection_driver_id, j.stage, j.reason from public.bookings b join driver_unified_private.journeys j on j.booking_id = b.id where b.id = $1",
        [S3_BOOKING]
      );
      assert.equal(afterUnassign.rows[0].driver_id, null);
      assert.equal(
        afterUnassign.rows[0].meta_col_drv,
        null,
        "Unassign must clear driver_collection.collectionDriverId in metadata"
      );
      assert.equal(afterUnassign.rows[0].j_drv, null);
      assert.equal(afterUnassign.rows[0].delivery_driver_id, null);
      assert.equal(afterUnassign.rows[0].collection_driver_id, null);
      assert.equal(afterUnassign.rows[0].stage, "review");
      assert.equal(afterUnassign.rows[0].reason, "driver_unassigned");

      const mvSnapAfter = await withSession(
        dbConfig,
        { sub: DRV_A_AUTH, role: "authenticated" },
        (c) => c.query("select public.driver_unified_snapshot($1) as rows", [S3_BOOKING])
      );
      assert.equal(
        mvSnapAfter.rows[0].rows.length,
        0,
        "Unassigned driver must immediately lose trip snapshot access"
      );
      console.log("[PASS] Scenario 3: Assignment vs Unassignment & snapshot access revocation");

      // ── Scenario 4: Assignment vs Journey Progression (pickup_enroute lock) ──
      const S4_BOOKING = crypto.randomUUID();
      await seedBooking(S4_BOOKING, { start: "17:00:00", end: "18:00:00" });
      await withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
        c.query("select public.assign_home_service_driver_atomic($1, $2, $3)", [
          BRANCH_ID,
          [S4_BOOKING],
          DRV_MV_ID,
        ])
      );

      // Driver starts pickup_enroute via canonical driver_unified_event
      await withSession(dbConfig, { sub: DRV_A_AUTH, role: "authenticated" }, (c) =>
        c.query("select public.driver_unified_event($1)", [
          {
            bookingId: S4_BOOKING,
            requestId: crypto.randomUUID(),
            expectedRevision: 1,
            action: "start",
            point: {
              lat: 10.6765,
              lng: 122.9509,
              accuracyMeters: 12,
              observedAt: new Date().toISOString(),
            },
          },
        ])
      );

      await expectError(
        withSession(dbConfig, { sub: CRM2_AUTH, role: "authenticated" }, (c) =>
          c.query("select public.assign_home_service_driver_atomic($1, $2, $3)", [
            BRANCH_ID,
            [S4_BOOKING],
            DRV_B_ID,
          ])
        ),
        "locked_delivery_leg_cannot_reassign"
      );
      console.log("[PASS] Scenario 4: Active journey leg blocks reassignment");

      // ── Scenario 5: Group assignment vs individual + CR-05 capacity & collection preservation ──
      const O_GRP = crypto.randomUUID();
      const B_GRP_1 = crypto.randomUUID();
      const B_GRP_2 = crypto.randomUUID();
      // Same customer CUST_1 across 2 treatment lines = 1 distinct passenger (fits capacity=2)
      await seedBooking(B_GRP_1, {
        date: FUTURE_S5,
        orderId: O_GRP,
        customerId: CUST_1,
        start: "18:30:00",
        end: "19:30:00",
      });
      await seedBooking(B_GRP_2, {
        date: FUTURE_S5,
        orderId: O_GRP,
        customerId: CUST_1,
        start: "18:30:00",
        end: "19:30:00",
      });

      // Seed existing pre-pickup collection approval on B_GRP_1 BEFORE reassignment
      const O_GRP_3 = crypto.randomUUID();
      const B_CAP_1 = crypto.randomUUID();
      const B_CAP_2 = crypto.randomUUID();
      const B_CAP_3 = crypto.randomUUID();
      // 3 distinct customers -> exceeds MV capacity=2
      await seedBooking(B_CAP_1, {
        date: FUTURE_S5,
        orderId: O_GRP_3,
        customerId: CUST_1,
        start: "20:45:00",
        end: "21:45:00",
      });
      await seedBooking(B_CAP_2, {
        date: FUTURE_S5,
        orderId: O_GRP_3,
        customerId: CUST_2,
        start: "20:45:00",
        end: "21:45:00",
      });
      await seedBooking(B_CAP_3, {
        date: FUTURE_S5,
        orderId: O_GRP_3,
        customerId: CUST_3,
        start: "20:45:00",
        end: "21:45:00",
      });

      await expectError(
        withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
          c.query("select public.assign_home_service_driver_atomic($1, $2, $3)", [
            BRANCH_ID,
            [B_CAP_1, B_CAP_2, B_CAP_3],
            DRV_MV_ID,
          ])
        ),
        "driver_pool_capacity_exceeded"
      );

      // Now race group [B_GRP_1, B_GRP_2] assign to MV vs single [B_GRP_1] assign to DRV_B
      const s5Race = await Promise.allSettled([
        withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, null, true, null, $4)",
            [BRANCH_ID, [B_GRP_1, B_GRP_2], DRV_MV_ID, "s5-group"]
          )
        ),
        withSession(dbConfig, { sub: CRM2_AUTH, role: "authenticated" }, (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, null, true, null, $4)",
            [BRANCH_ID, [B_GRP_1], DRV_B_ID, "s5-single"]
          )
        ),
      ]);
      assert.equal(s5Race.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(s5Race.filter((r) => r.status === "rejected").length, 1);

      // Verify collection preservation across reassignment (CR-05):
      // Pre-approve independent departure (`not_required`) on B_GRP_1/B_GRP_2 and then change delivery driver to DRV_B
      await withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
        c.query("select public.assign_home_service_driver_atomic($1, $2, $3)", [
          BRANCH_ID,
          [B_GRP_1, B_GRP_2],
          DRV_MV_ID,
        ])
      );
      await admin.query(
        `
        update driver_unified_private.journeys
        set collection_decision = 'not_required',
            collection_driver_id = '${DRV_MV_ID}',
            collection_approval_metadata = '{"decision":"not_required","source":"crm","approvedBy":"${CRM1_ID}"}'::jsonb
        where booking_id = any($1)
      `,
        [[B_GRP_1, B_GRP_2]]
      );
      await withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
        c.query("select public.assign_home_service_driver_atomic($1, $2, $3, null, true)", [
          BRANCH_ID,
          [B_GRP_1, B_GRP_2],
          DRV_B_ID,
        ])
      );
      const colPreserved = await admin.query(
        "select delivery_driver_id, collection_driver_id, collection_decision, collection_approval_metadata->>'approvedBy' as approved_by, vehicle_journey_id from driver_unified_private.journeys where booking_id = any($1)",
        [[B_GRP_1, B_GRP_2]]
      );
      assert.equal(colPreserved.rows.length, 2);
      assert.equal(
        colPreserved.rows[0].vehicle_journey_id,
        colPreserved.rows[1].vehicle_journey_id
      );
      for (const r of colPreserved.rows) {
        assert.equal(r.delivery_driver_id, DRV_B_ID);
        assert.equal(
          r.collection_driver_id,
          DRV_MV_ID,
          "Explicit collection driver must be preserved"
        );
        assert.equal(
          r.collection_decision,
          "not_required",
          "Approved collection decision must be preserved"
        );
        assert.equal(r.approved_by, CRM1_ID, "Collection approval metadata must be preserved");
      }
      const B_OUT_OF_SHIFT = crypto.randomUUID();
      await seedBooking(B_OUT_OF_SHIFT, { date: FUTURE_S5, start: "06:00:00", end: "07:00:00" });
      await expectError(
        withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
          c.query("select public.assign_home_service_driver_atomic($1, $2, $3)", [
            BRANCH_ID,
            [B_OUT_OF_SHIFT],
            DRV_MV_ID,
          ])
        ),
        "driver_not_scheduled_on_date"
      );

      // Deduplicated pool check: CUST_1 assigned on B_GRP_1 (line 1) + CUST_2 on B_GRP_2_C2 (line 2),
      // then adding B_GRP_3_SAME_C1 for ALREADY-assigned CUST_1 must stay at 2 distinct passengers (within MV capacity=2).
      const O_DEDUP = crypto.randomUUID();
      const B_D1 = crypto.randomUUID();
      const B_D2 = crypto.randomUUID();
      const B_D3 = crypto.randomUUID();
      await seedBooking(B_D1, {
        date: FUTURE_S5,
        orderId: O_DEDUP,
        customerId: CUST_1,
        start: "10:00:00",
        end: "11:00:00",
      });
      await seedBooking(B_D2, {
        date: FUTURE_S5,
        orderId: O_DEDUP,
        customerId: CUST_2,
        start: "10:00:00",
        end: "11:00:00",
      });
      await seedBooking(B_D3, {
        date: FUTURE_S5,
        orderId: O_DEDUP,
        customerId: CUST_1,
        start: "10:00:00",
        end: "11:00:00",
      });
      await withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
        c.query("select public.assign_home_service_driver_atomic($1, $2, $3)", [
          BRANCH_ID,
          [B_D1, B_D2],
          DRV_MV_ID,
        ])
      );
      const dedupRes = await withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
        c.query("select public.assign_home_service_driver_atomic($1, $2, $3) as res", [
          BRANCH_ID,
          [B_D3],
          DRV_MV_ID,
        ])
      );
      assert.equal(
        dedupRes.rows[0].res.ok,
        true,
        "Same customer additional line in pooled order must not double-count seat"
      );

      console.log(
        "[PASS] Scenario 5 + CR-05: Group vs Individual, distinct customer capacity & collection preservation"
      );

      // ── Scenario 6: Booking replay vs subsequent reassignment ──
      const S6_BOOKING = crypto.randomUUID();
      await seedBooking(S6_BOOKING, { date: FUTURE_S6, start: "08:30:00", end: "09:15:00" });
      await withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
        c.query(
          "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, null, true, null, $4)",
          [BRANCH_ID, [S6_BOOKING], DRV_MV_ID, "s6-init-req"]
        )
      );
      // CRM2 reassigns to DRV_B
      await withSession(dbConfig, { sub: CRM2_AUTH, role: "authenticated" }, (c) =>
        c.query(
          "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, $4, true, null, $5)",
          [BRANCH_ID, [S6_BOOKING], DRV_B_ID, DRV_MV_ID, "s6-reassign-req"]
        )
      );
      // Stale booking creation retry with old requestId arrives -> MUST reject, never revert DRV_B back to MV!
      await expectError(
        withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, null, true, null, $4)",
            [BRANCH_ID, [S6_BOOKING], DRV_MV_ID, "s6-init-req"]
          )
        ),
        "concurrent_assignment_modification"
      );
      const s6Check = await admin.query("select driver_id from public.bookings where id = $1", [
        S6_BOOKING,
      ]);
      assert.equal(s6Check.rows[0].driver_id, DRV_B_ID);
      console.log(
        "[PASS] Scenario 6: Stale booking replay never overwrites subsequent reassignment"
      );

      // ── Scenario 7: Transaction failure during group commitment leaves zero partial writes ──
      const B_PART_OK = crypto.randomUUID();
      const B_PART_LOCKED = crypto.randomUUID();
      await seedBooking(B_PART_OK, {
        date: FUTURE_S7,
        start: "12:00:00",
        end: "12:40:00",
        tracking: "not_started",
      });
      await seedBooking(B_PART_LOCKED, {
        date: FUTURE_S7,
        start: "12:00:00",
        end: "12:40:00",
        driverId: DRV_B_ID,
        tracking: "travel_started",
      });
      await expectError(
        withSession(dbConfig, { sub: CRM1_AUTH, role: "authenticated" }, (c) =>
          c.query("select public.assign_home_service_driver_atomic($1, $2, $3)", [
            BRANCH_ID,
            [B_PART_OK, B_PART_LOCKED],
            DRV_MV_ID,
          ])
        ),
        "locked_journey_cannot_reassign"
      );
      const s7Check = await admin.query(
        "select b.driver_id, (select count(*)::int from driver_unified_private.journeys j where j.booking_id = b.id) as j_cnt from public.bookings b where b.id = $1",
        [B_PART_OK]
      );
      assert.equal(
        s7Check.rows[0].driver_id,
        null,
        "Rolled-back group commit must leave B_PART_OK unassigned"
      );
      assert.equal(
        s7Check.rows[0].j_cnt,
        0,
        "Rolled-back group commit must leave zero partial journey rows"
      );
      console.log(
        "[PASS] Scenario 7: Failed group commit rolls back atomically with zero partial state"
      );

      // ── Scenario 8: Retry after successful commitment whose response was lost ──
      const S8_BOOKING = crypto.randomUUID();
      await seedBooking(S8_BOOKING, { date: FUTURE_S8, start: "21:00:00", end: "21:30:00" });
      const firstCall = await withSession(
        dbConfig,
        { sub: CRM1_AUTH, role: "authenticated" },
        (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, null, true, null, $4) as res",
            [BRANCH_ID, [S8_BOOKING], DRV_B_ID, "lost-resp-req-8"]
          )
      );
      assert.equal(firstCall.rows[0].res.idempotentReplay, false);

      const beforeCounts = await admin.query(
        "select (select revision from driver_unified_private.journeys where booking_id = $1) as rev, (select count(*)::int from driver_unified_private.events where booking_id = $1) as ev_cnt, (select count(*)::int from driver_unified_private.push where booking_id = $1) as push_cnt",
        [S8_BOOKING]
      );

      // Lost response retry arrives with identical requestId & original expectedDriverId=null
      const retryCall = await withSession(
        dbConfig,
        { sub: CRM1_AUTH, role: "authenticated" },
        (c) =>
          c.query(
            "select public.assign_home_service_driver_atomic($1, $2, $3, null, true, null, true, null, $4) as res",
            [BRANCH_ID, [S8_BOOKING], DRV_B_ID, "lost-resp-req-8"]
          )
      );
      assert.equal(retryCall.rows[0].res.ok, true);
      assert.equal(retryCall.rows[0].res.idempotentReplay, true);

      const afterCounts = await admin.query(
        "select (select revision from driver_unified_private.journeys where booking_id = $1) as rev, (select count(*)::int from driver_unified_private.events where booking_id = $1) as ev_cnt, (select count(*)::int from driver_unified_private.push where booking_id = $1) as push_cnt",
        [S8_BOOKING]
      );
      assert.deepEqual(
        afterCounts.rows[0],
        beforeCounts.rows[0],
        "Idempotent retry must not bump revision or duplicate events/push"
      );
      console.log(
        "[PASS] Scenario 8: Lost-response retry succeeds idempotently with zero duplicate side effects"
      );

      console.log("ALL 8 PG CONCURRENCY + SECURITY + MIGRATION TESTS PASSED!");
    } finally {
      await admin.end().catch(() => {});
    }
  } finally {
    try {
      execFileSync(
        path.join(PG_BIN_DIR, "pg_ctl.exe"),
        ["stop", "-D", dataDir, "-m", "immediate"],
        {
          stdio: "ignore",
        }
      );
    } catch {
      pgProc.kill();
    }
    fs.rmSync(TMP_CLUSTER, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("PG TEST FAILED:", err);
  process.exit(1);
});
