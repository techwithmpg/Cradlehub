// Actual SQL regressions for ATT-R1..R6. Synthetic LOCAL identities only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function runAttendanceReviewCorrectionCases({
  db,
  test,
  fixture,
  reconcile,
  branch,
  actor,
  createClient,
}) {
  const failures = [];
  async function check(name, work) {
    try {
      await test(name, work);
    } catch (error) {
      if (!process.argv.includes("--review-reproduce")) throw error;
      failures.push(name);
      console.log(`REPRODUCED ${name}: ${error.code ?? error.name} ${error.message}`);
    }
  }
  const row = async (f) =>
    (await db.query("SELECT * FROM staff_shift_checkins WHERE id=$1", [f.checkin])).rows[0];
  const manual = (f, action, arrival = f.plan.scanAt, departure = f.plan.scheduledEndAt) =>
    db.query(
      "SELECT * FROM correct_attendance_times_transaction($1,$2,$3,'LOCAL independent review correction',$4,$5,$6,NULL,'{}',false)",
      [branch, actor, action, f.checkin, arrival, departure]
    );
  const provisional = async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    await db.query(
      "UPDATE staff_shift_checkins SET clock_out_method='system_auto_close',provisional_auto_closed_at=checked_out_at,clock_out_confirmation_required=true WHERE id=$1",
      [f.checkin]
    );
    const departureIssue = randomUUID();
    await db.query(
      'INSERT INTO attendance_exceptions(id,branch_id,staff_id,checkin_id,exception_type,metadata) VALUES($1,$2,$3,$4,\'missed_checkout\',\'{"internalExceptionType":"attendance_v2_provisional_auto_close","attendanceBusinessDate":"2026-12-06"}\')',
      [departureIssue, branch, f.staff, f.checkin]
    );
    return { ...f, departureIssue };
  };
  const unchangedDeparture = (before, after) => {
    assert.equal(after.clock_out_method, before.clock_out_method);
    assert.equal(after.clock_out_confirmation_required, before.clock_out_confirmation_required);
    assert.equal(
      after.provisional_auto_closed_at?.toISOString(),
      before.provisional_auto_closed_at?.toISOString()
    );
    assert.equal(after.checked_out_at?.toISOString(), before.checked_out_at?.toISOString());
    assert.equal(
      after.actual_clock_out_reconciled_at?.toISOString(),
      before.actual_clock_out_reconciled_at?.toISOString()
    );
    assert.equal(
      after.attendance_policy_snapshot.v2.authorizedEndAt,
      before.attendance_policy_snapshot.v2.authorizedEndAt
    );
  };
  await check(
    "ATT-R1 manual clock-in-only correction retains provisional departure evidence",
    async () => {
      const f = await provisional(),
        before = await row(f);
      await manual(f, "set_manual_clock_in", "2026-12-06T01:10:00Z");
      unchangedDeparture(before, await row(f));
      assert.equal(
        (await db.query("SELECT status FROM attendance_exceptions WHERE id=$1", [f.departureIssue]))
          .rows[0].status,
        "open"
      );
      const audit = (
        await db.query(
          "SELECT new_values FROM attendance_corrections WHERE checkin_id=$1 ORDER BY corrected_at DESC LIMIT 1",
          [f.checkin]
        )
      ).rows[0];
      assert.equal(audit.new_values.departureVerified, false);
    }
  );
  await check(
    "ATT-R1 Quick Fix confirms arrival without verifying provisional departure",
    async () => {
      const f = await provisional(),
        before = await row(f);
      await db.query(
        "UPDATE attendance_exceptions SET metadata=jsonb_build_object('internalExceptionType','clock_in','attendanceBusinessDate','2026-12-06') WHERE id=$1",
        [f.exception]
      );
      await db.query("UPDATE qr_scan_events SET reason_code='clock_in' WHERE id=$1", [f.scan]);
      await db.query(
        "SELECT apply_attendance_evidence_correction($1,$2,$3,$4,$5,$6,'confirm_clock_in',false)",
        [branch, actor, f.exception, f.staff, f.checkin, f.plan.scanAt]
      );
      unchangedDeparture(before, await row(f));
      assert.equal(
        (await db.query("SELECT status FROM attendance_exceptions WHERE id=$1", [f.departureIssue]))
          .rows[0].status,
        "open"
      );
    }
  );
  await check(
    "ATT-R2 unrelated same-staff same-branch scan cannot replace the exception's original scan",
    async () => {
      const f = await fixture({ existing: true }),
        second = randomUUID();
      await db.query(
        "INSERT INTO qr_scan_events(id,branch_id,staff_id,device_id,qr_point_id,scan_type,action,outcome,reason_code,created_at,metadata,checkin_id) SELECT $2,branch_id,staff_id,device_id,qr_point_id,scan_type,action,outcome,reason_code,created_at,metadata,checkin_id FROM qr_scan_events WHERE id=$1",
        [f.scan, second]
      );
      await assert.rejects(reconcile({ ...f, scan: second }), /SCAN_LINKAGE|EVIDENCE_MISMATCH/);
      assert.equal(
        (await db.query("SELECT status FROM attendance_exceptions WHERE id=$1", [f.exception]))
          .rows[0].status,
        "open"
      );
    }
  );
  await check("ATT-R2 null original metadata is rejected atomically", async () => {
    const f = await fixture({ existing: true }),
      before = await row(f);
    await db.query("UPDATE qr_scan_events SET metadata=NULL WHERE id=$1", [f.scan]);
    await assert.rejects(reconcile(f), /EVIDENCE|SCAN_LINKAGE/);
    assert.deepEqual(await row(f), before);
  });
  await check("ATT-R3 voided historical attendance cannot be reactivated", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    await db.query("UPDATE staff_shift_checkins SET status='voided' WHERE id=$1", [f.checkin]);
    await assert.rejects(manual(f, "set_manual_clock_in"), /VOIDED/);
    assert.equal((await row(f)).status, "voided");
  });
  await check("ATT-R3 arrival cannot move to a different affected business date", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    await assert.rejects(
      manual(f, "set_manual_clock_in", "2026-12-05T01:05:00Z"),
      /SHIFT_SCOPE|SHIFT_IDENTITY/
    );
  });
  await check(
    "ATT-R4 a mixed device anomaly remains open after schedule reconciliation",
    async () => {
      const f = await fixture();
      await db.query(
        'UPDATE attendance_exceptions SET metadata=metadata||\'{"anomalyCodes":["device_revoked"]}\'::jsonb WHERE id=$1',
        [f.exception]
      );
      const r = await reconcile(f);
      assert.equal(r.remainingReview, true);
      assert.ok(!r.resolvedExceptionIds.includes(f.exception));
    }
  );
  await check("ATT-R5 correction RPCs persist runtime timeout settings", async () => {
    const settings = (
      await db.query(
        "SELECT proname,proconfig FROM pg_proc WHERE proname IN ('correct_attendance_times_transaction','apply_attendance_evidence_correction','reconcile_attendance_schedule_issue')"
      )
    ).rows;
    assert.equal(settings.length, 3);
    for (const f of settings) {
      assert.ok(f.proconfig.includes("lock_timeout=750ms"));
      assert.ok(f.proconfig.includes("statement_timeout=5s"));
    }
  });
  if (failures.length)
    throw new Error(`Independent findings reproduced: ${failures.length} (${failures.join("; ")})`);
  await test("ATT-R1 unchanged departure in combined time correction stays provisional; explicit departure verifies it", async () => {
    const f = await provisional(),
      before = await row(f);
    await manual(f, "correct_attendance_times", "2026-12-06T01:15:00Z");
    unchangedDeparture(before, await row(f));
    await manual(f, "set_manual_clock_out", "2026-12-06T01:15:00Z");
    const after = await row(f);
    assert.equal(after.clock_out_method, "manual_review");
    assert.equal(after.clock_out_confirmation_required, false);
    assert.equal(after.provisional_auto_closed_at, null);
  });
  await test("ATT-R2 conflicting latest scan and null original intent/outcome are denied", async () => {
    for (const assignment of [
      "latest_scan_event_id=gen_random_uuid()",
      "metadata='{}'::jsonb",
      "action=NULL",
      "outcome=NULL",
    ]) {
      const f = await fixture({ existing: true });
      await db.query(
        `UPDATE ${assignment.startsWith("latest") ? "attendance_exceptions" : "qr_scan_events"} SET ${assignment} WHERE id=$1`,
        [assignment.startsWith("latest") ? f.exception : f.scan]
      );
      await assert.rejects(reconcile(f), /AMBIGUOUS|EVIDENCE_MISMATCH|CANONICAL_SCAN/);
      assert.equal(
        (await db.query("SELECT status FROM attendance_exceptions WHERE id=$1", [f.exception]))
          .rows[0].status,
        "open"
      );
    }
  });
  await test("ATT-R2 canonical fallback requires the exact persisted record scan", async () => {
    const f = await fixture({ existing: true });
    await db.query("UPDATE attendance_exceptions SET scan_event_id=NULL WHERE id=$1", [
      f.exception,
    ]);
    assert.equal((await reconcile(f)).success, true);
    assert.equal(
      (await db.query("SELECT scan_event_id FROM attendance_exceptions WHERE id=$1", [f.exception]))
        .rows[0].scan_event_id,
      f.scan
    );
  });
  await test("ATT-R3 split-shift scope and overlapping records reject accidental movement", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    await assert.rejects(
      manual(f, "correct_attendance_times", "2026-12-06T11:00:00Z", "2026-12-06T12:00:00Z"),
      /SELECTED_SHIFT_SCOPE/
    );
    await db.query(
      "INSERT INTO staff_shift_checkins(id,branch_id,staff_id,shift_date,shift_type,checked_in_at,checked_out_at,status) VALUES(gen_random_uuid(),$1,$2,'2026-12-06','opening','2026-12-06T01:00Z','2026-12-06T02:00Z','checked_out')",
      [branch, f.staff]
    );
    await assert.rejects(
      manual(f, "set_manual_clock_in", "2026-12-06T01:10:00Z"),
      /OVERLAPPING_RECORD_SCOPE/
    );
  });
  await test("ATT-R3 selected overnight shift allows arrival correction across midnight and authorized departure", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true, overnight: true });
    await manual(f, "set_manual_clock_in", "2026-12-06T16:05:00Z");
    assert.equal(
      (
        await db.query("SELECT shift_date::text d FROM staff_shift_checkins WHERE id=$1", [
          f.checkin,
        ])
      ).rows[0].d,
      "2026-12-06"
    );
    assert.equal((await row(f)).checked_in_at.toISOString(), "2026-12-06T16:05:00.000Z");
    await assert.rejects(
      manual(f, "set_manual_clock_out", "2026-12-06T16:05:00Z", "2026-12-08T01:00:00Z"),
      /SELECTED_SHIFT_SCOPE/
    );
  });
  await test("ATT-R4 a populated record alone cannot clear ambiguity or schedule conflict", async () => {
    for (const cause of ["ambiguous_scan", "schedule_conflict"]) {
      const f = await fixture({ existing: true });
      await db.query(
        "UPDATE attendance_exceptions SET metadata=jsonb_build_object('internalExceptionType',$2::text) WHERE id=$1",
        [f.exception, cause]
      );
      await assert.rejects(
        db.query(
          "SELECT apply_attendance_evidence_correction($1,$2,$3,$4,$5,NULL,'sync_and_close',false)",
          [branch, actor, f.exception, f.staff, f.checkin]
        ),
        /CAUSE_REMAINS/
      );
      assert.equal((await reconcile(f)).remainingReview, false);
    }
  });
  await test("ATT-R4 schedule-conflict and credit-review mixed causes resolve only independently verified components", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    await db.query(
      'UPDATE attendance_exceptions SET metadata=metadata||\'{"internalExceptionType":"schedule_conflict","anomalyCodes":["attendance_v2_provisional_auto_close","attendance_work_time_review"]}\'::jsonb WHERE id=$1',
      [f.exception]
    );
    await db.query(
      "UPDATE staff_shift_checkins SET clock_out_method='system_auto_close',provisional_auto_closed_at=checked_out_at,clock_out_confirmation_required=true WHERE id=$1",
      [f.checkin]
    );
    assert.equal((await reconcile(f)).remainingReview, true);
    const result = await manual(f, "set_manual_clock_out");
    assert.equal(result.rows[0].success, true);
    assert.equal(
      (await db.query("SELECT status FROM attendance_exceptions WHERE id=$1", [f.exception]))
        .rows[0].status,
      "resolved"
    );
  });
  const counts = async (f) =>
    (
      await db.query("SELECT count(*)::int n FROM attendance_corrections WHERE checkin_id=$1", [
        f.checkin,
      ])
    ).rows[0].n;
  async function client() {
    const c = createClient();
    c.on("error", () => {});
    await c.connect();
    return c;
  }
  async function rpcSettings(c, name) {
    const configs = (await c.query("SELECT proconfig FROM pg_proc WHERE proname=$1", [name]))
      .rows[0].proconfig;
    // Model PostgREST: transaction settings applied BEFORE the main SQL statement.
    for (const setting of configs) {
      const i = setting.indexOf("=");
      if (["lock_timeout", "statement_timeout"].includes(setting.slice(0, i)))
        await c.query("SELECT set_config($1,$2,true)", [setting.slice(0, i), setting.slice(i + 1)]);
    }
    const effective = (
      await c.query(
        "SELECT current_setting('lock_timeout') lock_timeout,current_setting('statement_timeout') statement_timeout"
      )
    ).rows[0];
    assert.deepEqual(effective, { lock_timeout: "750ms", statement_timeout: "5s" });
    return effective;
  }
  const manualOn = (c, f, reason = "LOCAL concurrent correction") =>
    c.query(
      "SELECT * FROM correct_attendance_times_transaction($1,$2,'set_manual_clock_in',$3,$4,$5,$6,NULL,'{}',false)",
      [branch, actor, reason, f.checkin, f.plan.scanAt, f.plan.scheduledEndAt]
    );
  const reconcileOn = (c, f) =>
    c.query("SELECT reconcile_attendance_schedule_issue($1,$2,$3,$4,$5,$6,false,$7)", [
      branch,
      f.staff,
      actor,
      f.exception,
      f.scan,
      f.checkin,
      f.plan,
    ]);
  async function boundedConflict(
    label,
    holderSql,
    params,
    f,
    operation,
    name,
    expected = "55P03",
    minimum = 0
  ) {
    const holder = await client(),
      contender = await client();
    try {
      await holder.query("BEGIN");
      await holder.query(holderSql, params);
      await contender.query("BEGIN");
      const effective = await rpcSettings(contender, name);
      const started = performance.now();
      await assert.rejects(operation(contender, f), (e) => e.code === expected);
      const elapsedMs = performance.now() - started;
      assert.ok(elapsedMs >= minimum && elapsedMs < 2500, `${label}: ${elapsedMs}ms`);
      await contender.query("ROLLBACK");
      assert.equal(await counts(f), 0);
      console.log(
        JSON.stringify({
          contention: label,
          elapsedMs: Math.round(elapsedMs),
          sqlState: expected,
          effective,
          rollbackVerified: true,
        })
      );
    } finally {
      await holder.query("ROLLBACK");
      await contender.query("ROLLBACK");
      await holder.end();
      await contender.end();
    }
  }
  await test("ATT-R5 two corrections serialize, replay after commit creates one audit", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    const c1 = await client(),
      c2 = await client();
    try {
      await c1.query("BEGIN");
      await rpcSettings(c1, "correct_attendance_times_transaction");
      await manualOn(c1, f);
      await c2.query("BEGIN");
      await rpcSettings(c2, "correct_attendance_times_transaction");
      const started = performance.now();
      await assert.rejects(manualOn(c2, f), (e) => e.code === "55P03");
      await c2.query("ROLLBACK");
      await c1.query("COMMIT");
      await c2.query("BEGIN");
      await rpcSettings(c2, "correct_attendance_times_transaction");
      await manualOn(c2, f);
      await c2.query("COMMIT");
      assert.equal(await counts(f), 1);
      console.log(
        JSON.stringify({
          contention: "two corrections",
          elapsedMs: Math.round(performance.now() - started),
          audits: 1,
        })
      );
    } finally {
      await c1.query("ROLLBACK");
      await c2.query("ROLLBACK");
      await c1.end();
      await c2.end();
    }
  });
  await test("ATT-R5 correction versus automatic closure has bounded contention and rollback", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true }),
      before = await row(f);
    await boundedConflict(
      "automatic closure",
      "UPDATE staff_shift_checkins SET clock_out_confirmation_required=true WHERE id=$1",
      [f.checkin],
      f,
      manualOn,
      "correct_attendance_times_transaction"
    );
    assert.deepEqual(await row(f), before);
  });
  await test("ATT-R5 correction versus original scan update waits at most the runtime lock timeout", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    await boundedConflict(
      "original scan",
      "UPDATE qr_scan_events SET metadata=metadata WHERE id=$1",
      [f.scan],
      f,
      (c, x) =>
        c.query(
          "SELECT apply_attendance_evidence_correction($1,$2,$3,$4,$5,$6,'confirm_clock_in',false)",
          [branch, actor, x.exception, x.staff, x.checkin, x.plan.scanAt]
        ),
      "apply_attendance_evidence_correction",
      "55P03",
      600
    );
  });
  for (const override of [false, true])
    await test(`ATT-R5 correction versus ${override ? "dated override" : "weekly schedule"} writer preserves its witness`, async () => {
      const f = await fixture({ existing: true, override });
      await boundedConflict(
        override ? "override writer" : "weekly writer",
        `UPDATE ${override ? "schedule_overrides" : "staff_schedules"} SET end_time=end_time WHERE id=$1`,
        [f.plan.scheduleId],
        f,
        reconcileOn,
        "reconcile_attendance_schedule_issue"
      );
      assert.equal((await reconcile(f)).success, true);
    });
  for (const kind of ["staff_devices", "qr_points"])
    await test(`ATT-R5 held ${kind} row fails within runtime timeout without partial repair`, async () => {
      const f = await fixture({ existing: true });
      const q = (
        await db.query("SELECT device_id,qr_point_id FROM qr_scan_events WHERE id=$1", [f.scan])
      ).rows[0];
      await boundedConflict(
        kind,
        `SELECT 1 FROM ${kind} WHERE id=$1 FOR UPDATE`,
        [kind === "staff_devices" ? q.device_id : q.qr_point_id],
        f,
        reconcileOn,
        "reconcile_attendance_schedule_issue",
        "55P03",
        600
      );
    });
  await test("ATT-R5 total RPC statement timeout rolls back mutation and audit", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true }),
      before = await row(f),
      c = await client();
    await db.query(
      "CREATE FUNCTION public.local_review_timeout() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.reason='LOCAL runtime timeout' THEN PERFORM pg_sleep(6); END IF; RETURN NEW; END $$; CREATE TRIGGER local_review_timeout BEFORE INSERT ON attendance_corrections FOR EACH ROW EXECUTE FUNCTION local_review_timeout()"
    );
    try {
      await c.query("BEGIN");
      const effective = await rpcSettings(c, "correct_attendance_times_transaction");
      const started = performance.now();
      await assert.rejects(manualOn(c, f, "LOCAL runtime timeout"), (e) => e.code === "57014");
      const elapsedMs = performance.now() - started;
      await c.query("ROLLBACK");
      assert.ok(elapsedMs >= 4800 && elapsedMs < 6500);
      assert.deepEqual(await row(f), before);
      assert.equal(await counts(f), 0);
      console.log(
        JSON.stringify({
          contention: "statement deadline",
          elapsedMs: Math.round(elapsedMs),
          effective,
          rollbackVerified: true,
        })
      );
    } finally {
      await c.query("ROLLBACK");
      await c.end();
      await db.query(
        "DROP TRIGGER local_review_timeout ON attendance_corrections; DROP FUNCTION public.local_review_timeout()"
      );
    }
  });
  await test("ATT-R5 lost response after commit is reconciled by inspection and exact replay", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true }),
      c = await client();
    await c.query("BEGIN");
    await rpcSettings(c, "correct_attendance_times_transaction");
    await manualOn(c, f);
    await c.query("COMMIT");
    await c.end();
    // Simulate the application losing the reply AFTER a server commit. It must first inspect state.
    assert.equal(await counts(f), 1);
    const before = await row(f);
    await manual(f, "set_manual_clock_in");
    assert.equal(await counts(f), 1);
    assert.deepEqual(await row(f), before);
  });
  await test("ATT-R5 disconnected in-flight transaction rolls back before a supervised retry", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true }),
      before = await row(f),
      c = await client();
    await db.query(
      "CREATE FUNCTION public.local_review_disconnect() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.reason='LOCAL disconnect' THEN PERFORM pg_sleep(6); END IF; RETURN NEW; END $$; CREATE TRIGGER local_review_disconnect BEFORE INSERT ON attendance_corrections FOR EACH ROW EXECUTE FUNCTION local_review_disconnect()"
    );
    let pending;
    try {
      await c.query("BEGIN");
      await rpcSettings(c, "correct_attendance_times_transaction");
      const pid = (await c.query("SELECT pg_backend_pid() p")).rows[0].p;
      pending = manualOn(c, f, "LOCAL disconnect").then(
        () => ({ committed: true }),
        () => ({ transportUnknown: true })
      );
      let sleeping = false;
      for (let n = 0; n < 80; n++) {
        sleeping =
          (
            await db.query(
              "SELECT wait_event='PgSleep' waiting FROM pg_stat_activity WHERE pid=$1",
              [pid]
            )
          ).rows[0]?.waiting === true;
        if (sleeping) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(sleeping, true);
      c.connection.stream.destroy();
      assert.deepEqual(await pending, { transportUnknown: true });
      // Socket loss may not be noticed until the backend next writes. Its runtime deadline still cancels it.
      for (let n = 0; n < 240; n++) {
        if (!(await db.query("SELECT 1 FROM pg_stat_activity WHERE pid=$1", [pid])).rowCount) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.deepEqual(await row(f), before);
      assert.equal(await counts(f), 0);
      await manual(f, "set_manual_clock_in");
      assert.equal(await counts(f), 1);
    } finally {
      await c.end().catch(() => {});
      await db.query(
        "DROP TRIGGER local_review_disconnect ON attendance_corrections; DROP FUNCTION public.local_review_disconnect()"
      );
    }
  });
  await test("ATT-R5 global schedule witness locks have measured cross-staff writer impact", async () => {
    const f = await fixture({ existing: true }),
      other = await fixture({ existing: true }),
      c1 = await client(),
      c2 = await client();
    try {
      await c1.query("BEGIN");
      await rpcSettings(c1, "reconcile_attendance_schedule_issue");
      await reconcileOn(c1, f);
      await c2.query("BEGIN;SET LOCAL lock_timeout='750ms';SET LOCAL statement_timeout='5s'");
      const started = performance.now();
      await assert.rejects(
        c2.query("UPDATE staff_schedules SET end_time=end_time WHERE id=$1", [
          other.plan.scheduleId,
        ]),
        (e) => e.code === "55P03"
      );
      const elapsedMs = performance.now() - started;
      assert.ok(elapsedMs >= 600 && elapsedMs < 2500);
      await c2.query("ROLLBACK");
      await c1.query("COMMIT");
      await c2.query("UPDATE staff_schedules SET end_time=end_time WHERE id=$1", [
        other.plan.scheduleId,
      ]);
      console.log(
        JSON.stringify({
          contention: "global SHARE cross-staff writer impact",
          elapsedMs: Math.round(elapsedMs),
          afterRelease: "write succeeds",
          scope:
            "all schedule/override writers; retained to protect phantoms from existing uncoordinated writers",
        })
      );
    } finally {
      await c1.query("ROLLBACK");
      await c2.query("ROLLBACK");
      await c1.end();
      await c2.end();
    }
  });
  async function recoveryFixture({
    existingBranchId = null,
    existingInMs = -90 * 60_000,
    existingOutMs = -15 * 60_000,
    existingStatus = "checked_out",
    scanOffsetMs = -45 * 60_000,
    schedStartMs = -50 * 60_000,
    schedEndMs = 90 * 60_000,
    shiftType = "closing",
  } = {}) {
    const f = await fixture();
    const tzClock = (iso) =>
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Manila",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).format(new Date(iso));
    const dateStr = f.plan.businessDate;
    const baseNowMs = Date.now();
    const scanAt = new Date(baseNowMs + scanOffsetMs).toISOString();
    const startAt = new Date(baseNowMs + schedStartMs).toISOString();
    const endAt = new Date(baseNowMs + schedEndMs).toISOString();
    const normStart = (
      await db.query("SELECT ($1::date+$2::time) AT TIME ZONE 'Asia/Manila' t", [
        dateStr,
        tzClock(startAt),
      ])
    ).rows[0].t.toISOString();
    const normEnd = (
      await db.query("SELECT ($1::date+$2::time) AT TIME ZONE 'Asia/Manila' t", [
        dateStr,
        tzClock(endAt),
      ])
    ).rows[0].t.toISOString();
    await db.query(
      "UPDATE staff_schedules SET start_time=$2,end_time=$3,shift_type=$4 WHERE id=$1",
      [f.plan.scheduleId, tzClock(startAt), tzClock(endAt), shiftType]
    );
    await db.query(
      "UPDATE qr_scan_events SET created_at=$2::timestamptz,metadata=jsonb_build_object('scannedAt',$2::text,'attendanceBusinessDate',$3::text) WHERE id=$1",
      [f.scan, scanAt, dateStr]
    );
    if (existingInMs !== null) {
      const targetBranch = existingBranchId ?? branch;
      await db.query(
        `INSERT INTO staff_shift_checkins(id,branch_id,staff_id,shift_date,attendance_business_date,shift_type,shift_instance_key,checked_in_at,checked_out_at,status,clock_in_method,clock_out_method)
         VALUES(gen_random_uuid(),$1,$2,$3,$3,'opening',$4,$5,$6,$7,'qr',$8)`,
        [
          targetBranch,
          f.staff,
          dateStr,
          `prior-shift-${randomUUID()}`,
          new Date(baseNowMs + existingInMs).toISOString(),
          existingOutMs === null ? null : new Date(baseNowMs + existingOutMs).toISOString(),
          existingStatus,
          existingStatus === "voided" ? null : "qr",
        ]
      );
    }
    const shiftKey = [
      f.staff,
      branch,
      dateStr,
      shiftType,
      "window:1",
      tzClock(startAt),
      tzClock(endAt),
      "weekly",
      f.plan.scheduleId,
    ].join("|");
    return {
      ...f,
      plan: {
        ...f.plan,
        shiftType,
        startTime: tzClock(startAt),
        endTime: tzClock(endAt),
        scheduledStartAt: normStart,
        scheduledEndAt: normEnd,
        shiftKey,
        scanAt,
      },
    };
  }
  await test("ATT-R3B recovered arrival overlapping an existing closed session with a different shift identity is rejected", async () => {
    const f = await recoveryFixture();
    await assert.rejects(reconcile(f), /OVERLAPPING_RECORD_SCOPE/);
    assert.equal(
      (await db.query("SELECT status,checkin_id FROM attendance_exceptions WHERE id=$1", [f.exception]))
        .rows[0].status,
      "open"
    );
    assert.equal(
      (await db.query("SELECT count(*)::int n FROM staff_shift_checkins WHERE staff_id=$1", [f.staff]))
        .rows[0].n,
      1
    );
    assert.equal(
      (await db.query("SELECT count(*)::int n FROM attendance_corrections WHERE staff_id=$1", [f.staff]))
        .rows[0].n,
      0
    );
  });
  await test("ATT-R3B recovered arrival overlapping an existing closed session in another branch is rejected", async () => {
    const secondBranch = randomUUID();
    await db.query("INSERT INTO branches(id) VALUES($1)", [secondBranch]);
    const f = await recoveryFixture({ existingBranchId: secondBranch });
    await assert.rejects(reconcile(f), /OVERLAPPING_RECORD_SCOPE/);
    assert.equal(
      (await db.query("SELECT count(*)::int n FROM staff_shift_checkins WHERE staff_id=$1", [f.staff]))
        .rows[0].n,
      1
    );
  });
  await test("ATT-R3B adjacent non-overlapping closed shift remains eligible for recovery", async () => {
    const f = await recoveryFixture({
      existingInMs: -180 * 60_000,
      existingOutMs: -60 * 60_000,
      scanOffsetMs: -60 * 60_000,
      schedStartMs: -60 * 60_000,
      schedEndMs: 90 * 60_000,
    });
    const res = await reconcile(f);
    assert.equal(res.success, true);
    assert.equal(
      (await db.query("SELECT count(*)::int n FROM staff_shift_checkins WHERE staff_id=$1", [f.staff]))
        .rows[0].n,
      2
    );
  });
  await test("ATT-R3B voided historical session does not block valid schedule recovery", async () => {
    const f = await recoveryFixture({
      existingStatus: "voided",
    });
    const res = await reconcile(f);
    assert.equal(res.success, true);
    assert.equal(
      (
        await db.query(
          "SELECT count(*)::int n FROM staff_shift_checkins WHERE staff_id=$1 AND status<>'voided'",
          [f.staff]
        )
      ).rows[0].n,
      1
    );
  });
  await test("ATT-R3B overlap rollback preserves original exception, scan evidence, and zero audit or credit", async () => {
    const f = await recoveryFixture({ existingInMs: -30 * 60_000, existingOutMs: -10 * 60_000 });
    const exBefore = (await db.query("SELECT * FROM attendance_exceptions WHERE id=$1", [f.exception]))
      .rows[0];
    const scanBefore = (await db.query("SELECT * FROM qr_scan_events WHERE id=$1", [f.scan])).rows[0];
    await assert.rejects(reconcile(f), /OVERLAPPING_RECORD_SCOPE/);
    assert.deepEqual(
      (await db.query("SELECT * FROM attendance_exceptions WHERE id=$1", [f.exception])).rows[0],
      exBefore
    );
    assert.deepEqual(
      (await db.query("SELECT * FROM qr_scan_events WHERE id=$1", [f.scan])).rows[0],
      scanBefore
    );
    assert.equal(
      (await db.query("SELECT count(*)::int n FROM attendance_corrections WHERE exception_id=$1", [f.exception]))
        .rows[0].n,
      0
    );
  });
  await test("ATT-R3B existing valid recovery and idempotent replay remain intact", async () => {
    const f = await recoveryFixture({ existingInMs: null });
    const first = await reconcile(f);
    assert.equal(first.success, true);
    const replay = await reconcile(f);
    assert.equal(replay.success, true);
    assert.equal(
      (await db.query("SELECT count(*)::int n FROM staff_shift_checkins WHERE staff_id=$1", [f.staff]))
        .rows[0].n,
      1
    );
    assert.equal(
      (await db.query("SELECT count(*)::int n FROM attendance_corrections WHERE exception_id=$1", [f.exception]))
        .rows[0].n,
      1
    );
  });
  await test("ATT-R3B existing-session reconciliation rejects overlapping session in another branch", async () => {
    const secondBranch = randomUUID();
    await db.query("INSERT INTO branches(id) VALUES($1)", [secondBranch]);
    const f = await fixture({ existing: true, closed: true, historical: true });
    await db.query(
      `INSERT INTO staff_shift_checkins(id,branch_id,staff_id,shift_date,attendance_business_date,shift_type,shift_instance_key,checked_in_at,checked_out_at,status,clock_in_method,clock_out_method)
       VALUES(gen_random_uuid(),$1,$2,'2026-12-06','2026-12-06','opening',$3,'2026-12-06T02:00:00Z','2026-12-06T03:00:00Z','checked_out','qr','qr')`,
      [secondBranch, f.staff, `other-branch-${randomUUID()}`]
    );
    await assert.rejects(reconcile(f), /OVERLAPPING_RECORD_SCOPE/);
    assert.equal(
      (await db.query("SELECT status FROM attendance_exceptions WHERE id=$1", [f.exception])).rows[0]
        .status,
      "open"
    );
  });
}
