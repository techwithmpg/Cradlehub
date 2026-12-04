"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronLeft, ChevronRight, Clock3, Home, MapPin, Stethoscope } from "lucide-react";
import { formatWeekRange } from "@/lib/staff-portal/week";
import {
  StaffSnapshotRecorder,
  useStaffSafeMemory,
} from "@/components/features/staff-pwa/safe-memory";
import {
  StaffCard,
  StaffScreenHeader,
  StaffStatusChip,
} from "@/components/features/staff-pwa/native-foundation";
import type { StaffWeekDay, StaffWeekNavigation } from "@/lib/staff-portal/week";

type TherapistScheduleListProps = {
  nav: StaffWeekNavigation;
  days: StaffWeekDay[];
};

function appointmentStatusLabel(status: string): string | null {
  if (status === "completed") return "Done";
  if (status === "in_progress") return "Active";
  return null;
}

export function TherapistScheduleList({ nav, days }: TherapistScheduleListProps) {
  const pathname = usePathname();
  const memory = useStaffSafeMemory();

  const initialDate =
    days.find((day) => day.isToday)?.date ??
    days.find((day) => !day.isDayOff)?.date ??
    days[0]?.date ??
    "";

  const [selectedDate, setSelectedDate] = useState(() => {
    const remembered = memory?.readPreference("scheduleDate");
    return remembered && days.some((day) => day.date === remembered) ? remembered : initialDate;
  });

  const selectedDay = useMemo(
    () => days.find((day) => day.date === selectedDate) ?? days[0] ?? null,
    [days, selectedDate]
  );

  const rangeLabel = formatWeekRange(nav.fromDate, nav.toDate);

  const basePath =
    pathname === "/staff" || pathname?.startsWith("/staff/")
      ? "/staff/schedule"
      : "/staff-portal/schedule";

  const previousHref = `${basePath}?weekStart=${nav.previousWeekStart}`;
  const nextHref = `${basePath}?weekStart=${nav.nextWeekStart}`;

  const selectedDateLabel = selectedDay
    ? new Date(`${selectedDay.date}T00:00:00`).toLocaleDateString("en-PH", {
        weekday: "long",
        month: "long",
        day: "numeric",
      })
    : "";

  return (
    <div className="bg-[#F7F3EB]">
      <StaffSnapshotRecorder
        snapshot={{
          screen: "schedule",
          label: "Schedule",
          counts: [
            {
              label: "This week",
              value: days.reduce((total, day) => total + day.appointmentCount, 0),
            },
            { label: "Selected day", value: selectedDay?.appointmentCount ?? 0 },
          ],
        }}
      />
      <div className="px-[18px] pb-2 pt-4">
        <div className="mx-auto max-w-[460px]">
          <div className="sp-eyebrow mb-1">My week</div>
          <div className="flex items-start justify-between gap-3">
            <StaffScreenHeader title="Schedule" subtitle={rangeLabel} />

            <div className="flex shrink-0 gap-1.5 pt-1">
              <Link
                href={previousHref}
                aria-label="Previous week"
                className="grid size-11 place-items-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B] transition active:scale-95"
              >
                <ChevronLeft size={18} />
              </Link>

              <Link
                href={nextHref}
                aria-label="Next week"
                className="grid size-11 place-items-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B] transition active:scale-95"
              >
                <ChevronRight size={18} />
              </Link>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-7 gap-1">
            {days.map((day) => {
              const selected = day.date === selectedDay?.date;
              const hasWork = day.appointmentCount > 0;
              const onDuty = !day.isDayOff && Boolean(day.workHoursLabel);

              return (
                <button
                  key={day.date}
                  type="button"
                  onClick={() => {
                    setSelectedDate(day.date);
                    memory?.writePreference("scheduleDate", day.date);
                  }}
                  className={
                    selected
                      ? "flex h-16 flex-col items-center justify-center rounded-[15px] bg-[#163A2B] text-[#F7F3EB] transition"
                      : "flex h-16 flex-col items-center justify-center rounded-[15px] text-[#6C746D] transition hover:bg-[#EDF0E7]/70"
                  }
                >
                  <span
                    className={
                      selected
                        ? "text-[9px] font-semibold uppercase text-[#F7F3EB]/80"
                        : day.isToday
                          ? "text-[9px] font-bold uppercase text-[#163A2B]"
                          : "text-[9px] font-semibold uppercase text-[#6C746D]"
                    }
                  >
                    {day.isToday ? "Today" : day.dayNameShort}
                  </span>

                  <span className="mt-1.5 text-[14px] font-bold">{day.dayOfMonth}</span>
                  <span className="mt-1 flex items-center gap-0.5">
                    {hasWork ? (
                      <span
                        className={`h-[3px] w-[3px] rounded-full ${
                          selected ? "bg-[#EEE3CA]" : "bg-[#C8A96B]"
                        }`}
                      />
                    ) : null}
                    {onDuty && !hasWork ? (
                      <span
                        className={`h-[3px] w-[3px] rounded-full ${
                          selected ? "bg-[#DFE8DF]" : "bg-[#8FA696]"
                        }`}
                      />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-[460px] px-[18px] pb-8 pt-3">
        {selectedDay ? (
          <>
            <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
              <div className="min-w-0">
                <div
                  className="text-[18px] font-medium leading-snug text-[#0E2B20]"
                  style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
                >
                  {selectedDateLabel}
                </div>
                <div className="mt-0.5 text-[11px] text-[#6C746D]">
                  {selectedDay.appointmentCount} assigned service
                  {selectedDay.appointmentCount === 1 ? "" : "s"}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {selectedDay.hasOverride ? (
                  <span className="rounded-full bg-[#EEE3CA] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.04em] text-[#785925]">
                    Approved change
                  </span>
                ) : null}
                {selectedDay.isDayOff ? (
                  <span className="rounded-full bg-[#EEE3CA] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.04em] text-[#785925]">
                    Day Off
                  </span>
                ) : selectedDay.workHoursLabel ? (
                  <span className="rounded-full bg-[#DFE8DF] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.04em] text-[#163A2B]">
                    On Duty
                  </span>
                ) : (
                  <span className="rounded-full bg-[#EDF0E7] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.04em] text-[#6B766E]">
                    Unscheduled
                  </span>
                )}
              </div>
            </div>

            {selectedDay.isDayOff ? (
              <StaffCard className="px-5 py-6 text-center">
                <div
                  className="text-[20px] font-medium text-[#163A2B]"
                  style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
                >
                  Day off
                </div>
                <div className="mt-1 text-[12px] text-[#6C746D]">
                  No scheduled duty for this day.
                </div>
              </StaffCard>
            ) : (
              <div className="space-y-2.5">
                {selectedDay.workHoursLabel ? (
                  <div className="flex items-stretch gap-2.5">
                    <div className="w-[68px] shrink-0 pt-4 text-right text-[10.5px] font-bold uppercase tracking-[0.06em] text-[#6C746D]">
                      Duty
                    </div>
                    <div className="relative flex w-4 shrink-0 justify-center">
                      <span className="absolute inset-y-0 w-px bg-[#CCD4C9]" aria-hidden="true" />
                      <span
                        className="relative z-10 mt-[18px] size-2.5 rounded-full border-2 border-[#F7F3EB] bg-[#163A2B]"
                        aria-hidden="true"
                      />
                    </div>
                    <div className="min-w-0 flex-1 rounded-[17px] bg-[#EDF0E7] px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <div className="grid size-9 shrink-0 place-items-center rounded-full bg-[#FFFDF8] text-[#163A2B]">
                          <Clock3 size={17} aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-[13px] font-bold text-[#163A2B]">
                            {selectedDay.hasOverride ? "Updated Shift" : "Scheduled Duty"}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-[#6C746D]">
                            {selectedDay.workHoursLabel}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}

                {selectedDay.appointments.map((appointment) => {
                  const homeService = appointment.bookingType === "home_service";
                  const stateLabel = appointmentStatusLabel(appointment.status);

                  return (
                    <div key={appointment.id} className="flex items-stretch gap-2.5">
                      <div className="w-[68px] shrink-0 pt-4 text-right font-mono text-[11px] font-bold text-[#163A2B]">
                        {appointment.timeLabel}
                      </div>
                      <div className="relative flex w-4 shrink-0 justify-center">
                        <span className="absolute inset-y-0 w-px bg-[#CCD4C9]" aria-hidden="true" />
                        <span
                          className={
                            homeService
                              ? "relative z-10 mt-[18px] size-2.5 rounded-full border-2 border-[#C8A96B] bg-[#F7F3EB]"
                              : "relative z-10 mt-[18px] size-2.5 rounded-full border-2 border-[#163A2B] bg-[#163A2B]"
                          }
                          aria-hidden="true"
                        />
                      </div>
                      <div
                        className={
                          homeService
                            ? "min-w-0 flex-1 rounded-[17px] border border-[#C8A96B]/45 bg-[#FFFDF8] px-4 py-3"
                            : "min-w-0 flex-1 rounded-[17px] border border-[#DEDFD5] bg-[#FFFDF8] px-4 py-3"
                        }
                      >
                        <div className="flex items-start gap-3">
                          <div
                            className={
                              homeService
                                ? "grid size-9 shrink-0 place-items-center rounded-full bg-[#EEE3CA] text-[#80622F]"
                                : "grid size-9 shrink-0 place-items-center rounded-full bg-[#E9EDE4] text-[#163A2B]"
                            }
                          >
                            {homeService ? <Home size={17} /> : <Stethoscope size={17} />}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 truncate text-[13px] font-bold text-[#1B2821]">
                                {appointment.serviceName}
                              </div>

                              {stateLabel ? <StaffStatusChip>{stateLabel}</StaffStatusChip> : null}
                            </div>

                            {homeService ? (
                              <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#80622F]">
                                <Home size={12} />
                                Home Service
                              </div>
                            ) : appointment.roomName ? (
                              <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#6C746D]">
                                <MapPin size={12} />
                                {appointment.roomName}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {selectedDay.appointments.length === 0 && !selectedDay.workHoursLabel ? (
                  <div className="rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8] px-4 py-6 text-center text-[12px] text-[#6C746D]">
                    Nothing scheduled for this day.
                  </div>
                ) : null}
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

