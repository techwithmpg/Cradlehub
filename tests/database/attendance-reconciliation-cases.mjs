// Extends the existing lifecycle harness; synthetic loopback records only.
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";

export async function runAttendanceReconciliationCases({ db, read, test, createClient }) {
  const captured = JSON.parse(
    read("tests/database/fixtures/attendance-reconciliation-contracts.json")
  );
  await db.query(`
    CREATE TABLE qr_points(id uuid PRIMARY KEY,branch_id uuid,is_active boolean DEFAULT true,point_type text DEFAULT 'attendance');
    CREATE TABLE staff_assistance_assignments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),staff_id uuid,
      receiving_branch_id uuid,status text,start_at timestamptz,end_at timestamptz,receiving_checkin_id uuid);
    ALTER TABLE staff_devices ADD COLUMN IF NOT EXISTS security_state text DEFAULT 'clear';
    ALTER TABLE staff_schedules ADD COLUMN IF NOT EXISTS day_of_week integer, ADD COLUMN IF NOT EXISTS start_time time,
      ADD COLUMN IF NOT EXISTS shift_type text DEFAULT 'single', ADD COLUMN IF NOT EXISTS window_order integer DEFAULT 1;
    ALTER TABLE schedule_overrides ADD COLUMN IF NOT EXISTS start_time time, ADD COLUMN IF NOT EXISTS shift_type text DEFAULT 'single';
    ALTER TABLE attendance_staff_category_rules ADD COLUMN IF NOT EXISTS overtime_threshold_minutes integer,
      ADD COLUMN IF NOT EXISTS active_service_blocks_clock_out boolean;
  `);
  const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
  for (const [table, column, type] of captured.columns) {
    const sqlType = type.startsWith("_") ? quote(type.slice(1)) + "[]" : quote(type);
    await db.query(
      `ALTER TABLE public.${quote(table)} ADD COLUMN IF NOT EXISTS ${quote(column)} ${sqlType}`
    );
  }
  for (const f of captured.functions) {
    await db.query(f.definition);
    if (f.md5) {
      const signature = f.definition.slice(
        f.definition.indexOf("(") + 1,
        f.definition.indexOf("\n RETURNS")
      );
      const rows = (
        await db.query("SELECT md5(pg_get_functiondef(oid)) md5 FROM pg_proc WHERE proname=$1", [
          f.name,
        ])
      ).rows;
      assert.ok(
        rows.some((row) => row.md5 === f.md5),
        `Captured baseline mismatch: ${f.name}; ${signature}`
      );
    }
  }
  const migration = read(
    "supabase/migrations/20261213071038_attendance_evidence_reconciliation.sql"
  );
  await test("migration rejects execution without a separately set target authorization guard", async () => {
    await assert.rejects(db.query(migration), /REQUIRES_SEPARATE_AUTHORIZATION/);
    await db.query("ROLLBACK");
  });
  await db.query("SET cradlehub.attendance_reconciliation_authorized='yes'");
  await db.query(migration);
  await db.query(
    "UPDATE attendance_v2_private.control SET enabled_at='2026-01-01Z',owns_closing=true"
  );
  const branch = randomUUID(),
    other = randomUUID(),
    actor = randomUUID(),
    unauthorized = randomUUID();
  await db.query("INSERT INTO branches(id) VALUES($1),($2)", [branch, other]);
  await db.query("INSERT INTO attendance_settings(branch_id) VALUES($1),($2)", [branch, other]);
  await db.query("INSERT INTO staff(id,branch_id,system_role) VALUES($1,$3,'crm'),($2,$4,'crm')", [
    actor,
    unauthorized,
    branch,
    other,
  ]);
  const date = (
    await db.query("SELECT ((now() AT TIME ZONE 'Asia/Manila')-interval '6 hours')::date::text d")
  ).rows[0].d;
  const start = new Date(Date.now() - 45 * 60_000).toISOString();
  const end = new Date(Date.now() + 90 * 60_000).toISOString();
  const clock = (iso) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Manila",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).format(new Date(iso));
  async function fixture({
    override = false,
    existing = false,
    closed = false,
    historical = false,
    overnight = false,
  } = {}) {
    const staff = randomUUID(),
      scan = randomUUID(),
      device = randomUUID(),
      point = randomUUID(),
      schedule = randomUUID(),
      exception = randomUUID();
    const targetDate = historical ? "2026-12-06" : date;
    const arrival = historical
      ? overnight
        ? "2026-12-06T14:05:00.000Z"
        : "2026-12-06T01:05:00.000Z"
      : start;
    const startAt = historical
      ? overnight
        ? "2026-12-06T14:00:00.000Z"
        : "2026-12-06T01:00:00.000Z"
      : start;
    const endAt = historical
      ? overnight
        ? "2026-12-06T22:00:00.000Z"
        : "2026-12-06T10:00:00.000Z"
      : end;
    await db.query("INSERT INTO staff(id,branch_id) VALUES($1,$2)", [staff, branch]);
    await db.query(
      "INSERT INTO staff_devices(id,staff_id,branch_id,status,security_state) VALUES($1,$2,$3,'active','clear')",
      [device, staff, branch]
    );
    await db.query(
      "INSERT INTO qr_points(id,branch_id,is_active,point_type) VALUES($1,$2,true,'attendance')",
      [point, branch]
    );
    if (override) {
      await db.query(
        "INSERT INTO schedule_overrides(id,staff_id,override_date,start_time,end_time,shift_type,is_day_off) VALUES($1,$2,$3,$4,$5,'single',false)",
        [schedule, staff, targetDate, clock(startAt), clock(endAt)]
      );
    } else {
      await db.query(
        "INSERT INTO staff_schedules(id,staff_id,day_of_week,start_time,end_time,shift_type) VALUES($1,$2,extract(dow FROM $3::date),$4,$5,'single')",
        [schedule, staff, targetDate, clock(startAt), clock(endAt)]
      );
    }
    if (overnight)
      await db.query(
        `UPDATE ${override ? "schedule_overrides" : "staff_schedules"} SET ends_next_day=true WHERE id=$1`,
        [schedule]
      );
    const shiftKey = [
      staff,
      branch,
      targetDate,
      "single",
      "window:1",
      clock(startAt),
      clock(endAt),
      override ? "override" : "weekly",
      schedule,
    ].join("|");
    const normalizedStart = (
      await db.query("SELECT ($1::date+$2::time) AT TIME ZONE 'Asia/Manila' t", [
        targetDate,
        clock(startAt),
      ])
    ).rows[0].t.toISOString();
    const normalizedEnd = (
      await db.query("SELECT (($1::date+$3::integer)+$2::time) AT TIME ZONE 'Asia/Manila' t", [
        targetDate,
        clock(endAt),
        overnight ? 1 : 0,
      ])
    ).rows[0].t.toISOString();
    let checkin = null;
    await db.query(
      "INSERT INTO qr_scan_events(id,branch_id,staff_id,device_id,qr_point_id,scan_type,action,outcome,reason_code,created_at,metadata) VALUES($1,$2,$3,$4,$5,'attendance',$6,$7,$8,$9,$10)",
      [
        scan,
        branch,
        staff,
        device,
        point,
        existing ? "clock_in" : "recovery_required",
        existing ? "success" : "exception",
        existing ? "ambiguous_scan" : "missing_schedule",
        arrival,
        { scannedAt: arrival, attendanceBusinessDate: targetDate },
      ]
    );
    if (existing) {
      checkin = randomUUID();
      await db.query(
        `INSERT INTO staff_shift_checkins(id,branch_id,staff_id,shift_date,attendance_business_date,shift_type,shift_instance_key,checked_in_at,checked_out_at,
        status,clock_in_method,clock_out_method,scheduled_start_at,scheduled_end_at,clock_in_scan_event_id,schedule_source,schedule_source_id)
        VALUES($1,$2,$3,$4,$4,'single',$5,$6,$7,$8,'qr',$9,$10,$11,$12,$13,$14)`,
        [
          checkin,
          branch,
          staff,
          targetDate,
          shiftKey,
          arrival,
          null,
          "checked_in",
          null,
          normalizedStart,
          normalizedEnd,
          scan,
          override ? "override" : "weekly",
          schedule,
        ]
      );
      await db.query("UPDATE qr_scan_events SET checkin_id=$2 WHERE id=$1", [scan, checkin]);
      // Model the installed after-insert/clock-out policy calculation at the original event time.
      await db.query("SELECT recalculate_attendance_clock_out_policy($1,$2)", [checkin, arrival]);
      if (closed)
        await db.query(
          "UPDATE staff_shift_checkins SET checked_out_at=$2,status='checked_out',clock_out_method='qr' WHERE id=$1",
          [checkin, normalizedEnd]
        );
    }
    await db.query(
      "INSERT INTO attendance_exceptions(id,branch_id,staff_id,checkin_id,scan_event_id,exception_type,metadata,detected_at) VALUES($1,$2,$3,$4,$5,'unscheduled',$6,now())",
      [
        exception,
        branch,
        staff,
        checkin,
        scan,
        {
          internalExceptionType: existing ? "ambiguous_scan" : "missing_schedule",
          attendanceBusinessDate: targetDate,
        },
      ]
    );
    return {
      staff,
      scan,
      exception,
      checkin,
      plan: {
        businessDate: targetDate,
        timezone: "Asia/Manila",
        dayBoundary: "06:00:00",
        source: override ? "override" : "individual",
        scheduleId: schedule,
        shiftType: "single",
        startTime: clock(startAt),
        endTime: clock(endAt),
        endsNextDay: overnight,
        scheduledStartAt: normalizedStart,
        scheduledEndAt: normalizedEnd,
        shiftKey,
        scanAt: arrival,
        correctionReason: "Verified LOCAL synthetic schedule correction",
        historical,
      },
    };
  }
  const reconcile = async (f, changes = {}) =>
    (
      await db.query(
        "SELECT reconcile_attendance_schedule_issue($1,$2,$3,$4,$5,$6,false,$7) result",
        [
          changes.branch ?? branch,
          changes.staff ?? f.staff,
          changes.actor ?? actor,
          f.exception,
          f.scan,
          changes.checkin ?? f.checkin,
          { ...f.plan, ...changes.plan },
        ]
      )
    ).rows[0].result;
  const state = async (f) =>
    (await db.query("SELECT status FROM attendance_exceptions WHERE id=$1", [f.exception])).rows[0]
      .status;
  await test("missing day/Sunday schedule recovers the preserved arrival with one canonical session", async () => {
    const f = await fixture();
    const result = await reconcile(f);
    assert.equal(result.success, true);
    assert.equal(await state(f), "resolved");
    const c = (await db.query("SELECT * FROM staff_shift_checkins WHERE staff_id=$1", [f.staff]))
      .rows;
    assert.equal(c.length, 1);
    assert.equal(c[0].checked_in_at.toISOString(), f.plan.scanAt);
    assert.equal(c[0].attendance_policy_snapshot.v2.version, 2);
  });
  await test("one-day override uses the same guarded reconciliation", async () => {
    const f = await fixture({ override: true });
    assert.equal((await reconcile(f)).success, true);
    assert.equal(
      (
        await db.query("SELECT schedule_source FROM staff_shift_checkins WHERE staff_id=$1", [
          f.staff,
        ])
      ).rows[0].schedule_source,
      "override"
    );
  });
  await test("historical existing closed Sunday shift reconciles without reopening or replacing its policy", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    const before = (
      await db.query(
        "SELECT checked_out_at,attendance_policy_snapshot FROM staff_shift_checkins WHERE id=$1",
        [f.checkin]
      )
    ).rows[0];
    assert.equal((await reconcile(f)).success, true);
    const after = (
      await db.query(
        "SELECT checked_out_at,attendance_policy_snapshot FROM staff_shift_checkins WHERE id=$1",
        [f.checkin]
      )
    ).rows[0];
    assert.equal(after.checked_out_at.toISOString(), before.checked_out_at.toISOString());
    assert.equal(
      after.attendance_policy_snapshot.branchRuleVersionId,
      before.attendance_policy_snapshot.branchRuleVersionId
    );
  });
  await test("historical missing departure cannot create an active attendance session", async () => {
    const f = await fixture({ historical: true });
    await assert.rejects(reconcile(f), /ENDED_SHIFT_REQUIRES_VERIFIED_DEPARTURE/);
    assert.equal(await state(f), "open");
    assert.equal(
      (
        await db.query("SELECT count(*)::int n FROM staff_shift_checkins WHERE staff_id=$1", [
          f.staff,
        ])
      ).rows[0].n,
      0
    );
  });
  await test("cross-branch actor and mismatched staff or record identifiers are denied", async () => {
    const f = await fixture();
    await assert.rejects(reconcile(f, { actor: unauthorized }), /ACTOR_UNAUTHORIZED/);
    await assert.rejects(reconcile(f, { staff: randomUUID() }), /STAFF_BRANCH_MISMATCH/);
    await assert.rejects(reconcile(f, { checkin: randomUUID() }), /no rows/);
    assert.equal(await state(f), "open");
  });
  await test("replayed schedule correction creates no duplicate session, credit revision or audit", async () => {
    const f = await fixture();
    await reconcile(f);
    const before = (
      await db.query(
        "SELECT attendance_policy_snapshot FROM staff_shift_checkins WHERE staff_id=$1",
        [f.staff]
      )
    ).rows[0];
    const result = await reconcile(f);
    assert.equal(result.success, true);
    const after = (
      await db.query(
        "SELECT attendance_policy_snapshot FROM staff_shift_checkins WHERE staff_id=$1",
        [f.staff]
      )
    ).rows[0];
    assert.deepEqual(after, before);
    assert.equal(
      (
        await db.query("SELECT count(*)::int n FROM attendance_corrections WHERE exception_id=$1", [
          f.exception,
        ])
      ).rows[0].n,
      1
    );
  });
  await test("independent device exception remains open after schedule recovery", async () => {
    const f = await fixture(),
      independent = randomUUID();
    await db.query(
      "INSERT INTO attendance_exceptions(id,branch_id,staff_id,scan_event_id,exception_type,metadata) VALUES($1,$2,$3,$4,'device_revoked',$5)",
      [
        independent,
        branch,
        f.staff,
        f.scan,
        { internalExceptionType: "device_revoked", attendanceBusinessDate: date },
      ]
    );
    await reconcile(f);
    assert.equal(await state(f), "resolved");
    assert.equal(
      (await db.query("SELECT status FROM attendance_exceptions WHERE id=$1", [independent]))
        .rows[0].status,
      "open"
    );
  });
  await test("failed persisted-scan correction leaves the underlying exception actionable", async () => {
    const f = await fixture({ existing: true });
    await assert.rejects(
      db.query(
        "SELECT apply_attendance_evidence_correction($1,$2,$3,$4,$5,$6,'confirm_clock_out',false)",
        [branch, actor, f.exception, f.staff, f.checkin, f.plan.scanAt]
      ),
      /VERIFIED_DEPARTURE_REQUIRED/
    );
    assert.equal(await state(f), "open");
    assert.equal(
      (await db.query("SELECT checked_out_at FROM staff_shift_checkins WHERE id=$1", [f.checkin]))
        .rows[0].checked_out_at,
      null
    );
  });
  await test("acknowledging a real schedule issue cannot dismiss it as invalid", async () => {
    const f = await fixture({ existing: true });
    await assert.rejects(
      db.query(
        "SELECT apply_attendance_evidence_correction($1,$2,$3,$4,$5,NULL,'dismiss_invalid',false)",
        [branch, actor, f.exception, f.staff, f.checkin]
      ),
      /ACKNOWLEDGEMENT_CANNOT_RESOLVE/
    );
    assert.equal(await state(f), "open");
  });
  await test("client roles cannot call privileged reconciliation", async () => {
    const f = await fixture();
    await db.query("SET ROLE authenticated");
    try {
      await assert.rejects(reconcile(f), /permission denied/);
    } finally {
      await db.query("RESET ROLE");
    }
  });
  await test("an overnight historical shift keeps its original business date and next-day end", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true, overnight: true });
    assert.equal((await reconcile(f)).success, true);
    const c = (
      await db.query(
        "SELECT shift_date::text,checked_out_at FROM staff_shift_checkins WHERE id=$1",
        [f.checkin]
      )
    ).rows[0];
    assert.equal(c.shift_date, "2026-12-06");
    assert.equal(c.checked_out_at.toISOString(), "2026-12-06T22:00:00.000Z");
  });
  await test("a provisional automatic closure stays unverified and replay creates no extra correction", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    await db.query(
      "UPDATE staff_shift_checkins SET clock_out_method='system_auto_close',provisional_auto_closed_at=checked_out_at,clock_out_confirmation_required=true WHERE id=$1",
      [f.checkin]
    );
    await db.query(
      "UPDATE attendance_exceptions SET exception_type='missed_checkout',metadata=metadata||$2::jsonb WHERE id=$1",
      [f.exception, { internalExceptionType: "attendance_v2_provisional_auto_close" }]
    );
    assert.equal((await reconcile(f)).remainingReview, true);
    assert.equal(await state(f), "open");
    const before = (
      await db.query("SELECT attendance_policy_snapshot FROM staff_shift_checkins WHERE id=$1", [
        f.checkin,
      ])
    ).rows[0];
    await reconcile(f);
    const c = (
      await db.query(
        "SELECT clock_out_confirmation_required,provisional_auto_closed_at,attendance_policy_snapshot FROM staff_shift_checkins WHERE id=$1",
        [f.checkin]
      )
    ).rows[0];
    assert.equal(c.clock_out_confirmation_required, true);
    assert.ok(c.provisional_auto_closed_at);
    assert.deepEqual(c.attendance_policy_snapshot, before.attendance_policy_snapshot);
    assert.equal(
      (
        await db.query("SELECT count(*)::int n FROM attendance_corrections WHERE exception_id=$1", [
          f.exception,
        ])
      ).rows[0].n,
      1
    );
  });
  await test("time correction ignores supplied credit and retains historical timing policy", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    const r = (
      await db.query(
        "SELECT * FROM correct_attendance_times_transaction($1,$2,'correct_attendance_times','Verified LOCAL actual times',$3,'2026-12-06T02:05:00Z','2026-12-06T08:00:00Z',NULL,$4,false)",
        [branch, actor, f.checkin, { workedMinutes: 999999, lateMinutes: 0 }]
      )
    ).rows[0];
    assert.equal(r.success, true);
    const c = (
      await db.query(
        "SELECT worked_minutes,late_minutes,attendance_status,attendance_policy_snapshot FROM staff_shift_checkins WHERE id=$1",
        [f.checkin]
      )
    ).rows[0];
    assert.equal(c.worked_minutes, 355);
    assert.equal(c.late_minutes, 65);
    assert.equal(c.attendance_status, "late");
    assert.equal(c.attendance_policy_snapshot.lateGraceMinutes, 10);
  });
  await test("an authorized working extension is preserved instead of being shortened to scheduled end", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true });
    await db.query(
      "UPDATE staff_shift_checkins SET attendance_policy_snapshot=jsonb_set(attendance_policy_snapshot,'{v2,authorizedEndAt}',to_jsonb('2026-12-06T11:30:00Z'::text)) WHERE id=$1",
      [f.checkin]
    );
    await db.query(
      "SELECT * FROM correct_attendance_times_transaction($1,$2,'set_manual_clock_out','Verified LOCAL extended work',$3,$4,'2026-12-06T11:00:00Z',NULL,'{}',false)",
      [branch, actor, f.checkin, f.plan.scanAt]
    );
    const c = (
      await db.query(
        "SELECT worked_minutes,attendance_policy_snapshot FROM staff_shift_checkins WHERE id=$1",
        [f.checkin]
      )
    ).rows[0];
    assert.equal(c.worked_minutes, 595);
    assert.equal(
      Date.parse(c.attendance_policy_snapshot.v2.authorizedEndAt),
      Date.parse("2026-12-06T11:30:00Z")
    );
  });
  await test("remote staff require the existing approved branch authorization source", async () => {
    const f = await fixture({ existing: true });
    await db.query("UPDATE staff SET branch_id=$2 WHERE id=$1", [f.staff, other]);
    await assert.rejects(reconcile(f), /STAFF_BRANCH_MISMATCH/);
    await db.query(
      "INSERT INTO staff_attendance_branch_assignments(staff_id,branch_id,status,assignment_type,scope,attendance_business_date,is_test) VALUES($1,$2,'approved','temporary','business_day',$3,false)",
      [f.staff, branch, date]
    );
    assert.equal((await reconcile(f)).success, true);
  });
  await test("related causes are reevaluated individually and historical shifts cannot be reopened", async () => {
    const f = await fixture({ existing: true, closed: true, historical: true }),
      related = randomUUID();
    await db.query(
      "INSERT INTO attendance_exceptions(id,branch_id,staff_id,checkin_id,scan_event_id,exception_type,metadata) VALUES($1,$2,$3,$4,$5,'manual',$6)",
      [
        related,
        branch,
        f.staff,
        f.checkin,
        f.scan,
        {
          internalExceptionType: "attendance_work_time_review",
          attendanceBusinessDate: "2026-12-06",
        },
      ]
    );
    const r = await reconcile(f);
    assert.ok(r.resolvedExceptionIds.includes(f.exception));
    assert.ok(r.resolvedExceptionIds.includes(related));
    await assert.rejects(
      db.query(
        "SELECT * FROM correct_attendance_times_transaction($1,$2,'correct_attendance_times','LOCAL rejected reopen',$3,$4,NULL,NULL,'{}',false)",
        [branch, actor, f.checkin, f.plan.scanAt]
      ),
      /ENDED_SHIFT_CANNOT_BE_REOPENED/
    );
  });
  const { runAttendanceReviewCorrectionCases } =
    await import("./attendance-review-correction-cases.mjs");
  await runAttendanceReviewCorrectionCases({
    db,
    test,
    fixture,
    reconcile,
    branch,
    actor,
    date,
    createClient,
  });
  console.log(
    JSON.stringify({
      environment: "LOCAL",
      suite: "Attendance evidence reconciliation",
      productionConnections: 0,
      sourceBaselineFingerprint: captured.functions.find(
        (f) => f.name === "correct_attendance_times_transaction"
      ).md5,
      migrationSHA256: createHash("sha256").update(migration).digest("hex"),
    })
  );
}
