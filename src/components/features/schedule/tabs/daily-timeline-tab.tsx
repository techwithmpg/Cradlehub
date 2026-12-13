"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, Loader2, RefreshCw, Settings2 } from "lucide-react";
import { toast } from "sonner";
import type { DailyScheduleStaffRow } from "@/lib/queries/schedule";
import type { StaffScheduleItem } from "@/components/features/staff-schedule/staff-schedule-types";
import { AdminDialog, AdminOverlayBody, AdminOverlayHeader } from "@/components/shared/overlays";
import { useAdministrativeBookingModal } from "@/components/features/bookings/administrative-booking-modal-provider";
import { CrmEditStaffProfileModal } from "@/components/features/crm/staff/crm-edit-staff-profile-modal";
import { StaffServiceEditorSheet } from "@/components/features/staff/staff-service-editor-sheet";
import { CheckAvailabilityModal } from "@/components/features/crm/schedule/check-availability-modal";
import { AdjustScheduleDialog } from "@/components/features/schedule-adjustment/adjust-schedule-dialog";
import { StaffScheduleCalendarModal } from "@/components/features/staff-schedule/staff-schedule-calendar-modal";
import {
  getCrmScheduleStaffProfileAction,
  type CrmScheduleStaffProfileData,
} from "@/app/(dashboard)/crm/schedule/actions";
import { updateStaffServicesFromCrmAction } from "@/lib/actions/crm-staff-services";
import { buildLiveScheduleConflicts } from "@/lib/schedule/live-schedule-conflicts";
import type {
  LiveScheduleConflict,
  LiveScheduleConflictQuickAction,
} from "@/lib/schedule/live-schedule-conflict-types";
import type { SchedulingRules } from "@/lib/scheduling/types";
import { getStaffAdminName } from "@/lib/staff/display-name";
import type { AvailabilityTab } from "@/components/features/crm/schedule/edit-availability-types";
import type { AdjustScheduleMode } from "@/components/features/schedule-adjustment/adjust-schedule-types";
import { runDailyTimelineConflictAction } from "./daily-timeline-conflict-actions";
import { DailyTimelineBoard } from "./daily-timeline-board";
import {
  buildStaffTypeMap,
  getShiftGroup,
  getStaffGroupKey,
  getTimelineStatus,
  rowMatchesShiftFilter,
  STAFF_GROUPS,
  type StaffGroupKey,
  type TimelineFilters,
} from "./daily-timeline-operations";
import { DailyTimelineCoverageCard } from "./daily-timeline-coverage-card";
import { DailyTimelineSelectionCard } from "./daily-timeline-selection-card";
import type { DailyTimelineStaffAction } from "./daily-timeline-staff-row";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { DailyTimelineSummary } from "./daily-timeline-summary";
import { DailyTimelineToolbar } from "./daily-timeline-toolbar";
import { ScheduleConflictCenterDialog } from "./schedule-conflict-center-dialog";

const DEFAULT_FILTERS: TimelineFilters = { query: "", shift: "all", status: "all" };

function availabilityTabToAdjustMode(tab: AvailabilityTab): AdjustScheduleMode {
  if (tab === "overrides") return "date";
  if (tab === "blocks") return "blocked";
  return "weekly";
}

type Props = {
  branchId: string;
  branchName: string;
  date: string;
  onDateChange?: (nextDate: string) => void;
  staffRows: DailyScheduleStaffRow[];
  availabilityItems: StaffScheduleItem[];
  schedulingRules: SchedulingRules | null;
  loadError: string | null;
  initialNow: string;
  selectedStaffId: string | null;
  selectedBookingId: string | null;
  onSelectedStaffChange: (staffId: string | null) => void;
  onSelectedBookingChange: (bookingId: string | null) => void;
  isRefreshing?: boolean;
  liveErrorMessage?: string | null;
  onRetryLiveData: () => void | Promise<void>;
  onScheduleChanged: () => void | Promise<void>;
};

