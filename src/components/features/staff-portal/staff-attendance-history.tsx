import Link from "@/components/features/staff-pwa/camera-boundary-link";
import { AttendanceCreditDetails } from "@/components/features/attendance/shared/attendance-credit-details";
import { staffPwaAttendanceHref } from "@/lib/staff-pwa/attendance-href";
import { AlertCircle, CalendarDays, CheckCircle2, Clock3, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  StaffAttendanceData,
  StaffAttendanceHistoryRecord,
} from "@/lib/staff-portal/attendance";

function time(value: string | null, timezone: string): string {
  return value
    ? new Date(value).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
        timeZone: timezone,
      })
    : "—";
}

function duration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  return hours > 0 ? `${hours}h ${remaining}m` : `${remaining}m`;
}

function metricSummary(record: StaffAttendanceHistoryRecord): string {
  const metrics = [
    record.lateMinutes > 0 ? `${record.lateMinutes}m late` : null,
    record.earlyLeaveMinutes > 0 ? `${record.earlyLeaveMinutes}m early` : null,
    record.overtimeMinutes > 0 ? `${record.overtimeMinutes}m overtime` : null,
  ].filter(Boolean);
  return metrics.join(" · ") || "On record";
}

export function StaffAttendanceHistory({
  data,
  canonical = false,
}: {
  data: StaffAttendanceData;
  canonical?: boolean;
}) {
  const today = data.currentRecord;
  return (
    <div className="space-y-5">
      {data.issues.length > 0 ? (
        <Card className="border-amber-200 bg-amber-50/60">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <AlertCircle className="size-5 text-amber-700" /> Attendance help
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            {data.issues.map((issue) => (
              <section
                key={issue.id}
                className="grid gap-3 rounded-xl border border-amber-200 bg-white p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-bold text-stone-950">{issue.title}</p>
                    <p className="mt-1 text-sm leading-6 text-stone-700">{issue.guidance}</p>
                  </div>
                  <Badge variant="outline" className="text-amber-800">
                    {issue.waitingForCrm ? "CRM handling" : "You can fix this"}
                  </Badge>
                </div>
                <div className="grid gap-1 rounded-lg bg-stone-50 p-3 text-sm text-stone-700 sm:grid-cols-2">
                  <span>Attendance changed: {issue.attendanceChanged ? "Yes" : "No"}</span>
                  <span>Problem code: {issue.problemCode}</span>
                  <span>Receipt: {issue.supportReceipt}</span>
                  <span>
                    {issue.recurrenceLabel} ({issue.recurrenceCount})
                  </span>
                </div>
                <div className="rounded-lg border border-blue-100 bg-blue-50 p-3 text-sm text-blue-950">
                  <strong>Prevent this next time:</strong> {issue.preventionGuidance}
                </div>
                <Button
                  asChild
                  className="justify-self-start"
                  variant={issue.staffCanComplete ? "default" : "outline"}
                >
                  <Link
                    href={canonical ? staffPwaAttendanceHref(issue.actionHref) : issue.actionHref}
                  >
                    {issue.actionLabel}
                  </Link>
                </Button>
              </section>
            ))}
          </CardContent>
        </Card>
      ) : (
        <Card className="rounded-[17px] border-0 bg-[#EDF0E7] shadow-none">
          <CardContent className="flex items-center gap-3 p-4 text-xs font-medium text-[#163A2B]">
            <ShieldCheck className="size-5 shrink-0 text-[#163A2B]" /> No open Attendance issues need your action.
          </CardContent>
        </Card>
      )}

      {data.priorShiftIssues && data.priorShiftIssues.length > 0 ? (
        <Card className="border-stone-200 bg-stone-50/70">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold text-stone-800">
              Prior shift under CRM review ({data.priorShiftIssues.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-xs text-stone-700">
            {data.priorShiftIssues.map((issue) => (
              <div key={issue.id} className="rounded-lg border border-stone-200 bg-white px-3 py-2">
                <p className="font-semibold text-stone-900">{issue.title}</p>
                <p className="mt-0.5 leading-5 text-stone-600">{issue.guidance}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card className="rounded-[20px] border-[#DEDFD5] bg-[#FFFDF8]/90 shadow-none">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-[15px] font-bold text-[#0E2B20]">
            <Clock3 className="size-5 text-[#163A2B]" /> Today
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Schedule
              </p>
              <p className="mt-1 font-medium">{data.scheduleLabel}</p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Current state
              </p>
              <p className="mt-1 font-medium">{data.todayState.displayLabel}</p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Times
              </p>
              <p className="mt-1 font-medium">
                {time(today?.checkedInAt ?? null, data.todayState.timezone)} –{" "}
                {time(
                  today?.credit ? today.credit.actualClockOutAt : (today?.checkedOutAt ?? null),
                  data.todayState.timezone
                )}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Review
              </p>
              <p
                className={`mt-1 font-medium ${data.todayState.actionRequired ? "text-amber-700" : ""}`}
              >
                {data.todayState.actionRequired
                  ? (data.issues[0]?.title ?? "Attendance needs confirmation")
                  : (today?.reviewLabel ?? "No review needed")}
              </p>
            </div>
          </div>
          {today ? (
            <AttendanceCreditDetails
              snapshot={{ v2: today.credit }}
              timezone={data.todayState.timezone}
            />
          ) : null}
          {today ? (
            <p className="mt-4 rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
              Worked{" "}
              {duration(
                today.status === "checked_in" && today.credit
                  ? data.todayState.workedMinutes
                  : today.workedMinutes
              )}{" "}
              · {metricSummary(today)}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card className="rounded-[20px] border-[#DEDFD5] bg-[#FFFDF8]/90 shadow-none">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-[15px] font-bold text-[#0E2B20]">
            <CalendarDays className="size-5 text-[#163A2B]" /> Attendance history
          </CardTitle>
        </CardHeader>
        <CardContent>
          {data.history.length === 0 ? (
            <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
              No Attendance records in the last 90 days.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Clock times</TableHead>
                    <TableHead>Worked</TableHead>
                    <TableHead>Variance</TableHead>
                    <TableHead>Review</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.history.map((record) => (
                    <TableRow key={record.id}>
                      <TableCell>
                        <span className="font-medium">
                          {new Date(`${record.shiftDate}T00:00:00`).toLocaleDateString([], {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                          })}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {record.shiftType.replaceAll("_", " ")}
                        </span>
                      </TableCell>
                      <TableCell>
                        {time(record.checkedInAt, data.todayState.timezone)} –{" "}
                        {time(
                          record.credit ? record.credit.actualClockOutAt : record.checkedOutAt,
                          data.todayState.timezone
                        )}
                        <AttendanceCreditDetails
                          snapshot={{ v2: record.credit }}
                          timezone={data.todayState.timezone}
                        />
                      </TableCell>
                      <TableCell>{duration(record.workedMinutes)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {metricSummary(record)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={record.reviewState === "review" ? "outline" : "secondary"}
                          className={
                            record.reviewState === "review" ? "gap-1 text-amber-700" : "gap-1"
                          }
                        >
                          {record.reviewState === "review" ? (
                            <AlertCircle className="size-3.5" />
                          ) : (
                            <CheckCircle2 className="size-3.5" />
                          )}
                          {record.reviewLabel}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
