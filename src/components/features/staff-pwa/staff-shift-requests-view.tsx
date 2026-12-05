"use client";

import { useCallback, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  Calendar,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  respondToPeerShiftSwapAction,
  submitGroupedShiftRequestsAction,
} from "@/lib/schedule/shift-swap-actions";
import {
  evaluateShiftCoordinationPair,
  formatManilaDateLabel,
  MAX_GROUPED_SHIFT_REQUEST_DATES,
  type ShiftRequestKind,
  type ShiftRequestLifecycleStatus,
  type ShiftRequestsPortalColleague,
  type ShiftRequestsPortalData,
  type ShiftRequestsPortalDay,
  type SummarizedShift,
} from "@/lib/schedule/shift-coordination";
import {
  formatStaffDateLabel,
  formatStaffNoticeTimestamp,
} from "@/lib/staff-pwa/notice-formatting";
import { StaffCard, StaffScreen } from "@/components/features/staff-pwa/native-foundation";

function formatShortDay(ymd: string): { weekday: string; dayNum: string; month: string } {
  const parsed = new Date(`${ymd}T12:00:00+08:00`);
  return {
    weekday: new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "Asia/Manila" }).format(
      parsed
    ),
    dayNum: new Intl.DateTimeFormat("en-US", { day: "numeric", timeZone: "Asia/Manila" }).format(
      parsed
    ),
    month: new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "Asia/Manila" }).format(
      parsed
    ),
  };
}

function toSummarizedShift(
  day:
    | Pick<
        ShiftRequestsPortalDay,
        "isWorking" | "windowsCount" | "summary" | "startTime" | "endTime" | "endsNextDay"
      >
    | undefined
): SummarizedShift {
  if (!day) {
    return {
      isWorking: false,
      windowsCount: 0,
      summary: "Day Off",
      startTime: null,
      endTime: null,
      shiftType: null,
      endsNextDay: false,
    };
  }
  return {
    isWorking: day.isWorking,
    windowsCount: day.windowsCount,
    summary: day.summary,
    startTime: day.startTime,
    endTime: day.endTime,
    shiftType: "single",
    endsNextDay: day.endsNextDay,
  };
}

const LIFECYCLE_BADGE: Record<
  ShiftRequestLifecycleStatus | "failed",
  { label: string; className: string }
> = {
  awaiting_colleague: {
    label: "Awaiting colleague",
    className: "bg-[#F3E9D2] text-[#7D5B1E]",
  },
  accepted: {
    label: "Accepted",
    className: "bg-[#DFE8DF] text-[#163A2B]",
  },
  declined: {
    label: "Declined",
    className: "bg-[#FAF0EE] text-[#A44B3F]",
  },
  cancelled: {
    label: "Cancelled",
    className: "bg-[#EDF0E7] text-[#5B675E]",
  },
  expired: {
    label: "Expired",
    className: "bg-[#EFECE6] text-[#6B766E]",
  },
  failed: {
    label: "Failed",
    className: "bg-[#FAF0EE] text-[#A44B3F]",
  },
};

type WizardStep = 1 | 2 | 3 | 4;

type DateOutcome = {
  date: string;
  ok: boolean;
  message: string;
};

