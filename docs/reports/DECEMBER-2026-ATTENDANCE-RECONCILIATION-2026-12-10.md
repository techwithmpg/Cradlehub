# December 2026 Operational Attendance & Booking Reconciliation Proposal

**Program:** Controlled Web Stabilization — `WEB-ATT-02`  
**Target Database:** `PRODUCTION` (`lsrbwqhvzjfpiabeolkv`, read-only `SELECT` inspection on 2026-12-10)  
**Scope:** December 1, 2026 onward (`is_test = false`)  
**Status:** **READ-ONLY CLASSIFICATION & PROPOSAL ONLY — ZERO DATABASE MUTATIONS EXECUTED**  
**Historical Exclusions Preserved:** September and November 2026 attendance, booking, and open cash session records (`ae55af90-d88f-41fd-bd61-792f87e7cd76` opened `2026-09-29`, `f3b01f0d-5502-4ce2-a42a-bd24fd54fd02` opened `2026-11-24`) are strictly untouched.

---

## 1. Executive Classification Summary (2026-12-01 onward)

| Category                                                                  |                     Verified Count | Supporting Evidence Source                                                                                                              | Authorization Requirement                                                                                                              |
| ------------------------------------------------------------------------- | ---------------------------------: | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Overdue Open Shifts (`checked_out_at IS NULL`, `shift_date < 2026-12-10`) |                                 10 | `staff_shift_checkins` + `bookings` join (`0` bookings on shift date)                                                                   | Owner / Branch Manager authorization + staff finishing-time confirmation                                                               |
| Provisionally Auto-Closed Attendance Awaiting Confirmation                |                                 38 | `staff_shift_checkins` (`clock_out_method = 'system_auto_close'`, `clock_out_confirmation_required = true`)                             | Staff self-service confirmation or CRM/Manager approval                                                                                |
| Open December Attendance Exceptions (`status = 'open'`)                   |                                 96 | `attendance_exceptions` (`42 missed_checkout`, `27 overtime`, `13 unscheduled`, `7 late`, `4 manual`, `3 early_leave`)                  | Role-appropriate review (`missed_checkout` linked to `checkin_id`: 38; unlinked scan-only: 4)                                          |
| Duplicate Scan Events (`outcome = 'noop'`)                                |                                  1 | `qr_scan_events` (`reason_code = 'duplicate_scan'`)                                                                                     | None — handled automatically as idempotent noop                                                                                        |
| Missing Clock-In / Recovery Scans (`outcome = 'exception'`)               |                                 42 | `qr_scan_events` (`22 missing_schedule`, `10 off_day_exception`, `6 outside_schedule_window`, `4 likely_closing_scan_without_clock_in`) | Missing schedule/off-day requires schedule setup or manager override                                                                   |
| Blocked Device Scans (`outcome = 'blocked'`)                              |                                  2 | `qr_scan_events` (`device_limit_reached`)                                                                                               | CRM/Manager registered-device reset/approval                                                                                           |
| Active Staff Lacking Active Weekly Schedule Rows                          |                                 15 | `staff` left join `staff_schedules (is_active = true)`                                                                                  | Distinguish exempt (`owner`, `digital_marketer`) from mandatory operational roles (`4 csr`, `3 driver`, `5 therapist`, `1 salon_head`) |
| Overtime Check-ins (`worked_minutes > 480`, max verified = `774`)         | 72 (27 open `overtime` exceptions) | `staff_shift_checkins` (`worked_minutes <= 960`)                                                                                        | Authorized supervisor / payroll review per credited-time policy                                                                        |
| Orphaned Resolved-Checkin `missed_checkout` Exceptions                    |                                  0 | `attendance_exceptions` joined with `staff_shift_checkins`                                                                              | None                                                                                                                                   |
| Past-Day December Unresolved Bookings (`2026-12-01`..`2026-12-09`)        |                8 (across 5 orders) | `bookings` (`pending_crm_confirmation`, `unpaid`, `not_started`)                                                                        | Authorized CRM disposition (expire/cancel/confirm — no fabricated settlement)                                                          |
| Sep/Nov Historical Open Cash Sessions                                     |                                  2 | `cash_sessions` (`2026-09-29` Branch 1, `2026-11-24` Branch 2)                                                                          | **OUT OF SCOPE** — untouched; isolated from morning handover detection                                                                 |

---

## 2. Overdue Open Attendance Shifts (`10` records)