function parseStaffGroup(value: string | null): StaffGroupKey {
  return STAFF_GROUPS.some((group) => group.key === value) ? (value as StaffGroupKey) : "all";
}

export function DailyTimelineTab({
  branchId,
  branchName,
  date,
  onDateChange,
  staffRows,
  availabilityItems,
  schedulingRules,
  loadError,
  initialNow,
  selectedStaffId,
  selectedBookingId,
  onSelectedStaffChange,
  onSelectedBookingChange,
  isRefreshing = false,
  liveErrorMessage = null,
  onRetryLiveData,
  onScheduleChanged,
}: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { openBookingModal } = useAdministrativeBookingModal();
  const [filters, setFilters] = useState<TimelineFilters>(DEFAULT_FILTERS);
  const [now, setNow] = useState<Date>(() => new Date(initialNow));
  const [profileStaffId, setProfileStaffId] = useState<string | null>(null);
  const [profileData, setProfileData] = useState<CrmScheduleStaffProfileData | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [capabilitiesStaffId, setCapabilitiesStaffId] = useState<string | null>(null);
  const [capabilitiesData, setCapabilitiesData] = useState<CrmScheduleStaffProfileData | null>(
    null
  );
  const [capabilitiesDraft, setCapabilitiesDraft] = useState<string[]>([]);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(false);
  const [fullScheduleStaffId, setFullScheduleStaffId] = useState<string | null>(null);
  const [adjustScheduleTarget, setAdjustScheduleTarget] = useState<{
    staffId: string;
    initialMode: AdjustScheduleMode;
  } | null>(null);
  const [checkAvailabilityOpen, setCheckAvailabilityOpen] = useState(false);
  const [detailStaffId, setDetailStaffId] = useState<string | null>(null);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [availabilityTarget, setAvailabilityTarget] = useState<{
    staffId: string;
    time: string | null;
  } | null>(null);
  const [conflictCenterOpen, setConflictCenterOpen] = useState(false);
  const [isSavingCapabilities, startSavingCapabilities] = useTransition();
  const activeGroup = parseStaffGroup(searchParams.get("staffType"));

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!profileStaffId) return;

    let cancelled = false;

    void getCrmScheduleStaffProfileAction({ staffId: profileStaffId })
      .then((result) => {
        if (cancelled) return;
        if (result.ok) {
          setProfileData(result.data);
        } else {
          setProfileError(result.error);
        }
      })
      .catch(() => {
        if (!cancelled) setProfileError("Staff profile could not be loaded.");
      })
      .finally(() => {
        if (!cancelled) setProfileLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [profileStaffId]);

  useEffect(() => {
    if (!capabilitiesStaffId) return;

    let cancelled = false;

    void getCrmScheduleStaffProfileAction({ staffId: capabilitiesStaffId })
      .then((result) => {
        if (cancelled) return;
        if (result.ok) {
          setCapabilitiesData(result.data);
          setCapabilitiesDraft(result.data.staffServiceIds);
        } else {
          setCapabilitiesError(result.error);
        }
      })
      .catch(() => {
        if (!cancelled) setCapabilitiesError("Service capabilities could not be loaded.");
      })
      .finally(() => {
        if (!cancelled) setCapabilitiesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [capabilitiesStaffId]);

  const staffTypeById = useMemo(() => buildStaffTypeMap(availabilityItems), [availabilityItems]);
  const groupOptions = useMemo(() => {
    const counts = new Map<StaffGroupKey, number>();
    for (const row of staffRows) {
      const key = getStaffGroupKey(staffTypeById.get(row.staff_id));
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return STAFF_GROUPS.map((group) => ({
      ...group,
      count: group.key === "all" ? staffRows.length : (counts.get(group.key) ?? 0),
    })).filter((group) => group.key === "all" || group.count > 0);
  }, [staffRows, staffTypeById]);

  // Enhanced search: matches staff name, client name, service name, or booking ID prefix
  const visibleRows = useMemo(() => {
    const query = filters.query.trim().toLowerCase();
    return staffRows.filter((row) => {
      const staffType = staffTypeById.get(row.staff_id) ?? null;
      const groupMatches = activeGroup === "all" || getStaffGroupKey(staffType) === activeGroup;
      const shiftMatches = rowMatchesShiftFilter(row, filters.shift);
      const status = getTimelineStatus(row, date, now);
      const statusMatches = filters.status === "all" || status === filters.status;
      if (!groupMatches || !shiftMatches || !statusMatches) return false;
      if (!query) return true;
      if (row.staff_name.toLowerCase().includes(query)) return true;
      return row.bookings.some(
        (b) =>
          b.customer.toLowerCase().includes(query) ||
          b.service.toLowerCase().includes(query) ||
          b.id.toLowerCase().includes(query)
      );
    });
  }, [activeGroup, date, filters, now, staffRows, staffTypeById]);

  const conflicts = useMemo(() => {
    const unfilteredAllStaffView =
      activeGroup === "all" &&
      filters.query.trim() === "" &&
      filters.shift === "all" &&
      filters.status === "all";

    return buildLiveScheduleConflicts(visibleRows, {
      date,
      schedulingRules,
      includeCoverageGap: unfilteredAllStaffView,
    });
  }, [activeGroup, date, filters, schedulingRules, visibleRows]);

  const selectedStaff = selectedStaffId
    ? (visibleRows.find((row) => row.staff_id === selectedStaffId) ?? null)
    : null;
  const selectedBooking =
    selectedStaff?.bookings.find((booking) => booking.id === selectedBookingId) ?? null;
  const activeGroupLabel =
    groupOptions.find((group) => group.key === activeGroup)?.label ?? "All Staff";
  const selectedBookingTime = selectedBooking?.start_time.slice(0, 5) ?? null;
  const adjustScheduleItem = adjustScheduleTarget
    ? (availabilityItems.find((item) => item.staff.id === adjustScheduleTarget.staffId) ?? null)
    : null;
  const fullScheduleStaff = useMemo(() => {
    if (!fullScheduleStaffId) return null;
    const item = availabilityItems.find((candidate) => candidate.staff.id === fullScheduleStaffId);
    const row = staffRows.find((candidate) => candidate.staff_id === fullScheduleStaffId);
    if (!item && !row) return null;

    return {
      id: fullScheduleStaffId,
      full_name: item?.staff.full_name ?? row?.staff_name ?? "Staff member",
      nickname: item?.staff.nickname ?? null,
      avatar_url: null,
      staff_type: item?.staff.staff_type ?? staffTypeById.get(fullScheduleStaffId) ?? null,
      system_role: null,
      branch_name: branchName,
    };
  }, [availabilityItems, branchName, fullScheduleStaffId, staffRows, staffTypeById]);

  useEffect(() => {
    if (!selectedStaffId) return;
    if (visibleRows.some((row) => row.staff_id === selectedStaffId)) return;
    onSelectedStaffChange(null);
    onSelectedBookingChange(null);
  }, [onSelectedBookingChange, onSelectedStaffChange, selectedStaffId, visibleRows]);

  const handleDateChangeInternal = useCallback(
    (nextDate: string) => {
      if (onDateChange) {
        onDateChange(nextDate);
        return;
      }
      const params = new URLSearchParams(searchParams.toString());
      params.set("date", nextDate);
      router.replace(`?${params.toString()}`, { scroll: false });
    },
    [onDateChange, router, searchParams]
  );

  const handleGroupChange = useCallback(
    (group: StaffGroupKey) => {
      setDetailStaffId(null);
      const params = new URLSearchParams(searchParams.toString());
      if (group === "all") params.delete("staffType");
      else params.set("staffType", group);
      router.replace(`?${params.toString()}`, { scroll: false });
      onSelectedStaffChange(null);
      onSelectedBookingChange(null);
    },
    [onSelectedBookingChange, onSelectedStaffChange, router, searchParams]
  );

  const handleOpenScheduleSetup = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", "setup");
    router.replace(`?${params.toString()}`, { scroll: false });
  }, [router, searchParams]);

  const requireSelectedStaff = useCallback(
    (action: string): string | null => {
      if (selectedStaff) return selectedStaff.staff_id;
      toast.error("Select a staff member first", { description: action });
      return null;
    },
    [selectedStaff]
  );

  const handleAddBooking = useCallback(
    (target?: { staffId: string; time?: string }) => {
      openBookingModal({
        mode: "standard_future",
        date,
        staffId: target?.staffId ?? selectedStaff?.staff_id,
        time: target ? target.time : (selectedBookingTime ?? undefined),
      });
    },
    [date, openBookingModal, selectedBookingTime, selectedStaff?.staff_id]
  );

  const handleCheckAvailability = useCallback(
    (target?: { staffId: string; time: string | null }) => {
      setAvailabilityTarget(target ?? null);
      setCheckAvailabilityOpen(true);
    },
    []
  );

  const handleEditStaffProfile = useCallback(
    (targetStaffId?: string) => {
      const staffId =
        targetStaffId ?? requireSelectedStaff("Choose a staff row before editing a profile.");
      if (!staffId) return;
      setProfileData(null);
      setProfileError(null);
      setProfileLoading(true);
      setProfileStaffId(staffId);
    },
    [requireSelectedStaff]
  );

  const openCapabilitiesEditor = useCallback((staffId: string) => {
    setCapabilitiesData(null);
    setCapabilitiesDraft([]);
    setCapabilitiesError(null);
    setCapabilitiesLoading(true);
    setCapabilitiesStaffId(staffId);
  }, []);

  const handleEditStaffCapabilities = useCallback(
    (targetStaffId?: string) => {
      const staffId =
        targetStaffId ??
        requireSelectedStaff("Choose a staff row before editing service capabilities.");
      if (!staffId) return;
      openCapabilitiesEditor(staffId);
    },
    [openCapabilitiesEditor, requireSelectedStaff]
  );

  const handleViewFullSchedule = useCallback(
    (targetStaffId?: string) => {
      const staffId =
        targetStaffId ??
        requireSelectedStaff("Choose a staff row before viewing the full schedule.");
      if (!staffId) return;
      setFullScheduleStaffId(staffId);
    },
    [requireSelectedStaff]
  );

  const handleAdjustStaff = useCallback(
    (targetStaffId?: string) => {
      const staffId =
        targetStaffId ?? requireSelectedStaff("Choose a staff row before adjusting availability.");
      if (!staffId) return;
      if (!availabilityItems.some((item) => item.staff.id === staffId)) {
        toast.error("Schedule details are not available for this staff member.");
        return;
      }
      setAdjustScheduleTarget({ staffId, initialMode: "weekly" });
    },
    [requireSelectedStaff, availabilityItems]
  );

  const handleBlockStaffTime = useCallback(
    (targetStaffId?: string) => {
      const staffId =
        targetStaffId ?? requireSelectedStaff("Choose a staff row before blocking staff time.");
      if (!staffId) return;
      if (!availabilityItems.some((item) => item.staff.id === staffId)) {
        toast.error("Schedule details are not available for this staff member.");
        return;
      }
      setAdjustScheduleTarget({ staffId, initialMode: "blocked" });
    },
    [requireSelectedStaff, availabilityItems]
  );

  const handleConflictAction = useCallback(
    (conflict: LiveScheduleConflict, action: LiveScheduleConflictQuickAction) => {
      runDailyTimelineConflictAction({
        conflict,
        action,
        visibleRows,
        availabilityItems,
        selectStaff: onSelectedStaffChange,
        selectBooking: onSelectedBookingChange,
        openScheduleSetup: handleOpenScheduleSetup,
        openFullSchedule: setFullScheduleStaffId,
        openAvailabilityEditor: (staffId, initialTab) =>
          setAdjustScheduleTarget({
            staffId,
            initialMode: availabilityTabToAdjustMode(initialTab),
          }),
        openCheckAvailability: () => setCheckAvailabilityOpen(true),
        notify: (title, description) => toast(title, { description }),
        notifyError: (title, description) => toast.error(title, { description }),
      });
    },
    [
      availabilityItems,
      handleOpenScheduleSetup,
      onSelectedBookingChange,
      onSelectedStaffChange,
      visibleRows,
    ]
  );

  const handleScheduleAdjustmentSaved = useCallback(
    (message?: string) => {
      toast.success(message ?? "Schedule updated.");
      setAdjustScheduleTarget(null);
      void onScheduleChanged();
    },
    [onScheduleChanged]
  );

  const handleProfileUpdated = useCallback(() => {
    toast.success("Staff profile updated.");
    setProfileStaffId(null);
    setProfileData(null);
    void onScheduleChanged();
  }, [onScheduleChanged]);

  const handleToggleCapability = useCallback((serviceId: string) => {
    setCapabilitiesDraft((current) =>
      current.includes(serviceId)
        ? current.filter((id) => id !== serviceId)
        : [...current, serviceId]
    );
  }, []);

  const handleSaveCapabilities = useCallback(
    (serviceIds: string[]) => {
      if (!capabilitiesStaffId) return;
      startSavingCapabilities(async () => {
        const result = await updateStaffServicesFromCrmAction({
          staffId: capabilitiesStaffId,
          serviceIds,
        });

        if (!result.ok) {
          toast.error(result.message ?? "Could not update service capabilities.");
          return;
        }

        toast.success("Service capabilities updated.");
        setCapabilitiesDraft(result.serviceIds);
        setCapabilitiesData((current) =>
          current ? { ...current, staffServiceIds: result.serviceIds } : current
        );
        setCapabilitiesStaffId(null);
        setCapabilitiesData(null);
        void onScheduleChanged();
      });
    },
    [capabilitiesStaffId, onScheduleChanged]
  );

  function runStaffAction(
    staffId: string,
    action: DailyTimelineStaffAction,
    bookingId?: string | null
  ) {
    const target = visibleRows.find((row) => row.staff_id === staffId);

    if (!target) {
      toast.error("Staff member is no longer in this view.");
      return;
    }

    const booking = bookingId ? target.bookings.find((item) => item.id === bookingId) : undefined;
    const time = booking?.start_time.slice(0, 5);

    setDetailStaffId(null);
    onSelectedStaffChange(staffId);
    onSelectedBookingChange(booking?.id ?? null);

    switch (action) {
      case "profile":
        handleEditStaffProfile(staffId);
        break;
      case "capabilities":
        handleEditStaffCapabilities(staffId);
        break;
      case "schedule":
        handleViewFullSchedule(staffId);
        break;
      case "adjust":
        handleAdjustStaff(staffId);
        break;
      case "block":
        handleBlockStaffTime(staffId);
        break;
      case "availability":
        handleCheckAvailability({
          staffId,
          time: time ?? null,
        });
        break;
      case "booking":
        handleAddBooking({ staffId, time });
        break;
    }
  }

  if (loadError) {
    return (
      <DailyTimelineErrorState
        message={loadError}
        onRetry={() => {
          void onRetryLiveData();
        }}
        onOpenScheduleSetup={handleOpenScheduleSetup}
      />
    );
  }

  return (
    <section className="space-y-3" aria-label="Daily Timeline operations board">
      <DailyTimelineToolbar
        date={date}
        initialNow={initialNow}
        onDateChange={handleDateChangeInternal}
        onAddBooking={() => handleAddBooking()}
        groups={groupOptions}
        activeGroup={activeGroup}
        filters={filters}
        onGroupChange={handleGroupChange}
        onFiltersChange={setFilters}
        onCheckAvailability={() => handleCheckAvailability()}
        onBlockStaffTime={() => handleBlockStaffTime()}
        extraActions={
          conflicts.length > 0 ? (
            <Popover open={coverageOpen} onOpenChange={setCoverageOpen}>
              <PopoverTrigger
                type="button"
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-bold text-amber-900 hover:bg-amber-100"
              >
                <AlertTriangle className="size-3.5 text-amber-600" />
                <span>Conflicts</span>
                <span className="rounded-full bg-amber-600 px-1.5 py-0.5 text-[10px] text-white tabular-nums">
                  {conflicts.length}
                </span>
              </PopoverTrigger>

              <PopoverContent
                align="end"
                aria-label="Coverage and conflicts"
                className="w-[min(360px,calc(100vw-32px))] max-h-[75dvh] overflow-y-auto rounded-2xl p-0 shadow-2xl"
              >
                <DailyTimelineCoverageCard
                  rows={visibleRows}
                  conflicts={conflicts}
                  groupLabel={activeGroupLabel}
                  onViewConflictDetails={() => {
                    setCoverageOpen(false);
                    setConflictCenterOpen(true);
                  }}
                />
              </PopoverContent>
            </Popover>
          ) : null
        }
      />

      {isRefreshing || liveErrorMessage ? (
        <div
          className={
            liveErrorMessage
              ? "flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900"
              : "flex items-center gap-2 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-medium text-stone-500"
          }
        >
          <span className="inline-flex items-center gap-2">
            {liveErrorMessage ? (
              <AlertTriangle className="size-3.5" />
            ) : (
              <Loader2 className="size-3.5 animate-spin text-[#006044]" />
            )}
            {liveErrorMessage ?? "Refreshing schedule…"}
          </span>
          {liveErrorMessage ? (
            <button
              type="button"
              onClick={() => {
                void onRetryLiveData();
              }}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-amber-200 bg-white px-2.5 text-[11px] font-bold text-amber-900"
            >
              <RefreshCw className="size-3" /> Retry
            </button>
          ) : null}
        </div>
      ) : null}

      <div data-cradle-timeline-v2 className="grid w-full min-w-0 gap-3">
        <DailyTimelineSummary
          rows={visibleRows}
          staffTypeById={staffTypeById}
          date={date}
          now={now}
          groupLabel={activeGroupLabel}
          conflicts={conflicts}
          onOpenConflicts={() => setConflictCenterOpen(true)}
        />

        <DailyTimelineBoard
          rows={visibleRows}
          date={date}
          now={now}
          staffTypeById={staffTypeById}
          conflicts={conflicts}
          selectedStaffId={selectedStaffId}
          onStaffSelect={(staffId) => {
            setDetailStaffId(null);
            onSelectedStaffChange(staffId);
            onSelectedBookingChange(null);
          }}
          onStaffDetails={(staffId) => {
            onSelectedStaffChange(staffId);
            onSelectedBookingChange(null);
            setDetailStaffId(staffId);
          }}
          onStaffAction={(staffId, action) => {
            runStaffAction(staffId, action);
          }}
          onBookingSelect={(staffId, bookingId) => {
            onSelectedStaffChange(staffId);
            onSelectedBookingChange(bookingId);
            setDetailStaffId(staffId);
          }}
          onSlotClick={(staffId, startTime) => {
            handleAddBooking({ staffId, time: startTime });
          }}
        />
      </div>

      <Sheet
        open={detailStaffId !== null && detailStaffId === selectedStaff?.staff_id}
        onOpenChange={(open) => {
          if (!open) setDetailStaffId(null);
        }}
      >
        <SheetContent
          side="right"
          className="gap-0 overflow-y-auto bg-[#FAF9F6]"
          style={{
            width: "min(440px, 100vw)",
            maxWidth: "none",
          }}
        >
          <SheetHeader className="border-b border-stone-200/80 bg-white pr-12">
            <SheetTitle className="font-display text-lg font-bold text-stone-900">
              {selectedBooking ? "Booking Details" : "Staff Details"}
            </SheetTitle>

            <SheetDescription className="text-xs text-stone-500">
              {branchName} · {date}
            </SheetDescription>
          </SheetHeader>

          {selectedStaff ? (
            <div className="grid min-w-0 gap-3 p-4">
              <DailyTimelineSelectionCard
                staff={selectedStaff}
                booking={selectedBooking}
                staffType={staffTypeById.get(selectedStaff.staff_id) ?? null}
                date={date}
                now={now}
                onEditProfile={() =>
                  runStaffAction(selectedStaff.staff_id, "profile", selectedBookingId)
                }
                onEditCapabilities={() =>
                  runStaffAction(selectedStaff.staff_id, "capabilities", selectedBookingId)
                }
                onViewFullSchedule={() =>
                  runStaffAction(selectedStaff.staff_id, "schedule", selectedBookingId)
                }
                onAdjustSchedule={() =>
                  runStaffAction(selectedStaff.staff_id, "adjust", selectedBookingId)
                }
              />

              <section className="grid gap-2 rounded-2xl border border-stone-200/80 bg-white p-4">
                <h3 className="mb-1 text-xs font-bold uppercase tracking-wider text-stone-400">
                  Scheduling Actions
                </h3>

                <button
                  type="button"
                  onClick={() =>
                    runStaffAction(selectedStaff.staff_id, "availability", selectedBookingId)
                  }
                  className="h-10 rounded-xl bg-[#006044] px-3 text-xs font-bold text-white transition hover:bg-[#004d37]"
                >
                  Check Availability
                </button>

                <button
                  type="button"
                  onClick={() => runStaffAction(selectedStaff.staff_id, "block", selectedBookingId)}
                  className="h-10 rounded-xl border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
                >
                  Block Staff Time
                </button>

                <button
                  type="button"
                  onClick={() =>
                    runStaffAction(selectedStaff.staff_id, "booking", selectedBookingId)
                  }
                  className="h-10 rounded-xl border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
                >
                  New Booking
                </button>
              </section>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      <ScheduleConflictCenterDialog
        open={conflictCenterOpen}
        conflicts={conflicts}
        branchName={branchName}
        date={date}
        onOpenChange={setConflictCenterOpen}
        onAction={handleConflictAction}
      />
      <CheckAvailabilityModal
        open={checkAvailabilityOpen}
        onOpenChange={(open) => {
          setCheckAvailabilityOpen(open);
          if (!open) setAvailabilityTarget(null);
        }}
        initialDate={date}
        initialStaffId={availabilityTarget?.staffId ?? selectedStaff?.staff_id}
        initialTime={availabilityTarget ? availabilityTarget.time : selectedBookingTime}
      />
      <StaffScheduleCalendarModal
        open={fullScheduleStaffId !== null}
        onOpenChange={(open) => {
          if (!open) setFullScheduleStaffId(null);
        }}
        staff={fullScheduleStaff}
        initialDate={date}
        branchName={branchName}
      />
      <AdjustScheduleDialog
        item={adjustScheduleItem}
        open={adjustScheduleTarget !== null && adjustScheduleItem !== null}
        branchId={branchId}
        branchName={branchName}
        initialMode={adjustScheduleTarget?.initialMode}
        initialDate={date}
        onOpenChange={(open) => {
          if (!open) setAdjustScheduleTarget(null);
        }}
        onSaved={handleScheduleAdjustmentSaved}
      />
      <CrmEditStaffProfileModal
        open={profileStaffId !== null && profileData !== null}
        onOpenChange={(open) => {
          if (!open) setProfileStaffId(null);
        }}
        staffMember={profileData?.staffMember ?? null}
        branches={profileData?.branches ?? []}
        services={profileData?.services ?? []}
        staffServiceIds={profileData?.staffServiceIds ?? []}
        serviceAssignmentsError={profileData?.serviceAssignmentsError}
        reviewerSystemRole={profileData?.reviewerSystemRole ?? "staff"}
        onEditServices={() => {
          const staffId = profileData?.staffMember.id;
          if (!staffId) return;
          setProfileStaffId(null);
          setProfileData(null);
          openCapabilitiesEditor(staffId);
        }}
        onSuccess={handleProfileUpdated}
      />
      <StaffServiceEditorSheet
        open={capabilitiesStaffId !== null && capabilitiesData !== null}
        services={capabilitiesData?.services ?? []}
        selectedIds={capabilitiesDraft}
        onToggle={handleToggleCapability}
        onClose={() => {
          setCapabilitiesStaffId(null);
          setCapabilitiesData(null);
        }}
        onSave={handleSaveCapabilities}
        saving={isSavingCapabilities}
        staffName={capabilitiesData ? getStaffAdminName(capabilitiesData.staffMember) : undefined}
      />
      <StaffProfileLoadingDialog
        open={profileStaffId !== null && profileData === null}
        loading={profileLoading}
        error={profileError}
        onClose={() => setProfileStaffId(null)}
      />
      <StaffProfileLoadingDialog
        open={capabilitiesStaffId !== null && capabilitiesData === null}
        loading={capabilitiesLoading}
        error={capabilitiesError}
        loadingTitle="Loading Service Capabilities"
        errorTitle="Capabilities Unavailable"
        loadingDescription="Preparing assigned and available services."
        onClose={() => setCapabilitiesStaffId(null)}
      />
    </section>
  );
}

function DailyTimelineErrorState({
  message,
  onRetry,
  onOpenScheduleSetup,
}: {
  message: string;
  onRetry: () => void;
  onOpenScheduleSetup: () => void;
}) {
  return (
    <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
      <AlertTriangle className="mx-auto size-6 text-red-700" />
      <h2 className="mt-3 text-sm font-bold text-red-950">We could not load the daily schedule.</h2>
      <p className="mt-1 text-xs text-red-800">{message}</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex h-9 items-center gap-2 rounded-xl bg-red-800 px-3.5 text-xs font-semibold text-white"
        >
          <RefreshCw className="size-3.5" /> Refresh timeline
        </button>
        <button
          type="button"
          onClick={onOpenScheduleSetup}
          className="inline-flex h-9 items-center gap-2 rounded-xl border border-red-200 bg-white px-3.5 text-xs font-semibold text-red-900"
        >
          <Settings2 className="size-3.5" /> Open Schedule Setup
        </button>
      </div>
    </div>
  );
}

function StaffProfileLoadingDialog({
  open,
  loading,
  error,
  loadingTitle = "Loading Staff Profile",
  errorTitle = "Profile Unavailable",
  loadingDescription = "Preparing staff profile details.",
  onClose,
}: {
  open: boolean;
  loading: boolean;
  error: string | null;
  loadingTitle?: string;
  errorTitle?: string;
  loadingDescription?: string;
  onClose: () => void;
}) {
  return (
    <AdminDialog
      open={open}
      onOpenChange={(nextOpen) => !nextOpen && onClose()}
      size="sm"
      placement="center"
    >
      <AdminOverlayHeader
        title={error ? errorTitle : loadingTitle}
        description={error ?? loadingDescription}
      />
      <AdminOverlayBody>
        <div className="flex min-h-28 items-center justify-center rounded-xl border border-stone-200 bg-stone-50 px-4 py-6 text-xs font-semibold text-stone-500">
          {loading ? (
            <>
              <Loader2 className="mr-2 size-4 animate-spin text-[#006044]" />
              Loading profile…
            </>
          ) : (
            (error ?? "Staff profile could not be loaded.")
          )}
        </div>
      </AdminOverlayBody>
    </AdminDialog>
  );
}