export function StaffShiftRequestsView({
  initialData,
  backHref = "/staff/more",
}: {
  initialData: Extract<ShiftRequestsPortalData, { ok: true }>;
  backHref?: string;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<"new" | "incoming" | "sent" | "history">(
    initialData.incomingSwaps.length > 0 ? "incoming" : "new"
  );
  const [wizardStep, setWizardStep] = useState<WizardStep>(1);
  const [requestKind, setRequestKind] = useState<ShiftRequestKind>("swap");
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [colleagueId, setColleagueId] = useState<string>(initialData.colleagues[0]?.id ?? "");
  const [colleagueSearch, setColleagueSearch] = useState("");
  const [reason, setReason] = useState("");
  const [lastResults, setLastResults] = useState<DateOutcome[] | null>(null);
  const [pending, startTransition] = useTransition();

  const dayMap = useMemo(
    () => new Map(initialData.days.map((day) => [day.date, day])),
    [initialData.days]
  );

  const selectedColleague = useMemo(
    () => initialData.colleagues.find((c) => c.id === colleagueId) ?? null,
    [initialData.colleagues, colleagueId]
  );

  const evaluateColleagueForDates = useCallback(
    (
      colleague: ShiftRequestsPortalColleague,
      dates: string[],
      kind: ShiftRequestKind
    ) => {
      const perDate = dates.map((date) => {
        const myDay = dayMap.get(date);
        const colDay = colleague.scheduleByDate[date];
        const check = evaluateShiftCoordinationPair({
          requestKind: kind,
          targetDate: date,
          todayYmd: initialData.todayYmd,
          requester: {
            id: initialData.myStaffId,
            full_name: initialData.myName,
            branch_id: initialData.branchId,
            system_role: colleague.systemRole,
            staff_type: colleague.staffType,
            is_active: true,
          },
          colleague: {
            id: colleague.id,
            full_name: colleague.fullName,
            branch_id: initialData.branchId,
            system_role: colleague.systemRole,
            staff_type: colleague.staffType,
            is_active: true,
          },
          requesterShift: toSummarizedShift(myDay),
          colleagueShift: toSummarizedShift(colDay),
          requesterLabel: initialData.myName,
          colleagueLabel: colleague.fullName,
        });

        return {
          date,
          myShift: toSummarizedShift(myDay),
          colleagueShift: toSummarizedShift(colDay),
          check,
        };
      });

      const eligibleCount = perDate.filter((d) => d.check.eligible).length;
      const hasIdenticalWarning = perDate.some(
        (d) => !d.check.eligible && d.check.reasonCode === "identical_shifts"
      );
      const hasBusyCoverageWarning = perDate.some(
        (d) => !d.check.eligible && d.check.reasonCode === "coverage_colleague_busy"
      );

      return {
        perDate,
        eligibleCount,
        allEligible: perDate.length > 0 && eligibleCount === perDate.length,
        hasIdenticalWarning,
        hasBusyCoverageWarning,
      };
    },
    [
      dayMap,
      initialData.branchId,
      initialData.myName,
      initialData.myStaffId,
      initialData.todayYmd,
    ]
  );

  const colleagueEvaluations = useMemo(() => {
    return initialData.colleagues
      .filter((colleague) =>
        colleagueSearch.trim()
          ? colleague.fullName.toLowerCase().includes(colleagueSearch.trim().toLowerCase())
          : true
      )
      .map((colleague) => ({
        colleague,
        evaluation: evaluateColleagueForDates(colleague, selectedDates, requestKind),
      }))
      .sort((a, b) => Number(b.evaluation.eligibleCount) - Number(a.evaluation.eligibleCount));
  }, [initialData.colleagues, colleagueSearch, selectedDates, requestKind, evaluateColleagueForDates]);

  const selectedEvaluation = useMemo(() => {
    if (!selectedColleague) return null;
    return evaluateColleagueForDates(selectedColleague, selectedDates, requestKind);
  }, [selectedColleague, selectedDates, requestKind, evaluateColleagueForDates]);

  function selectRequestKind(nextKind: ShiftRequestKind) {
    setRequestKind(nextKind);
    setLastResults(null);
    if (nextKind === "coverage") {
      // Remove rest-day dates when switching to Coverage
      setSelectedDates((prev) => prev.filter((date) => Boolean(dayMap.get(date)?.isWorking)));
    }
  }

  function isDateSelectable(day: ShiftRequestsPortalDay): boolean {
    if (day.hasPendingOutgoing) return false;
    if (day.windowsCount > 1) return false;
    if (requestKind === "coverage" && !day.isWorking) return false;
    return true;
  }

  function toggleDate(date: string) {
    const info = dayMap.get(date);
    if (!info || !isDateSelectable(info)) return;

    setLastResults(null);
    setSelectedDates((prev) => {
      if (prev.includes(date)) {
        return prev.filter((d) => d !== date);
      }
      if (prev.length >= MAX_GROUPED_SHIFT_REQUEST_DATES) {
        toast.error(`Select up to ${MAX_GROUPED_SHIFT_REQUEST_DATES} dates per batch.`);
        return prev;
      }
      return [...prev, date].sort();
    });
  }

  function handleRespond(notificationId: string, decision: "accept" | "decline") {
    startTransition(async () => {
      const res = await respondToPeerShiftSwapAction({ notificationId, decision });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.success(res.message);
      router.refresh();
    });
  }

  function submitDates(datesToSubmit: string[], preservePreviousSuccesses = false) {
    if (!selectedColleague || datesToSubmit.length === 0) return;

    startTransition(async () => {
      const res = await submitGroupedShiftRequestsAction({
        dates: datesToSubmit,
        colleagueStaffId: selectedColleague.id,
        requestKind,
        reason: reason.trim() || undefined,
      });

      setLastResults((prev) => {
        if (!preservePreviousSuccesses || !prev) return res.results;
        const map = new Map<string, DateOutcome>();
        for (const r of prev) {
          if (r.ok) map.set(r.date, r);
        }
        for (const r of res.results) {
          map.set(r.date, r);
        }
        return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
      });

      if (res.submittedCount > 0 && res.failedCount === 0) {
        toast.success(
          `${res.submittedCount} ${requestKind === "coverage" ? "coverage" : "shift swap"} request${res.submittedCount > 1 ? "s" : ""} sent to ${selectedColleague.fullName}.`
        );
        setSelectedDates([]);
        setReason("");
        router.refresh();
      } else if (res.submittedCount > 0 && res.failedCount > 0) {
        toast.warning(`${res.submittedCount} sent, ${res.failedCount} could not be sent.`);
        router.refresh();
      } else {
        toast.error(res.results[0]?.message ?? "Could not send shift request. Please retry.");
      }
    });
  }

  function resetWizard() {
    setLastResults(null);
    setSelectedDates([]);
    setReason("");
    setWizardStep(1);
  }

  const failedDates = useMemo(
    () => (lastResults ?? []).filter((r) => !r.ok).map((r) => r.date),
    [lastResults]
  );

  const stepTitles: Record<WizardStep, string> = {
    1: "Request type",
    2: "Select dates",
    3: "Choose colleague",
    4: "Review and send",
  };

  const eligibleSendDates = useMemo(() => {
    if (!selectedEvaluation) return [];
    return selectedEvaluation.perDate.filter((d) => d.check.eligible).map((d) => d.date);
  }, [selectedEvaluation]);

  return (
    <StaffScreen className="pb-24">
      <div className="mb-3 flex items-center justify-between gap-2">
        <Link
          href={backHref}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-[#DEDFD5] bg-[#FFFDF8] px-3.5 text-xs font-semibold text-[#163A2B] transition active:scale-95"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          Back
        </Link>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EEE3CA] px-3 py-1 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#163A2B]">
          <Sparkles size={11} aria-hidden="true" />
          Shift Coordination
        </span>
      </div>

      <header className="mb-4">
        <h1 className="font-display text-[26px] font-normal leading-tight text-[#163A2B]">
          Shift Requests
        </h1>
        <p className="mt-1 text-xs leading-relaxed text-[#6B766E]">
          Swap shifts or request day-off coverage. QR attendance and schedules update once your colleague accepts.
        </p>
      </header>

      {/* Primary Section Tabs */}
      <div
        role="tablist"
        aria-label="Shift request sections"
        className="mb-4 grid grid-cols-4 gap-1 rounded-2xl bg-[#E8E8DF] p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "new"}
          onClick={() => setTab("new")}
          className={`min-h-10 rounded-xl px-1.5 text-[11px] font-bold transition ${
            tab === "new" ? "bg-[#FFFDF8] text-[#163A2B] shadow-xs" : "text-[#6C746D]"
          }`}
        >
          New
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "incoming"}
          onClick={() => setTab("incoming")}
          className={`min-h-10 rounded-xl px-1.5 text-[11px] font-bold transition ${
            tab === "incoming" ? "bg-[#FFFDF8] text-[#163A2B] shadow-xs" : "text-[#6C746D]"
          }`}
        >
          Incoming{initialData.incomingSwaps.length > 0 ? ` (${initialData.incomingSwaps.length})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "sent"}
          onClick={() => setTab("sent")}
          className={`min-h-10 rounded-xl px-1.5 text-[11px] font-bold transition ${
            tab === "sent" ? "bg-[#FFFDF8] text-[#163A2B] shadow-xs" : "text-[#6C746D]"
          }`}
        >
          Sent{initialData.outgoingSwaps.length > 0 ? ` (${initialData.outgoingSwaps.length})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "history"}
          onClick={() => setTab("history")}
          className={`min-h-10 rounded-xl px-1.5 text-[11px] font-bold transition ${
            tab === "history" ? "bg-[#FFFDF8] text-[#163A2B] shadow-xs" : "text-[#6C746D]"
          }`}
        >
          History
        </button>
      </div>

      {tab === "new" ? (
        <div className="space-y-3">
          {/* Compact 4-Step Progress Bar */}
          <StaffCard className="p-3.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-[#163A2B]">
              <span>
                Step {wizardStep} of 4 · {stepTitles[wizardStep]}
              </span>
              {selectedDates.length > 0 ? (
                <span className="rounded-full bg-[#DFE8DF] px-2 py-0.5 text-[10px] font-bold text-[#163A2B]">
                  {selectedDates.length} date{selectedDates.length > 1 ? "s" : ""}
                </span>
              ) : null}
            </div>
            <div className="mt-2 grid grid-cols-4 gap-1.5" aria-label="Wizard progress">
              {([1, 2, 3, 4] as const).map((stepNum) => {
                const isCurrent = wizardStep === stepNum;
                const isDone = wizardStep > stepNum;
                const canJump =
                  stepNum === 1 ||
                  (stepNum === 2 && Boolean(requestKind)) ||
                  (stepNum === 3 && selectedDates.length > 0) ||
                  (stepNum === 4 && selectedDates.length > 0 && Boolean(selectedColleague));
                return (
                  <button
                    key={stepNum}
                    type="button"
                    disabled={!canJump}
                    onClick={() => {
                      if (canJump) setWizardStep(stepNum);
                    }}
                    className={`h-2 rounded-full transition ${
                      isCurrent
                        ? "bg-[#163A2B]"
                        : isDone
                          ? "bg-[#5E8C75]"
                          : "bg-[#DEDFD5]"
                    } disabled:cursor-default`}
                    aria-label={`Step ${stepNum}: ${stepTitles[stepNum]}`}
                  />
                );
              })}
            </div>
          </StaffCard>

          {/* STEP 1: REQUEST TYPE */}
          {wizardStep === 1 ? (
            <StaffCard className="space-y-3 p-4">
              <div>
                <h2 className="text-sm font-bold text-[#163A2B]">Choose request type</h2>
                <p className="mt-0.5 text-xs text-[#6B766E]">
                  Pick whether you are trading shifts or asking someone on rest day to cover yours.
                </p>
              </div>

              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => selectRequestKind("swap")}
                  aria-pressed={requestKind === "swap"}
                  className={`w-full rounded-2xl border p-3.5 text-left transition ${
                    requestKind === "swap"
                      ? "border-[#163A2B] bg-[#F1F6F1] shadow-xs"
                      : "border-[#DEDFD5] bg-[#FFFDF8]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ArrowLeftRight size={16} className="text-[#163A2B]" aria-hidden="true" />
                      <span className="text-sm font-bold text-[#163A2B]">Shift Swap</span>
                    </div>
                    {requestKind === "swap" ? (
                      <span className="rounded-full bg-[#163A2B] px-2 py-0.5 text-[10px] font-bold text-[#FFFDF8]">
                        Selected
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#4A554E]">
                    Exchange shifts with a colleague on the selected date(s). Both of your schedules swap once accepted.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => selectRequestKind("coverage")}
                  aria-pressed={requestKind === "coverage"}
                  className={`w-full rounded-2xl border p-3.5 text-left transition ${
                    requestKind === "coverage"
                      ? "border-[#163A2B] bg-[#F1F6F1] shadow-xs"
                      : "border-[#DEDFD5] bg-[#FFFDF8]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck size={16} className="text-[#163A2B]" aria-hidden="true" />
                      <span className="text-sm font-bold text-[#163A2B]">Coverage</span>
                    </div>
                    {requestKind === "coverage" ? (
                      <span className="rounded-full bg-[#163A2B] px-2 py-0.5 text-[10px] font-bold text-[#FFFDF8]">
                        Selected
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#4A554E]">
                    Ask an off-duty colleague to cover your scheduled shift. You become Day Off and do not take another shift.
                  </p>
                </button>
              </div>

              <button
                type="button"
                onClick={() => setWizardStep(2)}
                className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full bg-[#163A2B] px-4 text-xs font-bold text-[#FFFDF8] transition active:scale-[0.99]"
              >
                <span>Continue to Dates</span>
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </StaffCard>
          ) : null}

          {/* STEP 2: SELECT DATES */}
          {wizardStep === 2 ? (
            <StaffCard className="space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-[#163A2B]">
                    Select dates ({requestKind === "coverage" ? "Coverage" : "Shift Swap"})
                  </h2>
                  <p className="mt-0.5 text-xs text-[#6B766E]">
                    Tap one or more upcoming dates (up to {MAX_GROUPED_SHIFT_REQUEST_DATES}).
                  </p>
                </div>
                <Calendar size={16} className="shrink-0 text-[#6B766E]" aria-hidden="true" />
              </div>

              <div className="grid grid-cols-4 gap-2">
                {initialData.days.map((day) => {
                  const parts = formatShortDay(day.date);
                  const isSelected = selectedDates.includes(day.date);
                  const selectable = isDateSelectable(day);
                  const stateNote = day.hasPendingOutgoing
                    ? "Pending"
                    : day.windowsCount > 1
                      ? "Split"
                      : day.isDayOff
                        ? "Off"
                        : day.hasActiveBooking
                          ? "Booked"
                          : null;

                  return (
                    <button
                      key={day.date}
                      type="button"
                      disabled={!selectable}
                      onClick={() => toggleDate(day.date)}
                      aria-pressed={isSelected}
                      aria-label={`${parts.weekday} ${parts.month} ${parts.dayNum} (${day.summary})`}
                      className={`flex min-h-[68px] flex-col items-center justify-center rounded-2xl border px-1.5 py-2 text-center transition ${
                        !selectable
                          ? "cursor-not-allowed border-[#E5E3DA] bg-[#EFECE6]/70 text-[#8D928B] opacity-65"
                          : isSelected
                            ? "border-[#163A2B] bg-[#163A2B] text-[#FFFDF8] shadow-xs"
                            : "border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B]"
                      }`}
                    >
                      <span className="text-[10px] font-semibold uppercase tracking-wide opacity-80">
                        {parts.weekday}
                      </span>
                      <span className="mt-0.5 text-[14px] font-bold leading-none">
                        {parts.dayNum}
                      </span>
                      <span className="mt-1 text-[9.5px] leading-none opacity-80">
                        {stateNote ?? parts.month}
                      </span>
                    </button>
                  );
                })}
              </div>

              {selectedDates.length > 0 ? (
                <div className="rounded-xl bg-[#EDF0E7] p-2.5 text-xs text-[#163A2B]">
                  <p className="font-semibold">
                    Selected: {selectedDates.map((d) => formatManilaDateLabel(d)).join(", ")}
                  </p>
                  {selectedDates.some((d) => dayMap.get(d)?.hasActiveBooking) ? (
                    <p className="mt-1 flex items-start gap-1.5 text-[11px] text-[#7D5B1E]">
                      <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                      <span>
                        One or more selected dates already have an active booking assigned to you. Ask CRM if bookings need reassignment before leaving your shift.
                      </span>
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setWizardStep(1)}
                  className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] px-4 text-xs font-semibold text-[#163A2B]"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={selectedDates.length === 0}
                  onClick={() => setWizardStep(3)}
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#163A2B] px-4 text-xs font-bold text-[#FFFDF8] disabled:opacity-45"
                >
                  <span>Choose Colleague</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            </StaffCard>
          ) : null}

          {/* STEP 3: CHOOSE COLLEAGUE */}
          {wizardStep === 3 ? (
            <StaffCard className="space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-[#163A2B]">Choose colleague</h2>
                  <p className="mt-0.5 text-xs text-[#6B766E]">
                    Compare schedules for your {selectedDates.length} selected date{selectedDates.length > 1 ? "s" : ""}.
                  </p>
                </div>
                <Users size={16} className="shrink-0 text-[#6B766E]" aria-hidden="true" />
              </div>

              {initialData.colleagues.length > 4 ? (
                <input
                  type="search"
                  value={colleagueSearch}
                  onChange={(e) => setColleagueSearch(e.target.value)}
                  placeholder="Search colleague name…"
                  aria-label="Search colleague"
                  className="min-h-10 w-full rounded-xl border border-[#DEDFD5] bg-[#FFFDF8] px-3 text-xs text-[#163A2B]"
                />
              ) : null}

              {initialData.colleagues.length === 0 ? (
                <p className="rounded-xl bg-[#FAF0EE] p-3 text-xs text-[#A44B3F]">
                  No eligible colleagues found in your branch.
                </p>
              ) : (
                <div className="max-h-[340px] space-y-2 overflow-y-auto pr-0.5">
                  {colleagueEvaluations.map(({ colleague, evaluation }) => {
                    const isSelected = colleague.id === colleagueId;
                    const firstDay = evaluation.perDate[0];
                    const statusBadge = evaluation.allEligible
                      ? { label: "Eligible", cls: "bg-[#DFE8DF] text-[#163A2B]" }
                      : evaluation.eligibleCount > 0
                        ? {
                            label: `${evaluation.eligibleCount}/${selectedDates.length} dates eligible`,
                            cls: "bg-[#F3E9D2] text-[#7D5B1E]",
                          }
                        : evaluation.hasIdenticalWarning
                          ? { label: "Identical shift", cls: "bg-[#FAF0EE] text-[#A44B3F]" }
                          : evaluation.hasBusyCoverageWarning
                            ? { label: "On duty", cls: "bg-[#FAF0EE] text-[#A44B3F]" }
                            : { label: "Unavailable", cls: "bg-[#EFECE6] text-[#6B766E]" };

                    return (
                      <button
                        key={colleague.id}
                        type="button"
                        onClick={() => {
                          setColleagueId(colleague.id);
                          setLastResults(null);
                        }}
                        aria-pressed={isSelected}
                        className={`w-full rounded-2xl border p-3 text-left transition ${
                          isSelected
                            ? "border-[#163A2B] bg-[#F1F6F1] shadow-xs"
                            : "border-[#DEDFD5] bg-[#FFFDF8]"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-bold text-[#163A2B]">
                              {colleague.fullName}
                            </div>
                            {firstDay ? (
                              <div className="mt-0.5 text-[11px] text-[#4A554E]">
                                {selectedDates.length === 1
                                  ? `Theirs: ${firstDay.colleagueShift.summary}`
                                  : `First date (${formatManilaDateLabel(firstDay.date)}): ${firstDay.colleagueShift.summary}`}
                              </div>
                            ) : null}
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${statusBadge.cls}`}
                          >
                            {statusBadge.label}
                          </span>
                        </div>

                        {firstDay && !firstDay.check.eligible ? (
                          <p className="mt-1.5 text-[11px] leading-snug text-[#A44B3F]">
                            {firstDay.check.message}
                          </p>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setWizardStep(2)}
                  className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] px-4 text-xs font-semibold text-[#163A2B]"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={!selectedColleague || (selectedEvaluation?.eligibleCount ?? 0) === 0}
                  onClick={() => setWizardStep(4)}
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#163A2B] px-4 text-xs font-bold text-[#FFFDF8] disabled:opacity-45"
                >
                  <span>Review and Send</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            </StaffCard>
          ) : null}

          {/* STEP 4: REVIEW AND SEND */}
          {wizardStep === 4 ? (
            <StaffCard className="space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-[#163A2B]">Review and send</h2>
                  <p className="mt-0.5 text-xs text-[#6B766E]">
                    Confirm each date before sending to {selectedColleague?.fullName ?? "colleague"}.
                  </p>
                </div>
                <span className="rounded-full bg-[#EEE3CA] px-2.5 py-0.5 text-[10px] font-bold text-[#163A2B]">
                  {requestKind === "coverage" ? "Coverage" : "Shift Swap"}
                </span>
              </div>

              {selectedEvaluation ? (
                <div className="space-y-1.5 rounded-2xl bg-[#EDF0E7] p-3 text-xs">
                  {selectedEvaluation.perDate.map((row) => {
                    const yourNext =
                      requestKind === "coverage"
                        ? "Day Off"
                        : row.colleagueShift.summary;
                    const theirNext = row.myShift.summary;
                    return (
                      <div
                        key={row.date}
                        className="rounded-xl border border-[#DEDFD5] bg-[#FFFDF8] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 font-bold text-[#163A2B]">
                          <span>{formatManilaDateLabel(row.date)}</span>
                          {!row.check.eligible ? (
                            <span className="rounded-full bg-[#FAF0EE] px-2 py-0.5 text-[10px] font-bold text-[#A44B3F]">
                              Skipped
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-1 grid grid-cols-2 gap-2 text-[11px] text-[#4A554E]">
                          <div>
                            <span className="block text-[10px] text-[#6B766E]">You become</span>
                            <strong className="text-[#163A2B]">{yourNext}</strong>
                          </div>
                          <div>
                            <span className="block text-[10px] text-[#6B766E]">
                              {selectedColleague?.fullName ?? "Colleague"} gets
                            </span>
                            <strong className="text-[#163A2B]">{theirNext}</strong>
                          </div>
                        </div>
                        {!row.check.eligible ? (
                          <p className="mt-1 text-[10.5px] text-[#A44B3F]">{row.check.message}</p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="shift-request-reason"
                  className="mb-1 block text-xs font-semibold text-[#163A2B]"
                >
                  Note for colleague (optional)
                </label>
                <textarea
                  id="shift-request-reason"
                  rows={2}
                  maxLength={200}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Family errand, can swap back next week"
                  className="w-full rounded-xl border border-[#DEDFD5] bg-[#FFFDF8] px-3 py-2 text-xs text-[#163A2B]"
                />
              </div>

              {lastResults ? (
                <div className="space-y-1.5 rounded-2xl border border-[#DEDFD5] bg-[#FAF8F2] p-3 text-xs">
                  <p className="font-bold text-[#163A2B]">Submission results</p>
                  {lastResults.map((res) => (
                    <div
                      key={res.date}
                      className="flex items-start justify-between gap-2 rounded-xl bg-[#FFFDF8] px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#163A2B]">
                          {formatManilaDateLabel(res.date)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#4A554E]">{res.message}</div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          res.ok
                            ? LIFECYCLE_BADGE.awaiting_colleague.className
                            : LIFECYCLE_BADGE.failed.className
                        }`}
                      >
                        {res.ok ? "Sent" : "Failed"}
                      </span>
                    </div>
                  ))}
                  {failedDates.length > 0 ? (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => submitDates(failedDates, true)}
                      className="mt-1 inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-full bg-[#163A2B] px-3 text-xs font-bold text-[#FFFDF8] disabled:opacity-50"
                    >
                      <RefreshCw size={13} aria-hidden="true" />
                      Retry Failed Dates ({failedDates.length})
                    </button>
                  ) : (
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={resetWizard}
                        className="min-h-10 flex-1 rounded-full border border-[#DEDFD5] bg-[#FFFDF8] px-3 text-xs font-semibold text-[#163A2B]"
                      >
                        New Request
                      </button>
                      <button
                        type="button"
                        onClick={() => setTab("sent")}
                        className="min-h-10 flex-1 rounded-full bg-[#163A2B] px-3 text-xs font-bold text-[#FFFDF8]"
                      >
                        View Sent
                      </button>
                    </div>
                  )}
                </div>
              ) : null}

              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setWizardStep(3)}
                  className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] px-4 text-xs font-semibold text-[#163A2B]"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={pending || eligibleSendDates.length === 0 || failedDates.length > 0}
                  onClick={() => submitDates(eligibleSendDates, false)}
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#163A2B] px-4 text-xs font-bold text-[#FFFDF8] disabled:opacity-45"
                >
                  <Send size={14} aria-hidden="true" />
                  <span>
                    {pending
                      ? "Sending…"
                      : `Send ${requestKind === "coverage" ? "Coverage" : "Shift Swap"} (${eligibleSendDates.length})`}
                  </span>
                </button>
              </div>
            </StaffCard>
          ) : null}
        </div>
      ) : null}

      {/* INCOMING REQUESTS */}
      {tab === "incoming" ? (
        <div className="space-y-2.5">
          {initialData.incomingSwaps.length === 0 ? (
            <StaffCard className="p-6 text-center">
              <p className="text-sm font-semibold text-[#163A2B]">No incoming requests</p>
              <p className="mt-1 text-xs text-[#6B766E]">
                Requests sent to you by colleagues or coordinated via CRM appear here.
              </p>
            </StaffCard>
          ) : (
            initialData.incomingSwaps.map((swap) => {
              const badge = LIFECYCLE_BADGE[swap.lifecycleStatus];
              return (
                <StaffCard key={swap.notificationId} className="space-y-2.5 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EEE3CA] px-2.5 py-0.5 text-[10.5px] font-bold text-[#163A2B]">
                      {swap.requestKind === "coverage" ? "Coverage Request" : "Shift Swap"} ·{" "}
                      {formatStaffDateLabel(swap.targetDate) ?? swap.targetDate}
                    </span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${badge.className}`}>
                      {badge.label}
                    </span>
                  </div>

                  <div className="text-sm font-bold text-[#163A2B]">
                    {swap.requesterName} asks for{" "}
                    {swap.requestKind === "coverage" ? "shift coverage" : "a shift swap"}
                  </div>

                  {swap.initiatorMode === "crm_assisted" ? (
                    <p className="text-[11px] text-[#5B675E]">
                      Coordinated via {swap.crmCoordinatorName ?? "Front Desk CRM"} · Requires your approval
                    </p>
                  ) : null}

                  <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#EDF0E7] p-2.5 text-xs">
                    <div>
                      <span className="block text-[10.5px] text-[#6B766E]">You work</span>
                      <strong className="text-[#163A2B]">{swap.requesterShiftSummary}</strong>
                    </div>
                    <div>
                      <span className="block text-[10.5px] text-[#6B766E]">
                        {swap.requesterName} works
                      </span>
                      <strong className="text-[#163A2B]">
                        {swap.requestKind === "coverage" ? "Day Off" : swap.colleagueShiftSummary}
                      </strong>
                    </div>
                  </div>

                  {swap.note ? (
                    <p className="text-xs italic text-[#4A554E]">“{swap.note}”</p>
                  ) : null}

                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => handleRespond(swap.notificationId, "accept")}
                      className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#163A2B] px-3 text-xs font-semibold text-[#FFFDF8] disabled:opacity-50"
                    >
                      <Check size={14} aria-hidden="true" />
                      Accept
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => handleRespond(swap.notificationId, "decline")}
                      className="inline-flex min-h-10 items-center justify-center gap-1 rounded-full border border-[#DEDFD5] bg-[#FFFDF8] px-4 text-xs font-semibold text-[#163A2B] disabled:opacity-50"
                    >
                      <X size={14} aria-hidden="true" />
                      Decline
                    </button>
                  </div>
                </StaffCard>
              );
            })
          )}
        </div>
      ) : null}

      {/* SENT REQUESTS */}
      {tab === "sent" ? (
        <div className="space-y-2.5">
          {initialData.outgoingSwaps.length === 0 ? (
            <StaffCard className="p-6 text-center">
              <p className="text-sm font-semibold text-[#163A2B]">No awaiting sent requests</p>
              <p className="mt-1 text-xs text-[#6B766E]">
                Requests waiting for a colleague&apos;s response appear here.
              </p>
            </StaffCard>
          ) : (
            initialData.outgoingSwaps.map((swap) => {
              const badge = LIFECYCLE_BADGE[swap.lifecycleStatus];
              return (
                <StaffCard
                  key={swap.notificationId}
                  className="flex items-start justify-between gap-3 p-4 text-xs"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <Clock size={16} className="mt-0.5 shrink-0 text-[#8F733D]" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold text-[#163A2B]">
                          {formatStaffDateLabel(swap.targetDate) ?? swap.targetDate}
                        </span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${badge.className}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="mt-1 text-[#4A554E]">
                        {swap.requestKind === "coverage" ? "Coverage" : "Shift Swap"} with{" "}
                        <strong>{swap.colleagueName}</strong> ({swap.requesterShiftSummary})
                      </div>
                      {swap.initiatorMode === "crm_assisted" ? (
                        <div className="mt-0.5 text-[10.5px] text-[#5B675E]">
                          Initiated via {swap.crmCoordinatorName ?? "Front Desk CRM"}
                        </div>
                      ) : null}
                      <div className="mt-1 text-[10.5px] text-[#6B766E]">
                        Sent {formatStaffNoticeTimestamp(swap.createdAt)}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => handleRespond(swap.notificationId, "decline")}
                    className="shrink-0 rounded-full border border-[#DFC2BD] bg-[#FAF0EE] px-3 py-1.5 text-[11px] font-semibold text-[#A44B3F] disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </StaffCard>
              );
            })
          )}
        </div>
      ) : null}

      {/* HISTORY */}
      {tab === "history" ? (
        <div className="space-y-2.5">
          {initialData.history.length === 0 ? (
            <StaffCard className="p-6 text-center">
              <p className="text-sm font-semibold text-[#163A2B]">No shift request history</p>
              <p className="mt-1 text-xs text-[#6B766E]">
                Accepted, declined, cancelled, and expired requests appear here.
              </p>
            </StaffCard>
          ) : (
            initialData.history.map((item) => {
              const badge = LIFECYCLE_BADGE[item.lifecycleStatus];
              return (
                <StaffCard key={item.notificationId} className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#163A2B]">
                        {item.requestKind === "coverage" ? "Coverage" : "Shift Swap"} ·{" "}
                        {item.targetDate
                          ? (formatStaffDateLabel(item.targetDate) ?? item.targetDate)
                          : item.title}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[#4A554E]">
                        {item.requesterName} ↔ {item.colleagueName}
                      </div>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${badge.className}`}
                    >
                      {item.lifecycleStatus === "accepted" ? (
                        <CheckCircle2 size={11} aria-hidden="true" />
                      ) : null}
                      {badge.label}
                    </span>
                  </div>
                  {item.body ? (
                    <p className="mt-1.5 text-xs leading-relaxed text-[#4A554E]">{item.body}</p>
                  ) : null}
                  <p className="mt-1.5 text-[11px] text-[#6B766E]">
                    {formatStaffNoticeTimestamp(item.resolvedAt ?? item.createdAt)}
                  </p>
                </StaffCard>
              );
            })
          )}
        </div>
      ) : null}
    </StaffScreen>
  );
}
