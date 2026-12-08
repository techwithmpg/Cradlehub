import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, relative } from "node:path";

const require = createRequire(import.meta.url);
const repo = resolve(import.meta.dirname, "../..");
const pgRoot = process.env.GATE3_PG_ROOT;
const workRoot = process.env.GATE3_PG_WORK;
if (!pgRoot || !workRoot || !existsSync(resolve(pgRoot, "node_modules/pg"))) {
  throw new Error("Set GATE3_PG_ROOT to the local embedded PostgreSQL package and GATE3_PG_WORK to a writable work directory.");
}
const { Client } = require(resolve(pgRoot, "node_modules/pg"));
const bin = resolve(pgRoot, "node_modules/@embedded-postgres/windows-x64/native/bin");
const tempRoot = resolve(workRoot);
mkdirSync(tempRoot, { recursive: true });
const runDir = mkdtempSync(resolve(tempRoot, "gate3-cash-pg-"));
const dataDir = resolve(runDir, "data");
const logFile = resolve(runDir, "postgres.log");
const port = 55467;
const binCall = (name, args) => execFileSync(resolve(bin, `${name}.exe`), args, { stdio: "ignore", windowsHide: true });
const dbConfig = { host: "127.0.0.1", port, user: "postgres", database: "postgres" };
const ids = Object.fromEntries(["branch", "otherBranch", "caller", "otherCaller", "outgoing", "incoming", "alternate", "crossBranch", "account", "session", "transaction"].map((key) => [key, randomUUID()]));
let started = false;
let client;

