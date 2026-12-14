// Preserves a fresh loopback-only LOCAL cluster and sanitized evidence. No remote DSN accepted.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const [bin, pgModule, artifacts] = process.argv.slice(2);
if (!bin || !pgModule || !artifacts)
  throw new Error("Expected local PG bin, pg module and artifact directory paths");
mkdirSync(artifacts, { recursive: true });
const cluster = mkdtempSync(join(resolve(artifacts), "local-pg-"));
const data = join(cluster, "data"),
  port = 55439;
const { Client } = createRequire(import.meta.url)(pgModule);
const evidence = {
  target: "LOCAL",
  host: "127.0.0.1",
  port,
  database: "adaptive_booking_test",
  cluster,
  assertions: [],
  limitation:
    "Actual new SQL functions and RLS execute in PostgreSQL. Existing order/payment backend is a synthetic transaction double; not full Supabase Auth/PostgREST or payment integration.",
};
function command(name, args) {
  const result = spawnSync(join(bin, name + ".exe"), args, {
    encoding: "utf8",
    timeout: 45000,
    windowsHide: true,
  });
  writeFileSync(join(cluster, name + ".log"), (result.stdout ?? "") + (result.stderr ?? ""));
  if (result.status !== 0) throw new Error(`${name} failed; inspect preserved local log`);
}
const clients = [];
async function connect(database = "adaptive_booking_test") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
    connectionTimeoutMillis: 5000,
    statement_timeout: 7000,
  });
  await client.connect();
  clients.push(client);
  const actual = await client.query("SHOW data_directory");
  assert.equal(resolve(actual.rows[0].data_directory).toLowerCase(), resolve(data).toLowerCase());
  return client;
}
let running = false;
try {
  command("initdb", [
    "-D",
    data,
    "-U",
    "postgres",
    "--auth-local=trust",
    "--auth-host=trust",
    "--encoding=UTF8",
    "--locale=C",
  ]);
  command("pg_ctl", [
    "-D",
    data,
    "-l",
    join(cluster, "postgres.log"),
    "-o",
    `-h 127.0.0.1 -p ${port}`,
    "-w",
    "start",
  ]);
  running = true;
  const setup = await connect("postgres");
  await setup.query("CREATE DATABASE adaptive_booking_test");
  const db = await connect();
  await db.query(readFileSync("tests/database/adaptive-booking-local-fixture.sql", "utf8"));
  await db.query(
    readFileSync("supabase/migrations/20261213234306_crm_pending_booking_requests.sql", "utf8")
  );
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const branch = id(1),
    other = id(2),
    crm = id(10),
    owner = id(11),
    foreign = id(12),
    therapist = id(13),
    inactive = id(14);
  await db.query("INSERT INTO branches VALUES($1),($2)", [branch, other]);
  for (const [actor, role, home, active] of [
    [crm, "crm", branch, true],
    [owner, "owner", branch, true],
    [foreign, "crm", other, true],
    [therapist, "therapist", branch, true],
    [inactive, "crm", branch, false],
  ]) {
    await db.query("INSERT INTO auth.users VALUES($1)", [actor]);
    await db.query("INSERT INTO staff VALUES($1,$1,$2,$3,$4)", [actor, home, role, active]);
  }
  const base = {
    branchId: branch,
    fullName: "Synthetic Guest",
    date: "2027-01-10",
    startTime: "10:00:00",
    paymentReceived: false,
    markArrived: false,
  };
  const save = (client, actor, request, revision, payload = base, target = branch) =>
    client.query("SELECT save_crm_booking_request($1,$2,$3,$4,$5,$6) AS result", [
      actor,
      request,
      revision,
      target,
      payload,
      JSON.stringify(["arrangement"]),
    ]);
  async function check(name, fn) {
    await fn();
    evidence.assertions.push(name);
  }
  async function reject(fn, pattern) {
    await assert.rejects(fn, pattern);
  }
  await check("stable create and identical lost-response retry", async () => {
    assert.equal((await save(db, crm, id(100), 0)).rows[0].result.revision, 1);
    assert.equal((await save(db, crm, id(100), 0)).rows[0].result.revision, 1);
  });
  await check("stale edits rejected; no silent overwrite", async () => {
    assert.equal(
      (await save(db, crm, id(100), 1, { ...base, fullName: "Changed Synthetic Guest" })).rows[0]
        .result.revision,
      2
    );
    await reject(
      () => save(db, crm, id(100), 1, { ...base, fullName: "Stale Guest" }),
      /REQUEST_REVISION_CONFLICT/
    );
  });
  for (const actor of [foreign, therapist, inactive])
    await check(`unauthorized actor ${actor.slice(-2)} denied`, () =>
      reject(() => save(db, actor, id(101), 0), /REQUEST_FORBIDDEN/)
    );
  await check("uncollected payment intent cannot be persisted", () =>
    reject(() => save(db, crm, id(102), 0, { ...base, paymentMethod: "cash" }), /REQUEST_INVALID/)
  );
  await check("requests do not reserve capacity or create orders", async () => {
    assert.equal((await db.query("SELECT count(*)::int AS n FROM bookings")).rows[0].n, 0);
  });
  await save(db, foreign, id(103), 0, { ...base, branchId: other }, other);
  for (const [actor, count] of [
    [crm, 1],
    [foreign, 1],
    [owner, 2],
    [therapist, 0],
    [inactive, 0],
  ])
    await check(`actual RLS visibility ${actor.slice(-2)}`, async () => {
      await db.query("SET ROLE authenticated");
      await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [actor]);
      try {
        assert.equal(
          (await db.query("SELECT count(*)::int AS n FROM crm_booking_requests")).rows[0].n,
          count
        );
      } finally {
        await db.query("RESET ROLE");
      }
    });
  await check("client roles cannot mutate requests or invoke server RPCs", async () => {
    await db.query("SET ROLE authenticated");
    try {
      await reject(() => save(db, crm, id(104), 0), /permission denied/);
      await reject(() => db.query("DELETE FROM crm_booking_requests"), /permission denied/);
    } finally {
      await db.query("RESET ROLE");
    }
  });
  const a = await connect(),
    b = await connect();
  await save(db, crm, id(105), 0);
  await check("two CSR edits: exactly one succeeds", async () => {
    const outcomes = await Promise.allSettled([
      save(a, crm, id(105), 1, { ...base, notes: "A" }),
      save(b, crm, id(105), 1, { ...base, notes: "B" }),
    ]);
    assert.equal(outcomes.filter((r) => r.status === "fulfilled").length, 1);
  });
  const confirm = (client, request, revision, key, options = {}) =>
    client.query(
      "SELECT confirm_crm_booking_request_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result",
      [
        crm,
        key,
        { branch_id: branch },
        "[]",
        JSON.stringify([{ staff_id: therapist }]),
        options,
        request,
        revision,
        base,
      ]
    );
  await save(db, crm, id(106), 0);
  await check("failed conversion rolls back order, booking and request state", async () => {
    await reject(
      () => confirm(db, id(106), 1, "failure", { testFail: true }),
      /SYNTHETIC_ALLOCATION_FAILURE/
    );
    assert.equal((await db.query("SELECT count(*)::int AS n FROM booking_orders")).rows[0].n, 0);
    assert.equal(
      (await db.query("SELECT status FROM crm_booking_requests WHERE id=$1", [id(106)])).rows[0]
        .status,
      "pending"
    );
  });
  let receipt;
  await check("simultaneous conversion retry creates exactly one order", async () => {
    const outcomes = await Promise.all([
      confirm(a, id(106), 1, "conversion"),
      confirm(b, id(106), 1, "conversion"),
    ]);
    receipt = outcomes[0].rows[0].result;
    assert.equal(receipt.order_id, outcomes[1].rows[0].result.order_id);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM booking_orders")).rows[0].n, 1);
  });
  await check("confirmed request cannot be edited or converted under another key", async () => {
    await reject(() => save(db, crm, id(106), 1), /REQUEST_ALREADY_CONFIRMED/);
    await reject(() => confirm(db, id(106), 1, "new-key"), /REQUEST_ALREADY_CONFIRMED/);
  });
  const grouped={...base,attendees:[{id:id(201),name:"Synthetic organizer"},{id:id(202),name:"Synthetic guest"}]};
  await save(db,crm,id(200),0,grouped);
  const confirmSubset=(requestRevision,key,ids)=>db.query("SELECT confirm_crm_booking_request_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result",
    [crm,key,{branch_id:branch},JSON.stringify(ids.map(()=>({}))),JSON.stringify([{staff_id:therapist}]),{},id(200),requestRevision,grouped,JSON.stringify(ids)]);
  await check("explicit partial confirmation retains unallocated guests and one atomic receipt",async()=>{
    const partial=(await confirmSubset(1,"partial-a",[id(201)])).rows[0].result;
    assert.deepEqual(partial.remaining_attendee_ids,[id(202)]);
    const current=(await db.query("SELECT status,revision,jsonb_array_length(confirmed_segments) AS n FROM crm_booking_requests WHERE id=$1",[id(200)])).rows[0];
    assert.deepEqual(current,{status:"pending",revision:2,n:1});
    assert.equal((await confirmSubset(1,"partial-a",[id(201)])).rows[0].result.order_id,partial.order_id);
  });
  await check("partial receipts prevent reconfirming booked guests under a new key",()=>reject(()=>confirmSubset(2,"partial-duplicate",[id(201)]),/REQUEST_PARTIAL_SELECTION_INVALID/));
  await check("intake save cannot alter an already booked guest",()=>reject(()=>save(db,crm,id(200),2,{...grouped,attendees:[{...grouped.attendees[0],name:"Overwritten guest"},grouped.attendees[1]]}),/REQUEST_CONFIRMED_GUEST_IMMUTABLE/));
  await check("remaining guest confirmation closes request while retaining both receipts",async()=>{
    const final=(await confirmSubset(2,"partial-b",[id(202)])).rows[0].result;
    assert.deepEqual(final.remaining_attendee_ids,[]);
    const current=(await db.query("SELECT status,jsonb_array_length(confirmed_segments) AS n FROM crm_booking_requests WHERE id=$1",[id(200)])).rows[0];
    assert.deepEqual(current,{status:"confirmed",n:2});
    assert.deepEqual((await confirmSubset(1,"partial-a",[id(201)])).rows[0].result.remaining_attendee_ids,[]);
  });
  const booking = receipt.service_line_ids[0];
  const snapshot = () =>
    db
      .query("SELECT to_jsonb(b) AS row FROM bookings b WHERE id=$1", [booking])
      .then((r) => r.rows[0].row);
  const revise = (client, expected, patch) =>
    client.query("SELECT revise_crm_booking_atomic($1,$2,$3,$4)", [crm, booking, expected, patch]);
  let original = await snapshot();
  await check("revision and notes commit together; references retained", async () => {
    await revise(db, original, {
      start_time: "11:00",
      end_time: "12:00",
      metadata: { customer_notes: "Synthetic updated notes" },
    });
    const after = await snapshot();
    assert.equal(after.order_id, original.order_id);
    assert.equal(after.metadata.customer_notes, "Synthetic updated notes");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM booking_events")).rows[0].n, 1);
  });
  await check("stale revision cannot overwrite another CSR", () =>
    reject(() => revise(db, original, { metadata: {} }), /BOOKING_REVISION_CONFLICT/)
  );
  original = await snapshot();
  await check("failed audit rolls back the complete revision", async () => {
    await reject(
      () => revise(db, original, { start_time: "12:00", metadata: { testFailAudit: true } }),
      /SYNTHETIC_AUDIT_FAILURE/
    );
    assert.deepEqual(await snapshot(), original);
  });
  await check("financial mutation forbidden by revision allowlist", () =>
    reject(
      () => revise(db, original, { payment_status: "paid", metadata: {} }),
      /BOOKING_REVISION_INVALID/
    )
  );
  await db.query("INSERT INTO driver_unified_private.journeys VALUES($1,'pickup_enroute')", [
    booking,
  ]);
  await check("dispatched journey cannot be changed by ordinary revision", () =>
    reject(() => revise(db, original, { metadata: {} }), /BOOKING_REVISION_DISPATCH_BLOCKED/)
  );
  await db.query("DELETE FROM driver_unified_private.journeys");
  await db.query("UPDATE bookings SET status='in_progress' WHERE id=$1", [booking]);
  original = await snapshot();
  await check("active service cannot be revised", () =>
    reject(() => revise(db, original, { metadata: {} }), /BOOKING_REVISION_LIFECYCLE_BLOCKED/)
  );
  const { rows: sibRows } = await db.query(
    "INSERT INTO bookings(order_id,branch_id,staff_id,booking_date,start_time,end_time,metadata) VALUES($1,$2,$3,'2027-01-10','10:00','12:00','{}'::jsonb),($1,$2,$3,'2027-01-10','12:00','13:00','{}'::jsonb) RETURNING id",
    [receipt.order_id, branch, therapist]
  );
  const sib1 = (await db.query("SELECT to_jsonb(b) AS row FROM bookings b WHERE id=$1", [sibRows[0].id])).rows[0].row;
  const sib2Before = (await db.query("SELECT to_jsonb(b) AS row FROM bookings b WHERE id=$1", [sibRows[1].id])).rows[0].row;
  await check("single-line group revision preserves extended end_time and leaves sibling lines untouched", async () => {
    await db.query("SELECT revise_crm_booking_atomic($1,$2,$3,$4)", [
      crm,
      sibRows[0].id,
      sib1,
      { booking_date: "2027-01-11", start_time: "14:00", end_time: "16:00", metadata: { customer_notes: "Moved line 1 only" } },
    ]);
    const sib1After = (await db.query("SELECT to_jsonb(b) AS row FROM bookings b WHERE id=$1", [sibRows[0].id])).rows[0].row;
    const sib2After = (await db.query("SELECT to_jsonb(b) AS row FROM bookings b WHERE id=$1", [sibRows[1].id])).rows[0].row;
    assert.equal(sib1After.end_time, "16:00:00");
    assert.deepEqual(sib2After, sib2Before);
  });
  evidence.passed = true;
} catch (error) {
  evidence.passed = false;
  evidence.failure = String(error.message);
  process.exitCode = 1;
} finally {
  for (const client of clients) await client.end().catch(() => {});
  if (running) command("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  writeFileSync(join(cluster, "evidence.json"), JSON.stringify(evidence, null, 2));
  console.log(
    JSON.stringify({
      target: evidence.target,
      passed: evidence.passed,
      assertions: evidence.assertions.length,
      evidence: join(cluster, "evidence.json"),
      failure: evidence.failure,
    })
  );
}
