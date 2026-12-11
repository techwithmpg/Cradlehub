"use client";

import { useCallback, useMemo, useState, useTransition } from "react";
import { Loader2, RotateCcw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { updateCrmStaffWeeklyWindowScheduleAction } from "@/lib/actions/crm-schedule-availability";
import { getStaffAdminName } from "@/lib/staff/display-name";
import { EffectiveSchedulePreview } from "@/components/features/schedule-adjustment/effective-schedule-preview";
import { ScheduleImpactSummary } from "@/components/features/schedule-adjustment/schedule-impact-summary";
import { StaffShiftProfileCard } from "@/components/features/schedule-adjustment/staff-shift-profile-card";
import { WeeklyScheduleEditor } from "@/components/features/schedule-adjustment/weekly-schedule-editor";
import type {
  AdjustScheduleDraft,
  ScheduleValidationIssue,
} from "@/components/features/schedule-adjustment/adjust-schedule-types";
import {
  cloneDraft,
  createDraftFromScheduleItem,
  getAllowedShiftKinds,
  getWeeklyDurationMinutes,
  hasBlockingIssues,
  serializeDraftForSave,
  validateAdjustScheduleDraft,
} from "@/components/features/schedule-adjustment/adjust-schedule-utils";
import type { StaffScheduleItem } from "./staff-schedule-types";

import {
  ScheduleSetupRoster,
  initialRosterFilter,
  type RosterFilter,
} from "./schedule-setup-roster";

type IndividualScheduleEditorProps = {
  items: StaffScheduleItem[];
  branchId: string;
  branchName: string;
  onDataRefresh?: () => void;
};

type Feedback = { tone: "success" | "error"; message: string } | null;

function stringifyDraft(draft: AdjustScheduleDraft): string {
  return JSON.stringify({
    ...draft,
    days: draft.days.map((day) => ({
      ...day,
      windows: day.windows.map((window) => ({
        shiftKind: window.shiftKind,
        startTime: window.startTime,
        endTime: window.endTime,
        endsNextDay: window.endsNextDay,
        order: window.order,
      })),
    })),
  });
}

function initials(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

function roleLabel(staffType: string | null | undefined): string {
  if (!staffType) return "Staff";
  if (staffType === "csr") return "CRM / Front Desk";
  return staffType
    .split("_")
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function formatDateLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value.includes("T") ? value : `${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-PH", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function getLastUpdatedLabel(item: StaffScheduleItem): string | null {
  const timestamps = item.schedules
    .map((schedule) => schedule.created_at)
    .filter((value): value is string => Boolean(value))
    .sort();
  return formatDateLabel(timestamps.at(-1));
}

function getStatusLabel(params: {
  item: StaffScheduleItem;
  issues: ScheduleValidationIssue[];
}): string {
  if (params.issues.some((issue) => issue.level === "error")) return "Schedule Needs Review";
  if (params.item.schedules.length === 0) return "No Schedule Configured";
  return "Custom Schedule";
}

function getWorkingDays(draft: AdjustScheduleDraft): number {
  return draft.days.filter((day) => day.mode === "working" && day.windows.length > 0).length;
}

function Header({
  item,
  branchName,
  dirty,
  saving,
  hasErrors,
  onReset,
  onSave,
}: {
  item: StaffScheduleItem;
  branchName: string;
  dirty: boolean;
  saving: boolean;
  hasErrors: boolean;
  onReset: () => void;
  onSave: () => void;
}) {
  const name = getStaffAdminName(item.staff);

  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white p-3 shadow-sm">
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-emerald-900 text-sm font-bold text-white">
          {initials(name)}
        </span>
        <div className="min-w-0">
          <h2 className="break-words text-sm font-bold text-stone-900">{name}</h2>
          <p className="text-xs text-stone-500">
            {roleLabel(item.staff.staff_type)} - {branchName}
          </p>
          {dirty && <p className="text-[11px] text-amber-700">Unsaved changes</p>}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" disabled={!dirty || saving} onClick={onReset}>
          <RotateCcw className="size-3.5" />
          Reset
        </Button>

        <Button
          type="button"
          className="bg-emerald-800 text-white hover:bg-emerald-900"
          disabled={!dirty || saving || hasErrors}
          onClick={onSave}
        >
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          Save
        </Button>
      </div>
    </section>
  );
}

function EditorForm({
  item,
  items,
  selectedStaffId,
  branchId,
  branchName,
  onSelectStaff,
  onDataRefresh,
  rosterFilter,
  onRosterFilterChange,
}: {
  item: StaffScheduleItem;
  items: StaffScheduleItem[];
  selectedStaffId: string;
  branchId: string;
  branchName: string;
  onSelectStaff: (staffId: string) => void;
  onDataRefresh?: () => void;
  rosterFilter: RosterFilter;
  onRosterFilterChange: (filter: RosterFilter) => void;
}) {
  const [draft, setDraft] = useState<AdjustScheduleDraft>(() =>
    createDraftFromScheduleItem({ item, branchId })
  );
  const [baselineDraft, setBaselineDraft] = useState<AdjustScheduleDraft>(() =>
    cloneDraft(createDraftFromScheduleItem({ item, branchId }))
  );
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pendingStaffId, setPendingStaffId] = useState<string | null>(null);
  const [isSaving, startSaving] = useTransition();

  const allowedShiftKinds = useMemo(() => getAllowedShiftKinds(item.staff), [item.staff]);
  const issues = useMemo(
    () => validateAdjustScheduleDraft({ draft, allowedShiftKinds }),
    [allowedShiftKinds, draft]
  );
  const dirty = stringifyDraft(draft) !== stringifyDraft(baselineDraft);
  const hasErrors = hasBlockingIssues(issues);
  const weeklyMinutes = getWeeklyDurationMinutes(draft);
  const workingDays = getWorkingDays(draft);
  const statusLabel = getStatusLabel({ item, issues });
  const validationLabel = hasErrors ? "Needs Review" : "Valid";
  const lastUpdatedLabel = getLastUpdatedLabel(item);

  const resetDraft = useCallback(() => {
    setDraft(cloneDraft(baselineDraft));
    setFeedback(null);
  }, [baselineDraft]);

  const reviewIssues = useCallback(() => {
    const firstIssue = issues.find((issue) => issue.level === "error") ?? issues[0];
    if (firstIssue) {
      setFeedback({
        tone: firstIssue.level === "error" ? "error" : "success",
        message: firstIssue.message,
      });
    } else {
      setFeedback({ tone: "success", message: "No validation issues found." });
    }
  }, [issues]);

  const save = useCallback(() => {
    if (!dirty || hasErrors || isSaving) return;
    startSaving(async () => {
      const result = await updateCrmStaffWeeklyWindowScheduleAction(serializeDraftForSave(draft));
      if (!result.ok) {
        setFeedback({ tone: "error", message: result.error });
        return;
      }

      const savedDraft = cloneDraft(draft);
      setBaselineDraft(savedDraft);
      setFeedback({
        tone: "success",
        message:
          result.attendanceRecovery?.message ??
          "Schedule updated successfully.",
      });
      onDataRefresh?.();
    });
  }, [dirty, draft, hasErrors, isSaving, onDataRefresh]);

  return (
    <div
      data-cradle-setup-grid
      className="grid min-w-0 items-start gap-3 lg:grid-cols-[240px_minmax(0,1fr)] min-[1100px]:grid-cols-[minmax(240px,0.95fr)_minmax(0,1.9fr)_minmax(215px,0.85fr)]"
    >
      <aside data-cradle-setup-roster className="min-w-0">
        <ScheduleSetupRoster
          items={items}
          branchId={branchId}
          selectedStaffId={selectedStaffId}
          filter={rosterFilter}
          onFilterChange={onRosterFilterChange}
          disabled={isSaving}
          onSelect={(staffId) => {
            if (staffId === selectedStaffId || isSaving) return;
            if (dirty) {
              setPendingStaffId(staffId);
              return;
            }
            onSelectStaff(staffId);
          }}
        />
      </aside>

      <main data-cradle-setup-editor className="min-w-0 space-y-3">
        <Header
          item={item}
          branchName={branchName}
          dirty={dirty}
          saving={isSaving}
          hasErrors={hasErrors}
          onReset={resetDraft}
          onSave={save}
        />

        {feedback && (
          <div
            role="status"
            className={`rounded-lg border p-3 text-xs ${
              feedback.tone === "success"
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-red-200 bg-red-50 text-red-800"
            }`}
          >
            {feedback.message}
          </div>
        )}

        <fieldset disabled={isSaving} className="min-w-0 border-0 p-0">
          <WeeklyScheduleEditor
            layout="stacked"
            draft={draft}
            allowedShiftKinds={allowedShiftKinds}
            issues={issues}
            onDraftChange={(nextDraft) => {
              if (isSaving) return;
              setFeedback(null);
              setDraft(nextDraft);
            }}
            onResetDraft={() => {
              if (!isSaving) resetDraft();
            }}
            onReviewIssues={reviewIssues}
          />
        </fieldset>
      </main>

      <aside
        data-cradle-setup-rail
        className="grid min-w-0 gap-3 lg:col-span-2 min-[1100px]:col-span-1"
      >
        <section className="rounded-xl border border-stone-200 bg-white p-3 shadow-sm">
          <h3 className="text-sm font-bold text-stone-900">Schedule Status</h3>

          <dl className="mt-3 space-y-3 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-stone-500">State</dt>
              <dd className="text-right font-semibold">{dirty ? "Unsaved draft" : statusLabel}</dd>
            </div>

            <div className="flex justify-between gap-2">
              <dt className="text-stone-500">Validation</dt>
              <dd
                className={
                  hasErrors ? "font-semibold text-red-700" : "font-semibold text-emerald-700"
                }
              >
                {validationLabel}
              </dd>
            </div>

            <div className="flex justify-between gap-2">
              <dt className="text-stone-500">Working days</dt>
              <dd className="font-semibold">{workingDays}</dd>
            </div>

            <div className="flex justify-between gap-2">
              <dt className="text-stone-500">Latest record</dt>
              <dd className="text-right font-medium">{lastUpdatedLabel ?? "Not saved yet"}</dd>
            </div>
          </dl>
        </section>

        <EffectiveSchedulePreview
          draft={draft}
          effectiveLabel={dirty ? "Unsaved weekly draft" : "Current weekly pattern"}
        />

        <ScheduleImpactSummary dirty={dirty} issues={issues} />

        <details className="rounded-xl border border-stone-200 bg-white p-3">
          <summary className="cursor-pointer text-xs font-semibold">Staff shift profile</summary>

          <div className="mt-3">
            <StaffShiftProfileCard
              item={item}
              allowedShiftKinds={allowedShiftKinds}
              weeklyMinutes={weeklyMinutes}
              workingDays={workingDays}
              issues={issues}
            />
          </div>
        </details>
      </aside>

      <Dialog
        open={Boolean(pendingStaffId)}
        onOpenChange={(open) => {
          if (!open) setPendingStaffId(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Discard unsaved schedule changes?</DialogTitle>
            <DialogDescription>
              You have unsaved edits for {getStaffAdminName(item.staff)}. Switching staff will
              discard your current draft.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingStaffId(null)}>
              Keep Editing
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                const nextId = pendingStaffId;
                setPendingStaffId(null);
                if (nextId) onSelectStaff(nextId);
              }}
            >
              Discard &amp; Switch
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function IndividualScheduleEditor({
  items,
  branchId,
  branchName,
  onDataRefresh,
}: IndividualScheduleEditorProps) {
  const activeItems = useMemo(() => items.filter((item) => item.staff.is_active), [items]);
  const selectableItems = activeItems.length > 0 ? activeItems : items;
  const [selectedStaffId, setSelectedStaffId] = useState(() => selectableItems[0]?.staff.id ?? "");
  const [rosterFilter, setRosterFilter] = useState<RosterFilter>(initialRosterFilter);

  const selectedItem =
    selectableItems.find((item) => item.staff.id === selectedStaffId) ?? selectableItems[0] ?? null;

  if (!selectedItem) {
    return (
      <section className="rounded-lg border border-[#e3dccf] bg-white p-8 text-center text-sm font-semibold text-[#615c52]">
        No staff are available for individual schedule editing.
      </section>
    );
  }

  return (
    <EditorForm
      key={`${branchId}:${selectedItem.staff.id}`}
      item={selectedItem}
      items={selectableItems}
      selectedStaffId={selectedItem.staff.id}
      branchId={branchId}
      branchName={branchName}
      onSelectStaff={setSelectedStaffId}
      onDataRefresh={onDataRefresh}
      rosterFilter={rosterFilter}
      onRosterFilterChange={setRosterFilter}
    />
  );
}
