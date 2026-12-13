// Standalone LOCAL PostgreSQL fixture. Never accepts a remote database URL.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const repo = resolve(import.meta.dirname, "../..");
const root = process.env.GATE3_PG_ROOT;
const work = process.env.GATE3_PG_WORK;
if (!root || !work || !existsSync(resolve(root, "node_modules/pg")))
  throw Error("Provide the isolated embedded PostgreSQL runtime and work directory.");
const require = createRequire(import.meta.url);
const { Client } = require(resolve(root, "node_modules/pg"));
mkdirSync(work, { recursive: true });
const run = mkdtempSync(resolve(work, "rc06-pg-"));
const data = resolve(run, "data");
const bin = resolve(root, "node_modules/@embedded-postgres/windows-x64/native/bin");
const call = (name, args) =>
  execFileSync(resolve(bin, `${name}.exe`), args, { windowsHide: true, stdio: "ignore" });
const clients = [];
let started = false;
let assertions = 0;
const check = (actual, expected, message) => {
  assert.deepEqual(actual, expected, message);
  assertions++;
};
const reject = async (promise, pattern) => {
  await assert.rejects(promise, pattern);
  assertions++;
};
async function connect(role = null, uid = null) {
  const db = new Client({
    host: "127.0.0.1",
    port: 55469,
    user: "postgres",
    database: "postgres",
    statement_timeout: 5000,
  });
  clients.push(db);
  await db.connect();
  if (role) {
    assert.ok(["authenticated", "service_role"].includes(role));
    await db.query(`SET ROLE ${role}`);
    await db.query(
      "SELECT set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role',$2,false)",
      [uid ?? "", role]
    );
  }
  return db;
}
try {
  call("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8"]);
  call("pg_ctl", [
    "-D",
    data,
    "-l",
    resolve(run, "postgres.log"),
    "-o",
    "-h 127.0.0.1 -p 55469",
    "start",
  ]);
  started = true;
  const db = await connect();
  // Reuse the established Gate 3 minimal synthetic table fixtures, not historical migrations.
  const original = readFileSync(
    resolve(repo, "tests/database/gate3-cash-handover-local.mjs"),
    "utf8"
  );
  const schema = original.match(/await client\.query\(`([\s\S]*?)`\);/)[1];
  await db.query(schema);
  await db.query(`
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.role',true) $$;
    GRANT USAGE ON SCHEMA auth TO authenticated,service_role;
    CREATE TABLE public.services(id uuid PRIMARY KEY,duration_minutes integer,buffer_before integer,buffer_after integer);
    CREATE TABLE public.branch_services(branch_id uuid,service_id uuid,is_active boolean,custom_duration_minutes integer);
    CREATE TABLE public.branch_resources(id uuid PRIMARY KEY,branch_id uuid,is_active boolean);
    CREATE TABLE public.workflow_tasks(workspace_scope text,task_type text,entity_type text,entity_id uuid,status text);
    CREATE TABLE public.bookings(id uuid PRIMARY KEY,branch_id uuid,staff_id uuid,service_id uuid,resource_id uuid,resource_bed_id uuid,
      status text,booking_progress_status text,delivery_type text,type text,session_started_at timestamptz,session_due_at timestamptz,
      session_duration_minutes_snapshot integer,booking_buffer_before_minutes_snapshot integer,booking_buffer_after_minutes_snapshot integer,
      session_extension_minutes_total integer,session_start_source text,session_started_by uuid,session_completed_at timestamptz,
      session_auto_completed_at timestamptz,session_completion_source text,updated_at timestamptz);
    -- Auth and attendance-branch dependencies are minimal fixture implementations.
    CREATE FUNCTION public.service_session_actor_allowed(p_staff uuid,p_branch uuid,p_actor uuid)
    RETURNS TABLE(actor_staff_id uuid,allowed boolean) LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT s.id, auth.role()='service_role' OR s.id=p_staff OR s.system_role='owner'
        OR (s.branch_id=p_branch AND s.system_role IN ('crm','manager'))
      FROM public.staff s WHERE (s.auth_user_id=auth.uid() OR (auth.role()='service_role' AND s.id=p_actor))
        AND s.is_active AND s.archived_at IS NULL AND s.merged_into_staff_id IS NULL LIMIT 1
    $$;
  `);
  const migration = readFileSync(
    resolve(
      repo,
      "supabase/migrations/20261213001625_web_rc06_cash_handover_service_start_guards.sql"
    )
  );
  check(
    createHash("md5").update(migration).digest("hex"),
    "468dff3b4d13e09b565765da3858c812",
    "Exact installed SQL bytes"
  );
  const baseline = JSON.parse(
    readFileSync(resolve(repo, "tests/database/fixtures/rc06-pre-repair-functions.json"), "utf8")
  );
  for (const fn of baseline) {
    await db.query(fn.definition);
    check(
      (
        await db.query(
          "SELECT md5(pg_get_functiondef(oid)) AS md5 FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=$1",
          [fn.name]
        )
      ).rows[0].md5,
      fn.md5,
      "Authoritative pre-repair definition"
    );
  }
  await db.query(migration.toString("utf8"));
  const ids = Object.fromEntries(
    [
      "branch",
      "other",
      "actor",
      "otherActor",
      "incoming",
      "outgoing",
      "provider",
      "session",
      "account",
      "transaction",
      "room",
      "bed",
      "service",
    ].map((key) => [key, randomUUID()])
  );
  await db.query("INSERT INTO public.branches(id) VALUES($1),($2)", [ids.branch, ids.other]);
  for (const [key, role, branch] of [
    ["actor", "crm", ids.branch],
    ["otherActor", "crm", ids.other],
    ["incoming", "crm", ids.branch],
    ["outgoing", "crm", ids.branch],
    ["provider", "therapist", ids.branch],
  ]) {
    await db.query(
      "INSERT INTO public.staff(id,auth_user_id,branch_id,system_role,staff_type,full_name) VALUES($1,$1,$2,$3,$3,$4)",
      [ids[key], branch, role, `Fixture ${key}`]
    );
  }
  await db.query(
    "INSERT INTO public.cash_sessions(id,branch_id,status,current_custodian_id,opened_by,opening_float,cash_drawer_account_id,opened_at) VALUES($1,$2,'open',$3,$3,500,$4,clock_timestamp()-interval '1 day')",
    [ids.session, ids.branch, ids.outgoing, ids.account]
  );
  await db.query("INSERT INTO public.financial_transactions VALUES($1,'posted');", [
    ids.transaction,
  ]);
  await db.query(
    "INSERT INTO public.financial_account_movements(financial_account_id,transaction_id,amount,created_at) VALUES($1,$2,20,clock_timestamp())",
    [ids.account, ids.transaction]
  );
  const eligible = async () =>
    (
      await db.query("SELECT public.cash_handover_staff_eligible($1,$2,clock_timestamp()) AS ok", [
        ids.incoming,
        ids.branch,
      ])
    ).rows[0].ok;
  check(await eligible(), false, "No attendance rejected");
  async function attendance(id) {
    const {
      rows: [c],
    } = await db.query(
      "INSERT INTO public.staff_shift_checkins(staff_id,branch_id,shift_date,checked_in_at,status,is_test,clock_in_method) VALUES($1,$2,(clock_timestamp() AT TIME ZONE 'Asia/Manila')::date,clock_timestamp()-interval '1 minute','checked_in',false,'qr') RETURNING *",
      [id, ids.branch]
    );
    const {
      rows: [scan],
    } = await db.query(
      "INSERT INTO public.qr_scan_events(checkin_id,staff_id,branch_id,scan_type,action,outcome,created_at) VALUES($1,$2,$3,'attendance','clock_in','success',$4) RETURNING id",
      [c.id, id, ids.branch, c.checked_in_at]
    );
    await db.query("UPDATE public.staff_shift_checkins SET clock_in_scan_event_id=$2 WHERE id=$1", [
      c.id,
      scan.id,
    ]);
    return c;
  }
  const incomingCheckin = await attendance(ids.incoming);
  const providerCheckin = await attendance(ids.provider);
  for (const id of [ids.incoming, ids.provider])
    await db.query(
      "INSERT INTO public.schedule_overrides(staff_id,override_date,start_time,end_time,ends_next_day) VALUES($1,(clock_timestamp() AT TIME ZONE 'Asia/Manila')::date,CASE WHEN EXTRACT(HOUR FROM clock_timestamp() AT TIME ZONE 'Asia/Manila')<12 THEN '00:00'::time ELSE '12:00'::time END,CASE WHEN EXTRACT(HOUR FROM clock_timestamp() AT TIME ZONE 'Asia/Manila')<12 THEN '12:00'::time ELSE '23:59:59'::time END,false)",
      [id]
    );
  check(await eligible(), true, "Approved override and QR attendance eligible");
  await db.query(
    "INSERT INTO public.staff_schedules(staff_id,day_of_week,start_time,end_time,ends_next_day) SELECT staff_id,EXTRACT(DOW FROM override_date)::integer,start_time,end_time,ends_next_day FROM public.schedule_overrides WHERE staff_id=$1 AND override_date=(clock_timestamp() AT TIME ZONE 'Asia/Manila')::date",
    [ids.incoming]
  );
  await db.query("DELETE FROM public.schedule_overrides WHERE staff_id=$1", [ids.incoming]);
  check(await eligible(), true, "Weekly schedule eligible");
  await db.query(
    "INSERT INTO public.schedule_overrides(staff_id,override_date,is_day_off,start_time,end_time) VALUES($1,(clock_timestamp() AT TIME ZONE 'Asia/Manila')::date,true,'00:00','01:00')",
    [ids.incoming]
  );
  check(await eligible(), false, "Day-off override supersedes weekly schedule");
  await db.query("DELETE FROM public.schedule_overrides WHERE staff_id=$1", [ids.incoming]);
  await db.query("UPDATE public.staff_shift_checkins SET is_test=true WHERE id=$1", [
    incomingCheckin.id,
  ]);
  check(await eligible(), false, "Test attendance rejected");
  await db.query("UPDATE public.staff_shift_checkins SET is_test=false WHERE id=$1", [
    incomingCheckin.id,
  ]);
  const duplicate = await attendance(ids.incoming);
  check(await eligible(), false, "Duplicate attendance rejected");
  await db.query("DELETE FROM public.staff_shift_checkins WHERE id=$1", [duplicate.id]);
  await db.query("UPDATE public.staff SET branch_id=$2 WHERE id=$1", [ids.incoming, ids.other]);
  await db.query("INSERT INTO public.fixture_branch_assignments VALUES($1,$2,true)", [
    ids.incoming,
    ids.branch,
  ]);
  check(await eligible(), false, "Assistance does not broaden financial home-branch custody");
  await db.query("UPDATE public.staff SET branch_id=$2 WHERE id=$1", [ids.incoming, ids.branch]);
  await db.query(
    "INSERT INTO public.attendance_exceptions(checkin_id,status,exception_type) VALUES($1,'open','duplicate_scan')",
    [incomingCheckin.id]
  );
  check(await eligible(), false, "Exception rejected");
  await db.query("DELETE FROM public.attendance_exceptions");
  await db.query(
    "INSERT INTO public.schedule_overrides(staff_id,override_date,start_time,end_time,ends_next_day) VALUES($1,'2026-12-05','22:00','06:00',true)",
    [ids.incoming]
  );
  check(
    (
      await db.query(
        "SELECT public.cash_handover_effective_shift($1,'2026-12-05','2026-12-06T01:00:00+08:00') AS ok",
        [ids.incoming]
      )
    ).rows[0].ok,
    true,
    "Overnight shift"
  );
  await db.query(
    "UPDATE public.staff_shift_checkins SET shift_date='2026-12-05',checked_in_at='2026-12-06T00:30:00+08:00' WHERE id=$1",
    [incomingCheckin.id]
  );
  await db.query(
    "UPDATE public.qr_scan_events SET created_at='2026-12-06T00:30:00+08:00' WHERE checkin_id=$1",
    [incomingCheckin.id]
  );
  check(
    (
      await db.query(
        "SELECT public.cash_handover_staff_eligible($1,$2,'2026-12-06T01:00:00+08:00') AS ok",
        [ids.incoming, ids.branch]
      )
    ).rows[0].ok,
    true,
    "Overnight attendance and QR eligible after midnight"
  );
  await db.query(
    "UPDATE public.staff_shift_checkins SET shift_date=$2,checked_in_at=$3 WHERE id=$1",
    [incomingCheckin.id, incomingCheckin.shift_date, incomingCheckin.checked_in_at]
  );
  await db.query("UPDATE public.qr_scan_events SET created_at=$2 WHERE checkin_id=$1", [
    incomingCheckin.id,
    incomingCheckin.checked_in_at,
  ]);
  const actor = await connect("authenticated", ids.actor);
  const otherActor = await connect("authenticated", ids.otherActor);
  check(
    (
      await actor.query("SELECT * FROM public.list_cash_handover_candidates($1)", [ids.branch])
    ).rows.map((r) => r.id),
    [ids.incoming],
    "Canonical candidate listing"
  );
  const key = randomUUID();
  const handover = (connection, attempt = key) =>
    connection.query(
      "SELECT public.handover_cash_session_atomic($1,$2,495,'Count verified',$3) AS result",
      [ids.session, ids.incoming, attempt]
    );
  const lock = await connect();
  await lock.query("BEGIN");
  await lock.query(
    "UPDATE public.staff_shift_checkins SET checked_out_at=clock_timestamp(),status='checked_out' WHERE id=$1",
    [incomingCheckin.id]
  );
  await reject(handover(actor), { code: "55P03" });
  await lock.query("COMMIT");
  await reject(handover(actor), /INCOMING_STAFF_NOT_CLOCKED_IN/);
  await db.query(
    "UPDATE public.staff_shift_checkins SET checked_out_at=NULL,status='checked_in' WHERE id=$1",
    [incomingCheckin.id]
  );
  const sameActor = await connect("authenticated", ids.actor);
  const concurrent = await Promise.all([handover(actor), handover(sameActor)]);
  check(
    concurrent.map((r) => r.rows[0].result.idempotentReplay).sort(),
    [false, true],
    "Concurrent handovers serialize to one operation and one replay"
  );
  const first = concurrent[0].rows[0].result;
  check(
    [Number(first.expectedCash), Number(first.countedCash), Number(first.variance)],
    [520, 495, -25],
    "Authoritative cash and variance"
  );
  check((await handover(actor)).rows[0].result.idempotentReplay, true, "Same-payload replay");
  await reject(
    actor.query("SELECT public.handover_cash_session_atomic($1,$2,490,'Count verified',$3)", [
      ids.session,
      ids.incoming,
      key,
    ]),
    /IDEMPOTENCY_PAYLOAD_MISMATCH/
  );
  await reject(handover(otherActor), /BRANCH_UNAUTHORIZED/);
  check(
    (await db.query("SELECT count(*)::int AS n FROM public.cash_session_handovers")).rows[0].n,
    1,
    "One custody audit"
  );
  await db.query("INSERT INTO public.services VALUES($1,60,5,10)", [ids.service]);
  await db.query("INSERT INTO public.branch_resources VALUES($1,$2,true)", [ids.room, ids.branch]);
  async function booking() {
    const id = randomUUID();
    await db.query(
      "INSERT INTO public.bookings(id,branch_id,staff_id,service_id,resource_id,resource_bed_id,status,booking_progress_status) VALUES($1,$2,$3,$4,$5,$6,'confirmed','checked_in')",
      [id, ids.branch, ids.provider, ids.service, ids.room, ids.bed]
    );
    return id;
  }
  const start = (connection, id, source = "crm") =>
    connection.query("SELECT public.start_booking_service_session($1,$2,$3,$4) AS result", [
      id,
      source,
      ids.actor,
      ids.room,
    ]);
  const normal = await booking();
  for (const source of [null, "", "bogus"])
    await reject(start(actor, normal, source), /SOURCE_INVALID/);
  await reject(start(actor, normal, "system_recovery"), /RECOVERY_NOT_AUTHORIZED/);
  await lock.query("BEGIN");
  await lock.query("UPDATE public.staff SET full_name=full_name WHERE id=$1", [ids.provider]);
  await reject(start(actor, normal), { code: "55P03" });
  await lock.query("ROLLBACK");
  await lock.query("BEGIN");
  await lock.query(
    "UPDATE public.staff_shift_checkins SET checked_out_at=clock_timestamp(),status='checked_out' WHERE id=$1",
    [providerCheckin.id]
  );
  await reject(start(actor, normal), { code: "55P03" });
  await lock.query("COMMIT");
  await reject(start(actor, normal), /SERVICE_PROVIDER_NOT_CLOCKED_IN/);
  const service = await connect("service_role");
  const recoveryBooking = await booking();
  check(
    (await start(service, recoveryBooking, "system_recovery")).rows[0].result.already_started,
    false,
    "Trusted recovery"
  );
  await db.query(
    "UPDATE public.staff_shift_checkins SET checked_out_at=NULL,status='checked_in' WHERE id=$1",
    [providerCheckin.id]
  );
  await db.query(
    "INSERT INTO public.workflow_tasks VALUES('utility','room_turnover','branch_resource',$1,'open')",
    [ids.room]
  );
  await reject(start(actor, normal), /ROOM_IN_TURNOVER/);
  await db.query("DELETE FROM public.workflow_tasks");
  const initial = (await start(actor, normal)).rows[0].result;
  check(initial.already_started, false, "Valid provider service start");
  check(
    [initial.duration_minutes, initial.buffer_before_minutes, initial.buffer_after_minutes],
    [60, 5, 10],
    "Timing and turnover snapshots"
  );
  check((new Date(initial.due_at) - new Date(initial.started_at)) / 60000, 60, "Exact duration");
  check(
    (
      await db.query("SELECT resource_id,resource_bed_id FROM public.bookings WHERE id=$1", [
        normal,
      ])
    ).rows[0],
    { resource_id: ids.room, resource_bed_id: ids.bed },
    "Room and bed preserved"
  );
  await db.query(
    "UPDATE public.staff_shift_checkins SET checked_out_at=clock_timestamp(),status='checked_out' WHERE id=$1",
    [providerCheckin.id]
  );
  const replay = (await start(actor, normal)).rows[0].result;
  check(
    [replay.already_started, replay.started_at],
    [true, initial.started_at],
    "Already-started replay preserves time after clock-out"
  );
  console.log(
    JSON.stringify({
      target: "LOCAL",
      postgres: "17.6",
      assertions,
      passed: true,
      productionConnections: 0,
      scope:
        "exact repaired SQL with synthetic schema/auth/branch dependencies; not full Supabase RLS or canonical clock-out acceptance",
    })
  );
} finally {
  for (const client of clients) await client.end().catch(() => {});
  if (started) call("pg_ctl", ["-D", data, "-m", "fast", "stop"]);
  // Preserve the disposable fixture directory as evidence; never clean recovery material.
}