All `10` December open shifts (`checked_out_at IS NULL`, `shift_date < 2026-12-10`) belong to therapists / service leads with recorded `scheduled_start_at` and `scheduled_end_at`, zero recorded `bookings` on that date (`bookings_on_date = 0`, `last_service_completed_at = null`, `has_open_service = null`), and `clock_in_method = 'qr'`. None exceed bounded shift windows.

- **Proposed Corrected State:** Invoke bounded provisional closing (`provisional_auto_closed_at = NOW()`, `clock_out_method = 'system_auto_close'`, `clock_out_confirmation_required = true`) bounded at `scheduled_end_at`, opening a paired `missed_checkout` confirmation workflow without inventing unverified overtime.
- **Authorization Requirement:** Explicit owner deployment approval of `20261210120000_attendance_operational_integrity.sql` + authorized reconciliation run.
- **Operational Impact:** Stops overdue active shift timer bleed without fabricating staff physical scan-outs; allows clean next-day clock-ins.
- **Audit & Rollback Requirements:** Snapshot prior `staff_shift_checkins` rows (`checked_out_at IS NULL`) and write audit log rows recording `reason = 'WEB-ATT-02_DEC_RECONCILIATION'`; rollback restores `checked_out_at = NULL`, `provisional_auto_closed_at = NULL`, `clock_out_confirmation_required = false`.

| Check-in ID                            | Branch   | Staff ID                               | Role / Type              | Shift Date | Checked-In (UTC)      | Scheduled End (UTC)   | Proposed Bounded Close                |
| -------------------------------------- | -------- | -------------------------------------- | ------------------------ | ---------- | --------------------- | --------------------- | ------------------------------------- |
| `3a0daa51-1eb5-42e3-8199-8d604b570cf4` | Branch 2 | `59c87918-45ad-4219-9739-ac0760b904da` | therapist / staff        | 2026-12-09 | `2026-12-09 05:58:24` | `2026-12-09 12:00:00` | Provisional at `12:00:00+00` (`361`m) |
| `6b640529-988b-47df-ab97-8c7722de9f78` | Branch 2 | `93b43802-26e1-41ba-91a0-7d1491d5e0f5` | therapist / staff        | 2026-12-09 | `2026-12-09 05:37:39` | `2026-12-09 12:00:00` | Provisional at `12:00:00+00` (`382`m) |
| `1d8bff3a-0bb0-4936-9d1c-86e3efedc26a` | Branch 2 | `855af1d6-5789-4a30-8fb4-6e89656ad8ea` | therapist / staff        | 2026-12-09 | `2026-12-09 02:46:58` | `2026-12-09 10:00:00` | Provisional at `10:00:00+00` (`433`m) |
| `cffa2145-8861-467d-ae42-6dba8fc22e49` | Branch 2 | `3b87724c-5bd9-4f57-92e1-9cae511bc338` | therapist / staff        | 2026-12-09 | `2026-12-09 02:03:31` | `2026-12-09 10:00:00` | Provisional at `10:00:00+00` (`476`m) |
| `e17f69db-5fb1-4272-bd6d-d04d6507b83b` | Branch 1 | `ecbd131a-d29b-472b-a70e-76cff9734cf7` | therapist / staff        | 2026-12-07 | `2026-12-07 06:10:32` | `2026-12-07 14:30:00` | Provisional at `14:30:00+00` (`499`m) |
| `9226509f-d04e-43eb-a5e6-378dcb67ba74` | Branch 1 | `0ff4845e-f5b5-43e3-9a04-159192d753d3` | therapist / staff        | 2026-12-06 | `2026-12-06 09:14:03` | `2026-12-06 13:30:00` | Provisional at `13:30:00+00` (`256`m) |
| `f02365e6-d2a6-4c58-bb17-94433edad304` | Branch 1 | `574f962d-6c3f-464a-a79e-ca1bba326359` | therapist / staff        | 2026-12-06 | `2026-12-06 05:56:18` | `2026-12-06 14:30:00` | Provisional at `14:30:00+00` (`514`m) |
| `f277773b-faf4-4f4e-8d6b-811533bbbe0e` | Branch 2 | `c8fd2b6b-2165-4275-945d-6f242f304467` | therapist / service_head | 2026-12-06 | `2026-12-06 02:06:48` | `2026-12-06 13:00:00` | Provisional at `13:00:00+00` (`653`m) |
| `b2483409-7608-4ee4-9aca-6e7a3b174183` | Branch 1 | `44fc30be-7703-4f0c-9cad-4309148bcb45` | therapist / staff        | 2026-12-05 | `2026-12-05 02:30:53` | `2026-12-05 13:00:00` | Provisional at `13:00:00+00` (`629`m) |
| `355182c7-2417-4825-ad2a-3f0305a6089a` | Branch 1 | `855e7e42-5a72-4376-8448-f7c155c90e21` | therapist / staff        | 2026-12-04 | `2026-12-04 06:08:52` | `2026-12-04 14:30:00` | Provisional at `14:30:00+00` (`501`m) |

