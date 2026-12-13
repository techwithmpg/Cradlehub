// LOCAL PostgreSQL acceptance of captured production contracts; no remote DSN or env files.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const repo = resolve(import.meta.dirname, "../..");
const root = process.env.GATE3_PG_ROOT;
const work = process.env.GATE3_PG_WORK;
if (!root || !work) throw Error("Provide the restored isolated PostgreSQL runtime/work directory.");
const require = createRequire(import.meta.url);
const { Client } = require(resolve(root, "node_modules/pg"));
const snapshot = JSON.parse(
  readFileSync(resolve(repo, "tests/database/fixtures/rc06-acceptance-contracts.json"), "utf8")
);
mkdirSync(work, { recursive: true });
const run = mkdtempSync(resolve(work, "rc06-roles-"));
const data = resolve(run, "data");
const bin = resolve(root, "node_modules/@embedded-postgres/windows-x64/native/bin");
const call = (name, args) =>
  execFileSync(resolve(bin, `${name}.exe`), args, { windowsHide: true, stdio: "ignore" });
const clients = [];
let started = false;
let assertions = 0;
const check = (a, b, label) => {
  assert.deepEqual(a, b, label);
  assertions++;
};
const reject = async (p, pattern) => {
  await assert.rejects(p, pattern);
  assertions++;
};
const qi = (s) => '"' + s.replaceAll('"', '""') + '"';
async function connect(role = null, uid = "") {
  const c = new Client({
    host: "127.0.0.1",
    port: 55470,
    user: "postgres",
    database: "postgres",
    statement_timeout: 5000,
  });
  clients.push(c);
  await c.connect();
  if (role) {
    assert.ok(["anon", "authenticated", "service_role"].includes(role));
    await c.query(`SET ROLE ${role}`);
    await c.query(
      "SELECT set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role',$2,false)",
      [uid, role]
    );
  }
  return c;
}
try {
  call("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8"]);
  call("pg_ctl", [
    "-D",
    data,
    "-l",
    resolve(run, "postgres.log"),
    "-o",
    "-h 127.0.0.1 -p 55470",
    "start",
  ]);
  started = true;
  const db = await connect();
  await db.query(readFileSync(resolve(repo, "tests/database/attendance-v2-fixture.sql"), "utf8"));
  await db.query(`
    CREATE SCHEMA auth; CREATE SCHEMA cradle_bed_private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.role',true) $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    GRANT USAGE ON SCHEMA cradle_bed_private TO service_role;
    ALTER TABLE staff ADD COLUMN nickname text;
    ALTER TABLE staff_devices ADD COLUMN device_fingerprint_hash text, ADD COLUMN status text DEFAULT 'active', ADD COLUMN trusted_after timestamptz DEFAULT '2026-01-01Z', ADD COLUMN revoked_at timestamptz;
    ALTER TABLE attendance_settings ADD COLUMN clock_out_late_grace_minutes integer DEFAULT 15;
    ALTER TABLE staff_schedules ADD COLUMN day_of_week integer, ADD COLUMN start_time time, ADD COLUMN shift_type text DEFAULT 'single', ADD COLUMN window_order integer;
    ALTER TABLE schedule_overrides ADD COLUMN start_time time, ADD COLUMN shift_type text DEFAULT 'single';
    ALTER TABLE services ADD COLUMN buffer_before integer DEFAULT 0, ADD COLUMN buffer_after integer DEFAULT 0;
    ALTER TABLE bookings ADD COLUMN type text DEFAULT 'appointment',ADD COLUMN resource_id uuid,ADD COLUMN resource_bed_id uuid,ADD COLUMN attendee_id uuid,ADD COLUMN order_id uuid,
      ADD COLUMN hold_expires_at timestamptz,ADD COLUMN booking_buffer_before_minutes_snapshot integer,ADD COLUMN booking_buffer_after_minutes_snapshot integer,
      ADD COLUMN session_extension_minutes_total integer,ADD COLUMN session_start_source text,ADD COLUMN session_started_by uuid,
      ADD COLUMN session_auto_completed_at timestamptz,ADD COLUMN session_completion_source text,ADD COLUMN updated_at timestamptz DEFAULT now();
    CREATE TABLE branch_services(branch_id uuid,service_id uuid,is_active boolean,custom_duration_minutes integer);
    CREATE TABLE branch_resources(id uuid PRIMARY KEY,branch_id uuid,type text DEFAULT 'room',is_active boolean DEFAULT true,capacity integer DEFAULT 2,name text,sort_order integer DEFAULT 0);
    CREATE TABLE branch_resource_beds(id uuid PRIMARY KEY,resource_id uuid REFERENCES branch_resources(id),bed_number integer CHECK(bed_number>0),UNIQUE(resource_id,bed_number));
    ALTER TABLE bookings ADD FOREIGN KEY(resource_bed_id) REFERENCES branch_resource_beds(id) ON DELETE SET NULL;
    CREATE TABLE scheduling_rules(branch_id uuid PRIMARY KEY,room_reset_buffer_minutes integer DEFAULT 10);
    ALTER TABLE workflow_tasks ADD COLUMN assigned_to_staff_id uuid;
    CREATE TABLE staff_assistance_assignments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),staff_id uuid,status text,completed_at timestamptz,updated_at timestamptz);
    ALTER TABLE cash_sessions ADD COLUMN opening_float numeric,ADD COLUMN cash_drawer_account_id uuid,ADD COLUMN opened_at timestamptz DEFAULT now(),ADD COLUMN updated_at timestamptz;
    ALTER TABLE cash_session_handovers ADD COLUMN cash_drawer_account_id uuid,ADD COLUMN incoming_custodian_id uuid,ADD COLUMN expected_cash numeric,
      ADD COLUMN counted_cash numeric,ADD COLUMN variance numeric,ADD COLUMN notes text,ADD COLUMN recorded_by uuid,ADD COLUMN idempotency_key text UNIQUE;
    CREATE TABLE financial_transactions(id uuid PRIMARY KEY,status text);
    CREATE TABLE financial_account_movements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),financial_account_id uuid,transaction_id uuid,amount numeric,created_at timestamptz);
  `);
  // Add missing dependency columns with their captured types; no production constraints/data are imported.
  for (const c of snapshot.columns)
    await db.query(
      `ALTER TABLE public.${qi(c.table_name)} ADD COLUMN IF NOT EXISTS ${qi(c.name)} ${c.type}`
    );
  await db.query(
    "GRANT SELECT ON branch_resource_beds,branch_resources,scheduling_rules TO service_role"
  );
  const priority = (f) =>
    f.name === "resolve_effective_attendance_branch"
      ? 1
      : f.name === "crm_booking_row_blocks_availability"
        ? 2
        : f.name === "bed_block_reason"
          ? 3
          : 4;
  for (const f of [...snapshot.functions].sort(
    (a, b) => priority(a) - priority(b) || b.definition.length - a.definition.length
  )) {
    await db.query(f.definition);
  }
  for (const f of snapshot.acls.functions) {
    const {
      rows: [row],
    } = await db.query(
      "SELECT p.oid::regprocedure::text AS signature,md5(pg_get_functiondef(p.oid)) AS md5 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.proname=$2 AND pg_get_function_identity_arguments(p.oid)=$3",
      [f.schema, f.name, f.args]
    );
    assert.ok(row, `Missing captured ${f.name}`);
    const candidates = snapshot.functions.filter(
      (x) => x.name === f.name && (x.schema ?? "public") === f.schema
    );
    const expected =
      candidates.length === 1
        ? candidates[0]
        : candidates.find(
            (x) =>
              x.definition
                .slice(x.definition.indexOf("(") + 1, x.definition.indexOf("\n RETURNS"))
                .split(",").length === f.args.split(",").length
          );
    assert.ok(expected, `Missing expected checksum for ${f.name}`);
    check(row.md5, expected.md5, "Captured function definition checksum");
    await db.query(
      `REVOKE ALL ON FUNCTION ${row.signature} FROM PUBLIC,anon,authenticated,service_role`
    );
    for (const role of ["anon", "authenticated", "service_role"])
      if (f[role]) await db.query(`GRANT EXECUTE ON FUNCTION ${row.signature} TO ${role}`);
  }
  for (const role of snapshot.acls.roles)
    await db.query(`ALTER ROLE ${qi(role.name)} ${role.bypass ? "BYPASSRLS" : "NOBYPASSRLS"}`);
  for (const g of snapshot.grants)
    await db.query(`GRANT ${g.privilege_type} ON public.${qi(g.table_name)} TO ${qi(g.grantee)}`);
  await db.query("GRANT SELECT ON staff TO authenticated");
  for (const table of ["staff", "bookings", "cash_sessions", "cash_session_handovers"])
    await db.query(`ALTER TABLE ${qi(table)} ENABLE ROW LEVEL SECURITY`);
  for (const p of snapshot.policies)
    await db.query(
      `CREATE POLICY ${qi(p.policyname)} ON public.${qi(p.tablename)} FOR ${p.cmd} TO ${p.roles.map(qi).join(",")} ${p.qual ? `USING (${p.qual})` : ""} ${p.with_check ? `WITH CHECK (${p.with_check})` : ""}`
    );
  const A = randomUUID(),
    B = randomUUID();
  await db.query("INSERT INTO branches(id) VALUES($1),($2)", [A, B]);
  await db.query(
    "INSERT INTO attendance_settings(branch_id,crm_closing_buffer_minutes) VALUES($1,0),($2,0)",
    [A, B]
  );
  const staff = {};
  for (const [name, role, branch, type, active] of [
    ["owner", "owner", A, "managerial", true],
    ["crm", "crm", A, "csr", true],
    ["other", "crm", B, "csr", true],
    ["incoming", "crm", A, "csr", true],
    ["manager", "manager", A, "managerial", true],
    ["assistant", "assistant_manager", A, "managerial", true],
    ["store", "store_manager", A, "managerial", true],
    ["csr", "csr", A, "csr", true],
    ["csr_head", "csr_head", A, "csr", true],
    ["csr_staff", "csr_staff", A, "csr", true],
    ["provider", "staff", A, "therapist", true],
    ["driver", "driver", A, "driver", true],
    ["utility", "utility", A, "utility", true],
    ["inactive", "crm", A, "csr", false],
  ]) {
    const id = randomUUID();
    staff[name] = id;
    await db.query(
      "INSERT INTO staff(id,auth_user_id,branch_id,system_role,staff_type,full_name,is_active) VALUES($1,$1,$2,$3,$4,$5,$6)",
      [id, branch, role, type, `Synthetic ${name}`, active]
    );
  }
  const bookingA = randomUUID(),
    bookingB = randomUUID();
  await db.query(
    "INSERT INTO bookings(id,branch_id,staff_id,booking_date,start_time,end_time) VALUES($1,$2,$3,'2026-01-01','10:00','11:00'),($4,$5,$6,'2026-01-01','10:00','11:00')",
    [bookingA, A, staff.provider, bookingB, B, staff.other]
  );
  const cashA = randomUUID(),
    cashB = randomUUID(),
    account = randomUUID();
  await db.query(
    "INSERT INTO cash_sessions(id,branch_id,opened_by,current_custodian_id,business_date,opening_float,cash_drawer_account_id) VALUES($1,$2,$3,$3,(now() AT TIME ZONE 'Asia/Manila')::date,100,$4),($5,$6,$7,$7,(now() AT TIME ZONE 'Asia/Manila')::date,200,$8)",
    [cashA, A, staff.crm, account, cashB, B, staff.other, randomUUID()]
  );
  await db.query(
    "INSERT INTO cash_session_handovers(cash_session_id,branch_id,outgoing_custodian_id) VALUES($1,$2,$3),($4,$5,$6)",
    [cashA, A, staff.crm, cashB, B, staff.other]
  );
  const auth = {};
  for (const [name, id] of Object.entries(staff)) auth[name] = await connect("authenticated", id);
  const count = async (c, table) =>
    (await c.query(`SELECT count(*)::integer AS n FROM ${qi(table)}`)).rows[0].n;
  check(
    await count(auth.crm, "bookings"),
    2,
    "Installed CRM SELECT crosses branches (owner policy mismatch)"
  );
  check(await count(auth.manager, "bookings"), 1, "Manager branch scope");
  check(await count(auth.owner, "bookings"), 2, "Owner cross-branch scope");
  check(await count(auth.provider, "bookings"), 1, "Assigned provider booking scope");
  check(
    (
      await auth.crm.query("UPDATE bookings SET status='cancelled' WHERE id=$1 RETURNING id", [
        bookingB,
      ])
    ).rowCount,
    0,
    "CRM cannot mutate another branch"
  );
  await reject(auth.crm.query("INSERT INTO bookings(branch_id) VALUES($1)", [B]), {
    code: "42501",
  });
  for (const name of ["crm", "manager", "provider", "driver", "utility"]) {
    check(await count(auth[name], "cash_sessions"), 1, `Installed ${name} cash visibility`);
    check(
      await count(auth[name], "cash_session_handovers"),
      1,
      `Installed ${name} handover visibility`
    );
  }
  check(await count(auth.owner, "cash_sessions"), 2, "Owner cash all branches");
  check(await count(auth.inactive, "cash_sessions"), 0, "Inactive staff cash denial");
  const anon = await connect("anon");
  check(await count(anon, "bookings"), 0, "Anonymous booking SELECT filtered by RLS");
  await reject(anon.query("SELECT * FROM cash_sessions"), { code: "42501" });
  await reject(
    auth.provider.query("SELECT * FROM list_cash_handover_candidates($1)", [A]),
    /CASH_ROLE_UNAUTHORIZED/
  );
  await reject(
    auth.other.query("SELECT * FROM list_cash_handover_candidates($1)", [A]),
    /CASH_ROLE_UNAUTHORIZED/
  );
  const privileged = await connect("service_role");
  async function checkin(id) {
    const {
      rows: [schedule],
    } = await db.query(
      "INSERT INTO staff_schedules(staff_id,day_of_week,start_time,end_time,shift_type) VALUES($1,EXTRACT(DOW FROM now() AT TIME ZONE 'Asia/Manila')::integer,(now() AT TIME ZONE 'Asia/Manila'-interval '1 hour')::time,(now() AT TIME ZONE 'Asia/Manila'+interval '2 minutes')::time,'closing') RETURNING id",
      [id]
    );
    const {
      rows: [c],
    } = await db.query(
      "INSERT INTO staff_shift_checkins(staff_id,branch_id,shift_date,attendance_business_date,checked_in_at,scheduled_start_at,scheduled_end_at,shift_type,schedule_source_id) VALUES($1,$2,(now() AT TIME ZONE 'Asia/Manila')::date,(now() AT TIME ZONE 'Asia/Manila')::date,now()-interval '1 hour',now()-interval '1 hour',now()+interval '2 minutes','closing',$3) RETURNING *",
      [id, A, schedule.id]
    );
    const {
      rows: [scan],
    } = await db.query(
      "INSERT INTO qr_scan_events(staff_id,branch_id,checkin_id,scan_type,action,outcome,created_at) VALUES($1,$2,$3,'attendance','clock_in','success',$4) RETURNING id",
      [id, A, c.id, c.checked_in_at]
    );
    await db.query("UPDATE staff_shift_checkins SET clock_in_scan_event_id=$2 WHERE id=$1", [
      c.id,
      scan.id,
    ]);
    const fingerprint = randomUUID();
    await db.query(
      "INSERT INTO staff_devices(staff_id,branch_id,device_fingerprint_hash) VALUES($1,$2,$3)",
      [id, A, fingerprint]
    );
    return { id: c.id, fingerprint };
  }
  const incoming = await checkin(staff.incoming),
    provider = await checkin(staff.provider);
  const clockOut = (client, id, c, key = randomUUID()) =>
    client.query("SELECT commit_attendance_portal_clock_out($1,$2,$3) AS r", [
      id,
      c.fingerprint,
      key,
    ]);
  await reject(clockOut(auth.incoming, staff.incoming, incoming), { code: "42501" });
  const handover = (c, key = randomUUID()) =>
    c.query("SELECT handover_cash_session_atomic($1,$2,100,'Verified',$3) AS r", [
      cashA,
      staff.incoming,
      key,
    ]);
  const clockClient = await connect("service_role");
  await clockClient.query("BEGIN");
  const firstClock = (await clockOut(clockClient, staff.incoming, incoming)).rows[0].r;
  check(firstClock.ok, true, "Actual canonical clock-out eligible");
  await reject(handover(auth.crm), { code: "55P03" });
  await clockClient.query("COMMIT");
  await reject(handover(auth.crm), /INCOMING_STAFF_NOT_CLOCKED_IN/);
  await db.query(
    "UPDATE staff_shift_checkins SET checked_out_at=NULL,status='checked_in' WHERE id=$1",
    [incoming.id]
  );
  await auth.crm.query("BEGIN");
  check(
    (await handover(auth.crm)).rows[0].r.idempotentReplay,
    false,
    "Canonical handover commits once"
  );
  const pendingCash = clockOut(clockClient, staff.incoming, incoming).then(
    (x) => x,
    (e) => ({ error: e })
  );
  async function waitBlocked(c) {
    const until = Date.now() + 2000;
    while (Date.now() < until) {
      const {
        rows: [r],
      } = await db.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1", [
        c.processID,
      ]);
      if (r?.wait_event_type === "Lock") return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw Error("Expected real PostgreSQL lock wait");
  }
  await waitBlocked(clockClient);
  assertions++;
  await auth.crm.query("COMMIT");
  const cashClock = await pendingCash;
  if (cashClock.error) throw cashClock.error;
  check(
    cashClock.rows[0].r.code,
    "open_cash_session",
    "Canonical policy sees transferred cash custody"
  );
  const room = randomUUID(),
    bed1 = randomUUID(),
    bed2 = randomUUID(),
    service = randomUUID();
  await db.query("INSERT INTO services(id,duration_minutes) VALUES($1,60)", [service]);
  await db.query("INSERT INTO branch_resources(id,branch_id,name) VALUES($1,$2,'Synthetic room')", [
    room,
    A,
  ]);
  await db.query("INSERT INTO branch_resource_beds VALUES($1,$3,1),($2,$3,2)", [bed1, bed2, room]);
  const appointment = randomUUID();
  await db.query(
    "INSERT INTO bookings(id,branch_id,staff_id,service_id,resource_id,resource_bed_id,booking_date,start_time,end_time,booking_progress_status) VALUES($1,$2,$3,$4,$5,$6,(now() AT TIME ZONE 'Asia/Manila')::date,(now() AT TIME ZONE 'Asia/Manila'-interval '30 minutes')::time,(now() AT TIME ZONE 'Asia/Manila'-interval '1 minute')::time,'checked_in')",
    [appointment, A, staff.provider, service, room, bed1]
  );
  const start = (c, id = appointment) =>
    c.query("SELECT start_booking_service_session($1,'staff_portal',$2,$3) AS r", [
      id,
      staff.provider,
      room,
    ]);
  await clockClient.query("BEGIN");
  check(
    (await clockOut(clockClient, staff.provider, provider)).rows[0].r.code,
    "active_assignment",
    "Provider canonical policy retains checked-in assignment"
  );
  await reject(start(auth.provider), { code: "55P03" });
  await clockClient.query("COMMIT");
  check(
    (await db.query("SELECT status FROM staff_shift_checkins WHERE id=$1", [provider.id])).rows[0]
      .status,
    "checked_in",
    "Blocked canonical clock-out preserves attendance"
  );
  await auth.provider.query("BEGIN");
  check(
    (await start(auth.provider)).rows[0].r.already_started,
    false,
    "Authenticated Staff Portal source starts assigned service"
  );
  const pendingService = clockOut(clockClient, staff.provider, provider).then(
    (x) => x,
    (e) => ({ error: e })
  );
  await waitBlocked(clockClient);
  assertions++;
  await auth.provider.query("COMMIT");
  const serviceClock = await pendingService;
  if (serviceClock.error) throw serviceClock.error;
  check(
    serviceClock.rows[0].r.code,
    "active_assignment",
    "Canonical policy blocks clock-out after committed service start"
  );
  check(
    (await db.query("SELECT resource_bed_id FROM bookings WHERE id=$1", [appointment])).rows[0]
      .resource_bed_id,
    bed1,
    "Staff Portal start retains bed"
  );
  await reject(start(auth.other), /START_NOT_AUTHORIZED/);
  await db.query(
    "CREATE TRIGGER rc06_bed_guard BEFORE INSERT OR UPDATE ON bookings FOR EACH ROW EXECUTE FUNCTION cradle_bed_private.guard_booking_bed_assignment()"
  );
  const reserve = async () => {
    const id = randomUUID();
    await db.query(
      "INSERT INTO bookings(id,branch_id,booking_date,start_time,end_time,resource_id) VALUES($1,$2,current_date+1,'10:00','11:00',$3)",
      [id, A, room]
    );
    return id;
  };
  const one = await reserve(),
    two = await reserve();
  await reject(reserve(), { code: "23P01" });
  check(
    (
      await db.query(
        "SELECT count(DISTINCT resource_bed_id)::integer n FROM bookings WHERE id=ANY($1::uuid[])",
        [[one, two]]
      )
    ).rows[0].n,
    2,
    "Persistent bed trigger allocates distinct slots"
  );
  await reject(auth.crm.query("SELECT get_booking_bed_options($1)", [one]), { code: "42501" });
  const stamp = (await db.query("SELECT updated_at::text FROM bookings WHERE id=$1", [one])).rows[0]
    .updated_at;
  check(
    (
      await privileged.query("SELECT assign_booking_bed($1,$2,$3,$4,'2000-01-01Z') AS r", [
        one,
        A,
        room,
        bed1,
      ])
    ).rows[0].r.code,
    "booking_changed",
    "Optimistic stale assignment rejected"
  );
  check(
    (
      await privileged.query("SELECT assign_booking_bed($1,$2,$3,$4,$5) AS r", [
        one,
        B,
        room,
        bed1,
        stamp,
      ])
    ).rows[0].r.code,
    "booking_missing",
    "Server bed RPC branch consistency"
  );
  const currentBed = (await db.query("SELECT resource_bed_id FROM bookings WHERE id=$1", [one]))
    .rows[0].resource_bed_id;
  const occupied = currentBed === bed1 ? bed2 : bed1;
  await reject(
    privileged.query("SELECT assign_booking_bed($1,$2,$3,$4,$5)", [one, A, room, occupied, stamp]),
    { code: "23P01" }
  );
  check(
    (await db.query("SELECT resource_bed_id FROM bookings WHERE id=$1", [one])).rows[0]
      .resource_bed_id,
    currentBed,
    "Rejected bed move preserves identity"
  );
  // Apply the review-only proposal solely to this disposable LOCAL database.
  await db.query("SET cradlehub.rc06_policy_review_authorized='yes'");
  await db.query(
    readFileSync(resolve(repo, "supabase/operations/rc06-access-policy-proposal.sql"), "utf8")
  );
  check(
    await count(auth.crm, "bookings"),
    4,
    "Proposed CRM read sees only own-branch historical and live bookings"
  );
  check(
    (await auth.crm.query("SELECT id FROM bookings WHERE branch_id=$1", [B])).rowCount,
    0,
    "Proposed default denies CRM cross-branch read"
  );
  check(await count(auth.owner, "bookings"), 5, "Owner cross-branch bookings retained");
  for (const name of ["crm", "manager", "assistant", "store", "csr", "csr_head", "csr_staff"]) {
    check(await count(auth[name], "cash_sessions"), 1, `Proposed ${name} cash reads retained`);
    check(
      await count(auth[name], "cash_session_handovers"),
      2,
      `Proposed ${name} custody history retained`
    );
  }
  for (const name of ["provider", "driver", "utility"]) {
    check(await count(auth[name], "cash_sessions"), 0, `Proposed ${name} balance denial`);
    check(await count(auth[name], "cash_session_handovers"), 0, `Proposed ${name} history denial`);
  }
  check(await count(auth.owner, "cash_sessions"), 2, "Owner financial cross-branch scope retained");
  check(await count(auth.provider, "bookings"), 2, "Assigned provider booking access retained");
  check(await count(auth.inactive, "cash_sessions"), 0, "Inactive denial retained by proposal");
  await reject(
    auth.csr.query("SELECT handover_cash_session_atomic($1,$2,100,'Role check',$3)", [
      cashA,
      staff.crm,
      randomUUID(),
    ]),
    /CASH_ROLE_UNAUTHORIZED/
  );
  check(
    (await privileged.query("SELECT count(*)::integer AS n FROM bookings WHERE branch_id=$1", [B]))
      .rows[0].n,
    1,
    "Privileged server path retained (application authorization still required)"
  );
  check(
    (
      await db.query(
        "SELECT has_function_privilege('authenticated','public.handover_cash_session_atomic(uuid,uuid,numeric,text,text)','EXECUTE') AS ok"
      )
    ).rows[0].ok,
    true,
    "Cash writer grants unchanged by read proposal"
  );
  console.log(
    JSON.stringify({
      target: "LOCAL",
      assertions,
      passed: true,
      scope:
        "captured production SQL/policies/grants plus uninstalled policy proposal under SET ROLE and synthetic JWT GUCs; no Supabase Auth/PostgREST/browser parity",
      productionConnections: 0,
    })
  );
} finally {
  for (const c of clients) await c.end().catch(() => {});
  if (started) call("pg_ctl", ["-D", data, "-m", "fast", "stop"]);
}