try {
  binCall("initdb", ["-D", dataDir, "-U", "postgres", "-A", "trust", "-E", "UTF8"]);
  binCall("pg_ctl", ["-D", dataDir, "-l", logFile, "-o", `-h 127.0.0.1 -p ${port}`, "start"]);
  started = true;
  client = new Client(dbConfig);
  await client.connect();
  await client.query(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    CREATE TABLE public.branches(id uuid PRIMARY KEY, is_active boolean DEFAULT true);
    CREATE TABLE public.staff(id uuid PRIMARY KEY, auth_user_id uuid, branch_id uuid, system_role text, staff_type text,
      is_active boolean DEFAULT true, full_name text, nickname text, archived_at timestamptz,
      merged_into_staff_id uuid);
    CREATE TABLE public.staff_shift_checkins(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), staff_id uuid,
      branch_id uuid, shift_date date, checked_in_at timestamptz, checked_out_at timestamptz,
      status text, is_test boolean DEFAULT false, clock_in_method text, clock_in_scan_event_id uuid);
    CREATE TABLE public.qr_scan_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), checkin_id uuid,
      staff_id uuid, branch_id uuid, scan_type text, action text, outcome text,
      is_test boolean DEFAULT false, created_at timestamptz);
    CREATE TABLE public.staff_schedules(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), staff_id uuid,
      day_of_week integer, shift_type text DEFAULT 'single', start_time time, end_time time,
      ends_next_day boolean, window_order integer, is_active boolean DEFAULT true);
    CREATE TABLE public.schedule_overrides(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), staff_id uuid,
      override_date date, is_day_off boolean DEFAULT false, shift_type text DEFAULT 'single',
      start_time time, end_time time, ends_next_day boolean);
    CREATE TABLE public.attendance_exceptions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      checkin_id uuid, status text, exception_type text, is_test boolean DEFAULT false);
    CREATE TABLE public.cash_sessions(id uuid PRIMARY KEY, branch_id uuid, status text,
      current_custodian_id uuid, opened_by uuid, opening_float numeric, cash_drawer_account_id uuid,
      opened_at timestamptz, updated_at timestamptz);
    CREATE TABLE public.financial_transactions(id uuid PRIMARY KEY, status text);
    CREATE TABLE public.financial_account_movements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      financial_account_id uuid, transaction_id uuid, amount numeric, created_at timestamptz);
    CREATE TABLE public.cash_session_handovers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      cash_session_id uuid, cash_drawer_account_id uuid, branch_id uuid, outgoing_custodian_id uuid,
      incoming_custodian_id uuid, expected_cash numeric, counted_cash numeric, variance numeric,
      notes text, recorded_by uuid, idempotency_key text UNIQUE, created_at timestamptz);
    CREATE TABLE public.fixture_branch_assignments(staff_id uuid, branch_id uuid, approved boolean);
    CREATE FUNCTION public.resolve_effective_attendance_branch(
      p_staff_id uuid, p_branch_id uuid, p_date date, p_is_test boolean
    ) RETURNS TABLE(allowed boolean, effective_branch_id uuid, source text)
    LANGUAGE sql STABLE AS $$
      SELECT EXISTS(SELECT 1 FROM public.staff s WHERE s.id = p_staff_id AND s.branch_id = p_branch_id)
        OR EXISTS(SELECT 1 FROM public.fixture_branch_assignments a
          WHERE a.staff_id = p_staff_id AND a.branch_id = p_branch_id AND a.approved),
             p_branch_id, 'home_branch'::text
    $$;
  `);
  await client.query(readFileSync(resolve(repo, "supabase/migrations/20261205170000_gate3_cash_handover_attendance.sql"), "utf8"));

  const today = (await client.query("SELECT (clock_timestamp() AT TIME ZONE 'Asia/Manila')::date AS day, EXTRACT(DOW FROM clock_timestamp() AT TIME ZONE 'Asia/Manila')::int AS dow, EXTRACT(HOUR FROM clock_timestamp() AT TIME ZONE 'Asia/Manila')::int AS hour")).rows[0];
  const activeStart = today.hour < 12 ? "00:00" : "12:00";
  const activeEnd = today.hour < 12 ? "12:00" : "23:59:59";
  const expiredStart = today.hour < 12 ? "13:00" : "00:00";
  const expiredEnd = today.hour < 12 ? "14:00" : "00:01";
  const addStaff = async (id, role, branch = ids.branch, auth = null) => client.query(
    "INSERT INTO public.staff(id, auth_user_id, branch_id, system_role, full_name) VALUES($1,$2,$3,$4,$5)",
    [id, auth, branch, role, `Fixture ${role}`]
  );
  await client.query("INSERT INTO public.branches(id) VALUES($1),($2)", [ids.branch, ids.otherBranch]);
  await addStaff(ids.caller, "crm", ids.branch, ids.caller);
  await addStaff(ids.otherCaller, "crm", ids.otherBranch, ids.otherCaller);
  await addStaff(ids.outgoing, "crm");
  await addStaff(ids.incoming, "crm");
  await addStaff(ids.crossBranch, "crm", ids.otherBranch);
  await addStaff(ids.alternate, "crm");
  await client.query("INSERT INTO public.cash_sessions(id,branch_id,status,current_custodian_id,opened_by,opening_float,cash_drawer_account_id,opened_at) VALUES($1,$2,'open',$3,$3,500,$4,clock_timestamp()-interval '1 day')", [ids.session, ids.branch, ids.outgoing, ids.account]);
  await client.query("INSERT INTO public.financial_transactions(id,status) VALUES($1,'posted')", [ids.transaction]);
  await client.query("INSERT INTO public.financial_account_movements(financial_account_id,transaction_id,amount,created_at) VALUES($1,$2,20,clock_timestamp())", [ids.account, ids.transaction]);

  const addCheckin = async (staffId, minutesAgo = 5, branch = ids.branch, date = today.day) => {
    const row = await client.query("INSERT INTO public.staff_shift_checkins(staff_id,branch_id,shift_date,checked_in_at,status,is_test,clock_in_method) VALUES($1,$2,$3,clock_timestamp()-($4::int * interval '1 minute'),'checked_in',false,'qr') RETURNING id,checked_in_at", [staffId, branch, date, minutesAgo]);
    const scan = await client.query("INSERT INTO public.qr_scan_events(checkin_id,staff_id,branch_id,scan_type,action,outcome,is_test,created_at) VALUES($1,$2,$3,'attendance','clock_in','success',false,$4) RETURNING id", [row.rows[0].id, staffId, branch, row.rows[0].checked_in_at]);
    await client.query("UPDATE public.staff_shift_checkins SET clock_in_scan_event_id=$2 WHERE id=$1", [row.rows[0].id, scan.rows[0].id]);
    return row.rows[0].id;
  };
  const eligible = async (staffId, at = null) => (await client.query(
    "SELECT public.cash_handover_staff_eligible($1,$2,COALESCE($3::timestamptz,clock_timestamp())) AS eligible",
    [staffId, ids.branch, at]
  )).rows[0].eligible;
  const schedule = async (staffId, start, end, overnight = false) => client.query(
    "INSERT INTO public.staff_schedules(staff_id,day_of_week,start_time,end_time,ends_next_day) VALUES($1,$2,$3,$4,$5)",
    [staffId, today.dow, start, end, overnight]
  );
  assert.equal(await eligible(ids.incoming), false, "absent replacement must fail");
  const currentCheckin = await addCheckin(ids.incoming);
  await schedule(ids.incoming, expiredStart, expiredEnd);
  assert.equal(await eligible(ids.incoming), false, "expired shift must fail");
  await client.query("DELETE FROM public.staff_schedules WHERE staff_id=$1", [ids.incoming]);
  await schedule(ids.incoming, activeStart, activeEnd);
  assert.equal(await eligible(ids.incoming), true, "current attendance and shift must pass");
  await client.query("UPDATE public.staff_shift_checkins SET clock_in_scan_event_id=NULL WHERE id=$1", [currentCheckin]);
  assert.equal(await eligible(ids.incoming), false, "a direct attendance row without a matched scan must fail");
  await client.query("UPDATE public.staff_shift_checkins SET clock_in_scan_event_id=(SELECT id FROM public.qr_scan_events WHERE checkin_id=$1) WHERE id=$1", [currentCheckin]);
  await addCheckin(ids.crossBranch);
  await schedule(ids.crossBranch, activeStart, activeEnd);
  assert.equal(await eligible(ids.crossBranch), false, "home branch mismatch without approval must fail");
  await client.query("INSERT INTO public.fixture_branch_assignments(staff_id,branch_id,approved) VALUES($1,$2,true)", [ids.crossBranch, ids.branch]);
  assert.equal(await eligible(ids.crossBranch), true, "approved receiving branch must be eligible");
  await client.query("INSERT INTO public.attendance_exceptions(checkin_id,status,exception_type) VALUES($1,'open','duplicate_scan')", [currentCheckin]);
  assert.equal(await eligible(ids.incoming), false, "active attendance conflict must fail");
  await client.query("DELETE FROM public.attendance_exceptions");
  await client.query("UPDATE public.staff_shift_checkins SET checked_in_at=clock_timestamp()-interval '20 hours' WHERE id=$1", [currentCheckin]);
  assert.equal(await eligible(ids.incoming), false, "stale open attendance must fail");
  await client.query("UPDATE public.staff_shift_checkins SET checked_in_at=clock_timestamp()-interval '5 minutes' WHERE id=$1", [currentCheckin]);
  const secondCheckin = await addCheckin(ids.incoming, 4, ids.otherBranch);
  assert.equal(await eligible(ids.incoming), false, "conflicting branch attendance must fail");
  await client.query("DELETE FROM public.staff_shift_checkins WHERE id=$1", [secondCheckin]);
  await client.query("INSERT INTO public.schedule_overrides(staff_id,override_date,start_time,end_time,ends_next_day) VALUES($1,$2,$3,$4,false)", [ids.alternate, today.day, activeStart, activeEnd]);
  await addCheckin(ids.alternate);
  assert.equal(await eligible(ids.alternate), true, "approved coverage override must pass");
  const overnightAt = "2026-12-06T01:00:00+08:00";
  assert.equal((await client.query("SELECT public.cash_handover_effective_shift($1,'2026-12-05'::date,$2::timestamptz) AS ok", [ids.incoming, overnightAt])).rows[0].ok, false);
  await client.query("INSERT INTO public.schedule_overrides(staff_id,override_date,start_time,end_time,ends_next_day) VALUES($1,'2026-12-05','22:00','06:00',true) ON CONFLICT DO NOTHING", [ids.incoming]);
  assert.equal((await client.query("SELECT public.cash_handover_effective_shift($1,'2026-12-05'::date,$2::timestamptz) AS ok", [ids.incoming, overnightAt])).rows[0].ok, true, "overnight override must pass after midnight");
  await client.query("DELETE FROM public.schedule_overrides WHERE staff_id=$1", [ids.incoming]);

  const signedIn = async (db) => {
    await db.query("SET ROLE authenticated");
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [ids.caller]);
  };
  const unauthorized = new Client(dbConfig);
  await unauthorized.connect();
  await unauthorized.query("SET ROLE authenticated");
  await assert.rejects(unauthorized.query("SELECT * FROM public.list_cash_handover_candidates($1)", [ids.branch]), /CASH_ROLE_UNAUTHORIZED/);
  await assert.rejects(unauthorized.query("SELECT public.handover_cash_session_atomic($1,$2,0,'test','unauthorized')", [ids.session, ids.incoming]), /AUTH_REQUIRED/);
  await unauthorized.end();
  const first = new Client(dbConfig);
  const second = new Client(dbConfig);
  await Promise.all([first.connect(), second.connect()]);
  await Promise.all([signedIn(first), signedIn(second)]);
  const key = `gate3-${randomUUID()}`;
  const handover = (db) => db.query("SELECT public.handover_cash_session_atomic($1,$2,0,$3,$4) AS result", [ids.session, ids.incoming, "Physical zero verified", key]);
  await client.query("UPDATE public.staff_shift_checkins SET clock_in_scan_event_id=NULL WHERE id=$1", [currentCheckin]);
  await assert.rejects(handover(first), /INCOMING_STAFF_NOT_ELIGIBLE/);
  await client.query("UPDATE public.staff_shift_checkins SET clock_in_scan_event_id=(SELECT id FROM public.qr_scan_events WHERE checkin_id=$1) WHERE id=$1", [currentCheckin]);
  await client.query("UPDATE public.staff_shift_checkins SET checked_out_at=clock_timestamp(),status='checked_out' WHERE id=$1", [currentCheckin]);
  await assert.rejects(handover(first), /INCOMING_STAFF_NOT_CLOCKED_IN/);
  await client.query("UPDATE public.staff_shift_checkins SET checked_out_at=NULL,status='checked_in' WHERE id=$1", [currentCheckin]);
  await client.query("UPDATE public.staff_schedules SET start_time=$2,end_time=$3 WHERE staff_id=$1", [ids.incoming, expiredStart, expiredEnd]);
  await assert.rejects(handover(first), /INCOMING_STAFF_NOT_ELIGIBLE/);
  await client.query("UPDATE public.staff_schedules SET start_time=$2,end_time=$3 WHERE staff_id=$1", [ids.incoming, activeStart, activeEnd]);
  const clockOutClient = new Client(dbConfig);
  await clockOutClient.connect();
  await clockOutClient.query("BEGIN");
  await clockOutClient.query("UPDATE public.staff_shift_checkins SET checked_out_at=clock_timestamp(),status='checked_out' WHERE id=$1", [currentCheckin]);
  const clockOutRace = handover(first);
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 75));
  await clockOutClient.query("COMMIT");
  await assert.rejects(clockOutRace, /INCOMING_STAFF_NOT_CLOCKED_IN/);
  await clockOutClient.end();
  await client.query("UPDATE public.staff_shift_checkins SET checked_out_at=NULL,status='checked_in' WHERE id=$1", [currentCheckin]);
  const [one, two] = await Promise.all([handover(first), handover(second)]);
  assert.deepEqual([one.rows[0].result.idempotentReplay, two.rows[0].result.idempotentReplay].sort(), [false, true]);
  assert.equal((await client.query("SELECT count(*)::int AS n FROM public.cash_session_handovers")).rows[0].n, 1);
  assert.equal((await client.query("SELECT current_custodian_id FROM public.cash_sessions WHERE id=$1", [ids.session])).rows[0].current_custodian_id, ids.incoming);
  assert.equal(Number(one.rows[0].result.countedCash), 0, "physical zero is valid");
  const otherBranchActor = new Client(dbConfig);
  await otherBranchActor.connect();
  await otherBranchActor.query("SET ROLE authenticated");
  await otherBranchActor.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [ids.otherCaller]);
  await assert.rejects(handover(otherBranchActor), /BRANCH_UNAUTHORIZED/);
  await otherBranchActor.end();
  await client.query("UPDATE public.cash_sessions SET status='closed' WHERE id=$1", [ids.session]);
  assert.equal((await handover(first)).rows[0].result.idempotentReplay, true, "authorized retry remains valid after session close");
  await Promise.all([first.end(), second.end()]);
  console.log("Gate 3.1 PostgreSQL handover fixture passed: attendance and scan provenance, expired/overnight/coverage shifts, approved interbranch duty, branch auth, zero count, concurrent handover and clock-out, replay and audit.");
} finally {
  if (client) await client.end().catch(() => {});
  if (started) binCall("pg_ctl", ["-D", dataDir, "-m", "immediate", "stop"]);
  const rel = relative(tempRoot, runDir);
  if (rel && !rel.startsWith("..") && !rel.includes(":")) rmSync(runDir, { recursive: true, force: true });
}
