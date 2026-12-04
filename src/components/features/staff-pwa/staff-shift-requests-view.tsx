"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowLeftRight,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Info,
  Send,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  respondToPeerShiftSwapAction,
  submitGroupedShiftRequestsAction,
  type ShiftRequestsPortalData,
} from "@/lib/schedule/shift-swap-actions";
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

export function StaffShiftRequestsView({
  initialData,
  backHref = "/staff/more",
}: {
  initialData: Extract<ShiftRequestsPortalData, { ok: true }>;
  backHref?: string;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<"new" | "active" | "history">(
    initialData.incomingSwaps.length > 0 ? "active" : "new"
  );
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [requestKind, setRequestKind] = useState<"swap" | "coverage">("swap");
  const [colleagueId, setColleagueId] = useState<string>(initialData.colleagues[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [lastResults, setLastResults] = useState<
    Array<{ date: string; ok: boolean; message: string }> | null
  >(null);
  const [pending, startTransition] = useTransition();

  const dayMap = useMemo(
    () => new Map(initialData.days.map((day) => [day.date, day])),
    [initialData.days]
  );

  const selectedColleague = useMemo(
    () => initialData.colleagues.find((c) => c.id === colleagueId) ?? null,
    [initialData.colleagues, colleagueId]
  );

  const selectableDays = initialData.days;

  function toggleDate(date: string) {
    const info = dayMap.get(date);
    if (!info) return;
    // Do not include rest days or dates that already have a pending request
    if (info.isDayOff || info.hasPendingOutgoing) return;

    setLastResults(null);
    setReviewOpen(false);
    setSelectedDates((prev) =>
      prev.includes(date) ? prev.filter((d) => d !== date) : [...prev, date].sort()
    );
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

  function handleSubmit() {
    if (pending || selectedDates.length === 0 || !colleagueId) return;
    startTransition(async () => {
      const res = await submitGroupedShiftRequestsAction({
        dates: selectedDates,
        colleagueStaffId: colleagueId,
        requestKind,
        reason,
      });
      setLastResults(res.results);
      if (res.submittedCount > 0 && res.failedCount === 0) {
        toast.success(
          `Sent ${res.submittedCount} shift request${res.submittedCount === 1 ? "" : "s"}.`
        );
        setSelectedDates([]);
        setReason("");
        setReviewOpen(false);
      } else if (res.submittedCount > 0 && res.failedCount > 0) {
        toast.warning(
          `${res.submittedCount} sent, ${res.failedCount} could not be submitted. Check per-date outcomes below.`
        );
      } else {
        toast.error(res.results[0]?.message ?? "Could not submit shift request.");
      }
      router.refresh();
    });
  }

  const activeCount = initialData.incomingSwaps.length + initialData.outgoingSwaps.length;

  return (
    <StaffScreen>
      <Link
        href={backHref}
        className="mb-3 inline-flex min-h-10 items-center gap-1.5 text-xs font-semibold text-[#163A2B] hover:underline"
      >
        <ArrowLeft size={15} aria-hidden="true" />
        Back to More
      </Link>

      <header className="mb-4">
        <div className="sp-eyebrow mb-1">Schedule Changes</div>
        <h1
          className="text-[28px] font-medium leading-[1.1] tracking-[-0.02em] text-[#0E2B20]"
          style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
        >
          Shift Requests
        </h1>
        <p className="mt-1.5 text-xs leading-relaxed text-[#6B766E]">
          Swap shifts or request coverage on upcoming working dates. Permanent weekly schedules do
          not change unless a colleague accepts for that specific date.
        </p>
      </header>

      {/* Segmented Tabs */}
      <div
        role="tablist"
        aria-label="Shift requests view"
        className="mb-5 grid grid-cols-3 gap-1 rounded-[16px] border border-[#DEDFD5] bg-[#EDF0E7] p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "new"}
          onClick={() => setTab("new")}
          className={`min-h-10 rounded-[12px] text-xs font-semibold transition ${
            tab === "new" ? "bg-[#163A2B] text-[#FFFDF8]" : "text-[#4A554E] hover:text-[#163A2B]"
          }`}
        >
          New Request
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "active"}
          onClick={() => setTab("active")}
          className={`min-h-10 rounded-[12px] text-xs font-semibold transition ${
            tab === "active"
              ? "bg-[#163A2B] text-[#FFFDF8]"
              : "text-[#4A554E] hover:text-[#163A2B]"
          }`}
        >
          Pending{activeCount ? ` (${activeCount})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "history"}
          onClick={() => setTab("history")}
          className={`min-h-10 rounded-[12px] text-xs font-semibold transition ${
            tab === "history"
              ? "bg-[#163A2B] text-[#FFFDF8]"
              : "text-[#4A554E] hover:text-[#163A2B]"
          }`}
        >
          History
        </button>
      </div>

      {tab === "new" ? (
        <div className="space-y-4">
          {/* Step 1: Select Working Dates */}
          <StaffCard className="p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Calendar size={16} className="text-[#8F733D]" aria-hidden="true" />
                <h2 className="text-sm font-bold text-[#163A2B]">1. Select working dates</h2>
              </div>
              {selectedDates.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDates([]);
                    setReviewOpen(false);
                  }}
                  className="text-[11px] font-semibold text-[#8F733D] underline"
                >
                  Clear ({selectedDates.length})
                </button>
              ) : null}
            </div>
            <p className="mb-3 text-[11px] text-[#6B766E]">
              Tap one or more upcoming scheduled shifts. Rest days and dates with open requests are
              excluded automatically.
            </p>

            <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-7">
              {selectableDays.map((day) => {
                const { weekday, dayNum, month } = formatShortDay(day.date);
                const selected = selectedDates.includes(day.date);
                const disabled = day.isDayOff || day.hasPendingOutgoing;
                return (
                  <button
                    key={day.date}
                    type="button"
                    disabled={disabled}
                    onClick={() => toggleDate(day.date)}
                    aria-pressed={selected}
                    title={
                      day.isDayOff
                        ? `${day.date} · Day off`
                        : day.hasPendingOutgoing
                          ? `${day.date} · Pending request`
                          : `${day.date} · ${day.summary}`
                    }
                    className={`flex min-h-[60px] flex-col items-center justify-center rounded-xl border px-1 py-1.5 text-center transition ${
                      selected
                        ? "border-[#163A2B] bg-[#163A2B] text-[#FFFDF8]"
                        : disabled
                          ? "cursor-not-allowed border-[#DEDFD5]/50 bg-[#EDF0E7]/45 text-[#9AA39C]"
                          : "border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B] hover:border-[#C8A96B]"
                    }`}
                  >
                    <span className="text-[8.5px] font-bold uppercase tracking-wider opacity-75">
                      {weekday}
                    </span>
                    <span className="mt-0.5 text-[14px] font-bold leading-none">{dayNum}</span>
                    <span className="mt-0.5 text-[8.5px] opacity-75">
                      {day.hasPendingOutgoing ? "Wait" : day.isDayOff ? "Off" : month}
                    </span>
                  </button>
                );
              })}
            </div>
          </StaffCard>

          {/* Selected Dates Summary + Request Options */}
          {selectedDates.length > 0 ? (
            <StaffCard className="space-y-4 p-4">
              <div>
                <h2 className="text-sm font-bold text-[#163A2B]">
                  2. Request details ({selectedDates.length} shift
                  {selectedDates.length === 1 ? "" : "s"})
                </h2>
                <div className="mt-2 space-y-1.5">
                  {selectedDates.map((date) => {
                    const day = dayMap.get(date);
                    const peerInfo = selectedColleague?.scheduleByDate[date];
                    return (
                      <div
                        key={date}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[#DEDFD5] bg-[#F7F3EB]/65 px-3 py-2 text-xs"
                      >
                        <div>
                          <div className="font-semibold text-[#163A2B]">
                            {formatStaffDateLabel(date) ?? date}
                          </div>
                          <div className="text-[11px] text-[#6B766E]">
                            Your shift: {day?.summary ?? "Scheduled"}
                          </div>
                        </div>
                        {selectedColleague && peerInfo ? (
                          <span className="rounded-full bg-[#DFE8DF] px-2.5 py-0.5 text-[10px] font-semibold text-[#163A2B]">
                            Peer: {peerInfo.summary}
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Request Mode */}
              <div>
                <div className="mb-1.5 text-xs font-bold text-[#163A2B]">Request type</div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRequestKind("swap");
                      setReviewOpen(false);
                    }}
                    className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition ${
                      requestKind === "swap"
                        ? "border-[#163A2B] bg-[#DFE8DF] text-[#163A2B]"
                        : "border-[#DEDFD5] bg-[#FFFDF8] text-[#6B766E]"
                    }`}
                  >
                    <ArrowLeftRight size={14} aria-hidden="true" />
                    Shift Swap
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRequestKind("coverage");
                      setReviewOpen(false);
                    }}
                    className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition ${
                      requestKind === "coverage"
                        ? "border-[#163A2B] bg-[#DFE8DF] text-[#163A2B]"
                        : "border-[#DEDFD5] bg-[#FFFDF8] text-[#6B766E]"
                    }`}
                  >
                    <Users size={14} aria-hidden="true" />
                    Coverage
                  </button>
                </div>
              </div>

              {/* Eligible Colleague */}
              <div>
                <label
                  htmlFor="shift-request-colleague"
                  className="mb-1.5 block text-xs font-bold text-[#163A2B]"
                >
                  Choose eligible branch colleague
                </label>
                {initialData.colleagues.length === 0 ? (
                  <p className="rounded-xl bg-[#EDF0E7] p-3 text-xs text-[#6B766E]">
                    No eligible same-role colleagues found in your branch.
                  </p>
                ) : (
                  <select
                    id="shift-request-colleague"
                    value={colleagueId}
                    onChange={(e) => {
                      setColleagueId(e.target.value);
                      setReviewOpen(false);
                    }}
                    className="h-11 w-full rounded-xl border border-[#DEDFD5] bg-[#FFFDF8] px-3 text-xs font-semibold text-[#163A2B] focus:border-[#163A2B] focus:outline-none"
                  >
                    {initialData.colleagues.map((col) => (
                      <option key={col.id} value={col.id}>
                        {col.fullName}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Reason */}
              <div>
                <label
                  htmlFor="shift-request-reason"
                  className="mb-1.5 block text-xs font-bold text-[#163A2B]"
                >
                  Reason
                </label>
                <textarea
                  id="shift-request-reason"
                  rows={2}
                  maxLength={300}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setReviewOpen(false);
                  }}
                  placeholder="Share why you need this swap or coverage…"
                  className="w-full rounded-xl border border-[#DEDFD5] bg-[#FFFDF8] p-3 text-xs text-[#163A2B] focus:border-[#163A2B] focus:outline-none"
                />
              </div>

              {/* Review Step Before Sending */}
              {!reviewOpen ? (
                <button
                  type="button"
                  disabled={!colleagueId || pending}
                  onClick={() => setReviewOpen(true)}
                  className="flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-[#163A2B] px-5 text-sm font-semibold text-[#FFFDF8] transition active:scale-[0.99] disabled:opacity-50"
                >
                  Review request summary
                </button>
              ) : (
                <div className="space-y-3 rounded-2xl border border-[#C8A96B] bg-[#EEE3CA]/35 p-3.5">
                  <div className="flex items-start gap-2 text-xs text-[#163A2B]">
                    <Info size={15} className="mt-0.5 shrink-0 text-[#8F733D]" aria-hidden="true" />
                    <div>
                      <p className="font-bold">
                        {requestKind === "coverage" ? "Coverage" : "Shift swap"} request for{" "}
                        {selectedDates.length} date{selectedDates.length === 1 ? "" : "s"} to{" "}
                        {selectedColleague?.fullName}
                      </p>
                      <p className="mt-1 text-[11px] text-[#4A554E]">
                        Each date is sent individually for colleague confirmation. Attendance QR rules
                        update only after acceptance.
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => setReviewOpen(false)}
                      className="min-h-11 flex-1 rounded-full border border-[#DEDFD5] bg-[#FFFDF8] text-xs font-semibold text-[#163A2B]"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={handleSubmit}
                      className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#163A2B] text-xs font-semibold text-[#FFFDF8] disabled:opacity-50"
                    >
                      <Send size={14} aria-hidden="true" />
                      {pending ? "Submitting…" : "Confirm & send"}
                    </button>
                  </div>
                </div>
              )}
            </StaffCard>
          ) : null}

          {/* Explicit Per-Date Outcomes */}
          {lastResults && lastResults.length > 0 ? (
            <StaffCard className="space-y-2 p-4">
              <div className="text-xs font-bold text-[#163A2B]">Per-date submission results</div>
              {lastResults.map((item) => (
                <div
                  key={item.date}
                  className={`rounded-xl border px-3 py-2 text-xs ${
                    item.ok
                      ? "border-[#C4D4C5] bg-[#DFE8DF]/70 text-[#163A2B]"
                      : "border-[#DFC2BD] bg-[#FAF0EE] text-[#A44B3F]"
                  }`}
                >
                  <div className="font-semibold">{formatStaffDateLabel(item.date) ?? item.date}</div>
                  <div className="mt-0.5 text-[11px]">{item.message}</div>
                </div>
              ))}
            </StaffCard>
          ) : null}
        </div>
      ) : null}

      {tab === "active" ? (
        <div className="space-y-3">
          {initialData.incomingSwaps.length === 0 && initialData.outgoingSwaps.length === 0 ? (
            <StaffCard className="p-6 text-center">
              <p className="text-sm font-semibold text-[#163A2B]">No pending shift requests</p>
              <p className="mt-1 text-xs text-[#6B766E]">
                Requests waiting for colleague confirmation appear here.
              </p>
            </StaffCard>
          ) : null}

          {initialData.incomingSwaps.map((swap) => (
            <StaffCard key={swap.notificationId} className="space-y-2.5 border-[#C8A96B] p-4">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EEE3CA] px-2.5 py-0.5 text-[10.5px] font-bold text-[#785925]">
                <Sparkles className="size-3" aria-hidden="true" />
                Incoming · {formatStaffDateLabel(swap.targetDate) ?? swap.targetDate}
              </span>
              <p className="text-sm font-bold text-[#163A2B]">
                {swap.requesterName} requested a shift change
              </p>
              <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#F7F3EB] p-2.5 text-xs">
                <div>
                  <span className="block text-[10px] text-[#6B766E]">
                    You cover ({swap.requesterName}):
                  </span>
                  <strong className="text-[#163A2B]">{swap.requesterShiftSummary}</strong>
                </div>
                <div>
                  <span className="block text-[10px] text-[#6B766E]">
                    {swap.requesterName} takes:
                  </span>
                  <strong className="text-[#163A2B]">{swap.colleagueShiftSummary}</strong>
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
          ))}

          {initialData.outgoingSwaps.map((swap) => (
            <StaffCard
              key={swap.notificationId}
              className="flex items-center justify-between gap-3 p-4 text-xs"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <Clock size={16} className="mt-0.5 shrink-0 text-[#8F733D]" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="font-bold text-[#163A2B]">
                    {formatStaffDateLabel(swap.targetDate) ?? swap.targetDate}
                  </div>
                  <div className="mt-0.5 text-[#4A554E]">
                    Waiting for <strong>{swap.colleagueName}</strong> ({swap.requesterShiftSummary})
                  </div>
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
          ))}
        </div>
      ) : null}

      {tab === "history" ? (
        <div className="space-y-2.5">
          {initialData.history.length === 0 ? (
            <StaffCard className="p-6 text-center">
              <p className="text-sm font-semibold text-[#163A2B]">No shift request history</p>
              <p className="mt-1 text-xs text-[#6B766E]">
                Accepted, declined, and cancelled requests appear here.
              </p>
            </StaffCard>
          ) : (
            initialData.history.map((item) => (
              <StaffCard key={item.notificationId} className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-bold text-[#163A2B]">{item.title}</div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      item.type === "shift_swap_accepted"
                        ? "bg-[#DFE8DF] text-[#163A2B]"
                        : "bg-[#EDF0E7] text-[#6B766E]"
                    }`}
                  >
                    {item.type === "shift_swap_accepted" ? (
                      <>
                        <CheckCircle2 size={11} aria-hidden="true" />
                        Approved
                      </>
                    ) : item.type === "shift_swap_declined" ? (
                      "Declined"
                    ) : (
                      "Resolved"
                    )}
                  </span>
                </div>
                {item.body ? (
                  <p className="mt-1 text-xs leading-relaxed text-[#4A554E]">{item.body}</p>
                ) : null}
                <p className="mt-1.5 text-[11px] text-[#6B766E]">
                  {formatStaffNoticeTimestamp(item.resolvedAt ?? item.createdAt)}
                </p>
              </StaffCard>
            ))
          )}
        </div>
      ) : null}
    </StaffScreen>
  );
}