---

## 3. Provisionally Closed Attendance Awaiting Staff Confirmation (`38` records)

All `38` December `provisional_auto_closed_at IS NOT NULL` rows already have `checked_out_at = scheduled_end_at`, `clock_out_method = 'system_auto_close'`, and `clock_out_confirmation_required = true` (spanning `2026-12-01` through `2026-12-09`, worked minutes `211`–`774`, covering `33` therapist, `3` nail_tech, and `2` csr shifts).

- **Representative Record IDs:** `faf1a4b1-e80d-4933-9db7-9755cdcac415`, `3797eaef-7878-466a-b6c0-45d095f12234`, `0d06c2fb-9d62-4308-b5d7-eb2762c12493` (Dec 9), `6604c309-4054-4cff-91b9-d7b8afd20918`, `14840bba-4852-42a5-b731-9b209845a54b` (Dec 7), plus `33` additional Dec 1–6 rows (`system_auto_close` matching the `38` linked `missed_checkout` exceptions).
- **Proposed Corrected State:** Retain as-is (`clock_out_confirmation_required = true`) until each employee submits confirmation via Staff Portal self-service or a Branch Manager/CRM supervisor confirms actual departure time in CRM Attendance (which closes the paired `missed_checkout` exception cleanly with audit trail).
- **Reason / Operational Impact:** Preserves honest distinction between verified scan-out and bounded recovery; zero fabricated physical clock-outs.
- **Rollback Considerations:** Not bulk-mutated; individual CRM confirmations use audited `staff_attendance_correction_requests` / attendance adjustment endpoints.

---

## 4. Open December Attendance Exceptions (`96` records) & Scan Telemetry

### 4.1 Exception Breakdown

- **`missed_checkout` (`42` total):** `38` linked to provisionally recovered check-ins; `4` unlinked closing scans (`checkin_id IS NULL`) where prior check-in was missing (`a2010cf4...`, `6c2e20d1...`, `df31769a...`, `a55ea393...`). Require staff submission or CRM resolution linking/creating audited adjustment.
- **`overtime` (`27` total, all linked to check-ins):** Scheduled shift overruns ranging from `20m` to `87m`. Keep open for payroll/supervisor review; classify against verified treatment/dispatch logs.
- **`unscheduled` (`13` total, `checkin_id IS NULL`):** Scans on off-days or missing schedules (e.g., `430fc433...`, `8d71a1c4...`, `dfeb7de4...`). Proposed state: CRM verifies whether override/swap applies; approve override or archive unapproved off-day attempt.
- **`late` (`7` total):** Informational/policy tardiness records (`40m` to `4h 29m`). Proposed state: Acknowledge per branch policy.
- **`manual` (`4` total, `checkin_id IS NULL`):** Scans blocked by legacy `early_clock_in_allowed_minutes = 240` or closing window mismatch (`98e8b3d4...`, `03f6a6dc...`, `f0f8febf...`, `577189eb...`). Under normalized `ATT-OP-002` (480m early window), early arrival evidence would convert cleanly without manual exceptions once V2 settings unify.
- **`early_leave` (`3` total):** Early clock-outs (`3m`–`63m`). Require supervisor verification that no premature scan-toggle caused them.

### 4.2 December `qr_scan_events` Summary

- Successful clock-ins: `111` (`55 clock_in`, `47 stale_checkin_recovered_and_clocked_in`, `9 late_clock_in`).
- Successful clock-outs: `54` (`27 overtime_clock_out`, `24 clock_out`, `3 early_clock_out`).
- Exception / recovery captures: `42` (`22 missing_schedule`, `10 off_day_exception`, `6 outside_schedule_window`, `4 likely_closing_scan_without_clock_in`).
- Prevented / blocked: `1 duplicate_scan` (`noop`), `2 device_limit_reached` (`blocked`).

---

## 5. Active Staff Without Active Weekly Schedules (`15` profiles)

All `15` unscheduled active staff belong to Branch 1 (`c1000000-0000-0000-0000-000000000001`):

