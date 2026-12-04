"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronLeft, ChevronRight, Clock3, Home, MapPin, Stethoscope } from "lucide-react";
import { formatWeekRange } from "@/lib/staff-portal/week";
import { StaffShiftSwapBar } from "@/components/features/staff-portal/shift-swap-panel";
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
      <div className="px-5 pb-2 pt-4">
        <div className="mx-auto max-w-[460px]">
          <div className="sp-eyebrow mb-1">My week</div>
          <div className="flex items-start justify-between gap-3">
            <StaffScreenHeader title="Schedule" subtitle={rangeLabel} />

            <div className="flex gap-1.5 pt-1">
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

          <StaffShiftSwapBar selectedDate={selectedDay?.date ?? initialDate} />
          <div className="mt-4 grid grid-cols-7 gap-1">
            {days.map((day) => {
              const selected = day.date === selectedDay?.date;
              const hasWork = day.appointmentCount > 0;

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
                      ? "flex h-16 flex-col items-center justify-center rounded-[15px] bg-[#163A2B] text-[#F7F3EB]"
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
                  {hasWork && !selected ? (
                    <span className="mt-1 h-[3px] w-[3px] rounded-full bg-[#C8A96B]" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-[460px] px-5 pb-6 pt-3">
        {selectedDay ? (
          <>
            <div className="mb-3 flex items-end justify-between gap-3">
              <div>
                <div
                  className="text-[18px] font-medium text-[#0E2B20]"
                  style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
                >
                  {selectedDateLabel}
                </div>
                <div className="mt-0.5 text-[11px] text-[#6C746D]">
                  {selectedDay.appointmentCount} service
                  {selectedDay.appointmentCount === 1 ? "" : "s"}
                </div>
              </div>

              {selectedDay.isDayOff ? (
                <span className="rounded-full bg-[#EEE3CA] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.04em] text-[#785925]">
                  Day Off
                </span>
              ) : selectedDay.workHoursLabel ? (
                <span className="rounded-full bg-[#E0EADF] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.04em] text-[#2F5C43]">
                  On Duty
                </span>
              ) : null}
            </div>

            {selectedDay.isDayOff ? (
              <StaffCard className="px-5 py-7 text-center">
                <div
                  className="text-[20px] font-medium text-[#163A2B]"
                  style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
                >
                  Day off
                </div>
                <div className="mt-1 text-[12px] text-[#6C746D]">
                  No scheduled shift for this day.
                </div>
              </StaffCard>
            ) : (
              <div className="relative">
                <div className="absolute bottom-5 left-[95px] top-5 w-px bg-[#CCD4C9]" />

                <div className="space-y-2.5">
                  {selectedDay.workHoursLabel ? (
                    <div className="relative grid grid-cols-[82px_1fr] gap-4">
                      <div className="pt-4 text-right text-[11px] font-bold text-[#6C746D]">
                        Shift
                      </div>

                      <div className="relative rounded-[17px] bg-[#EDF0E7] px-4 py-3">
                        <span className="absolute -left-[23px] top-[18px] size-2.5 rounded-full border-2 border-[#F7F3EB] bg-[#163A2B]" />

                        <div className="flex items-center gap-2.5">
                          <div className="grid size-9 place-items-center rounded-full bg-[#FFFDF8] text-[#163A2B]">
                            <Clock3 size={17} />
                          </div>

                          <div>
                            <div className="text-[13px] font-bold text-[#163A2B]">
                              Regular Shift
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
                      <div
                        key={appointment.id}
                        className="relative grid grid-cols-[82px_1fr] gap-4"
                      >
                        <div className="pt-4 text-right font-mono text-[11px] font-bold text-[#163A2B]">
                          {appointment.timeLabel}
                        </div>

                        <div
                          className={
                            homeService
                              ? "relative rounded-[17px] border border-[#C8A96B]/45 bg-[#FFFDF8] px-4 py-3"
                              : "relative rounded-[17px] border border-[#DEDFD5] bg-[#FFFDF8] px-4 py-3"
                          }
                        >
                          <span
                            className={
                              homeService
                                ? "absolute -left-[23px] top-[18px] size-2.5 rounded-full border-2 border-[#C8A96B] bg-[#F7F3EB]"
                                : "absolute -left-[23px] top-[18px] size-2.5 rounded-full border-2 border-[#163A2B] bg-[#163A2B]"
                            }
                          />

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
                                <div className="text-[13px] font-bold text-[#1B2821]">
                                  {appointment.serviceName}
                                </div>

                                {stateLabel ? (
                                  <StaffStatusChip>{stateLabel}</StaffStatusChip>
                                ) : null}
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
              </div>
            )}

            <div className="mt-6 rounded-[17px] bg-[#EDF0E7] px-4 py-3 text-[12px] leading-relaxed text-[#6C746D]">
              Temporary shift swaps change QR attendance only for their approved date. They never
              rewrite your permanent schedule.
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