- **Likely Exempt / Management (`2`):**
  - `19ef0fd9-caa5-4c20-aa8a-4c21965a9da6` (`managerial` / `owner`)
  - `2cee23f3-fd65-45fc-9a1a-10453f1a18ec` (`managerial` / `digital_marketer`)
- **Mandatory Operational Roles Requiring Schedule Setup OR Explicit Exemption (`13`):**
  - **CSR (`4`):** `19a5eede-62a1-44fd-90e3-abfe76e6a6e7`, `73ecb150-1edc-4aa9-8319-7a4e8f1ae98c`, `9445791c-f802-43a9-ac0f-9b28a7965a90`, `f5dbdaa9-e13f-43c4-9c38-1caae7373a7e`
  - **Driver (`3`):** `5195b4e9-9a7c-48e9-9809-eb9d4c37a5e6`, `cc6ef238-a330-4848-8e9b-77b8d4d0fcfd`, `2d52e4ea-fdcb-4359-b998-ef60977e610a`
  - **Therapist (`5`):** `c30ba778-e2b1-4143-8bf5-6f364e0b7164`, `ede3509f-0556-449d-a47f-347f9fc34e67`, `6f5b5d8a-3c76-4fc2-9cf1-6c422207d35a`, `f60a8cf6-f118-44f0-ae9e-ab951b4c94f6`, `9d149f94-1cb8-443b-8dc6-3662b78a752b`
  - **Salon Head (`1`):** `65e78a36-0999-4e22-9058-26357b946617`
- **Proposed Action:** Branch Manager / Owner assigns weekly templates in `/crm/schedule?tab=setup` (or archives inactive profiles). Rollback: schedule deactivate/delete via schedule editor audit.

---

## 6. Previous-Day Unresolved December Bookings (`8` rows across `5` orders)

All `8` bookings are unpaid (`payment_status = 'unpaid'`), unstarted (`booking_progress_status = 'not_started'`), and stuck in `pending_crm_confirmation` from online booking submissions:

| Order ID                               | Booking IDs                                    | Branch   | Booking Date | Delivery       | Existing State                                                             | Proposed Corrected State                                                        | Authorization                                                |
| -------------------------------------- | ---------------------------------------------- | -------- | ------------ | -------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `7559d181-18ec-4c48-aca9-534abfc736af` | `a4463ec3-4b83-4fca-aed3-f477877c56b3`         | Branch 2 | 2026-12-05   | `in_spa`       | `pending_crm_confirmation` / `unpaid` / `not_started`                      | Review & expire/cancel if abandoned (`cancelled` / expired via CRM disposition) | CRM supervisor confirmation (never auto-mark completed/paid) |
| `59ec5261-3731-4eb1-ac1d-e51c73b61e05` | `80dc24db-fabc-4afc-838c-57e0bcb20ee9`         | Branch 2 | 2026-12-05   | `in_spa`       | `pending_crm_confirmation` / `unpaid` / `not_started`                      | Review & expire/cancel if abandoned                                             | CRM supervisor confirmation                                  |
| `f5b2a480-713a-4d63-9d5f-212b2625d0ca` | `25850ba1-...`, `5ae21562-...`, `0fcb46d3-...` | Branch 2 | 2026-12-07   | `in_spa`       | `pending_crm_confirmation` / `unpaid` / `not_started` (3-line group order) | Dispose entire order consistently (`cancel_booking` / reschedule)               | CRM supervisor confirmation                                  |
| `abda8f4b-dd1e-4dc5-bd62-c9f30e4e7f72` | `9a78ba45-...`, `cdeef926-...`                 | Branch 1 | 2026-12-09   | `home_service` | `pending_crm_confirmation` / `unpaid` / `not_started` (2-line order)       | Confirm outreach or cancel/expire both lines atomically                         | CRM supervisor confirmation                                  |
| `64410995-d0a2-44db-b185-55aa0348a6f2` | `e722198a-5ce4-4497-a99c-f7d7f6a78447`         | Branch 1 | 2026-12-09   | `in_spa`       | `pending_crm_confirmation` / `unpaid` / `not_started`                      | Confirm outreach or cancel/expire                                               | CRM supervisor confirmation                                  |

- **Operational Impact & Isolation:** Confirmed in `src/lib/engine/availability.ts` that queries filter strictly on exact `booking_date`, so these `8` rows do not block today's availability. CRM now surfaces them cleanly via `/crm/bookings?tab=needs-action&dateScope=past`.
- **Audit & Rollback:** Each cancellation/reschedule writes a `booking_audit_events` entry and preserves customer/order history.
