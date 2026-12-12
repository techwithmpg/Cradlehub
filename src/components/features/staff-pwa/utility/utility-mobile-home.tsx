import Link from "@/components/features/staff-pwa/camera-boundary-link";
import { ChevronRight, ClipboardList, DoorOpen, QrCode, Sparkles } from "lucide-react";
import { StaffNoticesBellLink } from "@/components/features/staff-portal/staff-notices-bell-link";
import { UserAvatar } from "@/components/shared/user-avatar";
import {
  StaffCard,
  StaffEmptyState,
  StaffFeedback,
  StaffScreen,
  StaffStatTile,
  StaffStatusChip,
} from "@/components/features/staff-pwa/native-foundation";
import { StaffSnapshotRecorder } from "@/components/features/staff-pwa/safe-memory";
import type {
  UtilityRoomTurnoverItem,
  UtilityWorkspaceRuntime,
} from "@/lib/staff-pwa/utility-runtime";

function statusLabel(item: UtilityRoomTurnoverItem) {
  return item.status === "in_progress" ? "In progress" : "Waiting";
}

export function UtilityMobileHome({ runtime }: { runtime: UtilityWorkspaceRuntime }) {
  const name = runtime.staff.nickname?.trim() || runtime.staff.full_name?.trim() || "Utility staff";
  const waiting = runtime.turnoverItems.filter((item) => item.status === "open").length;
  const inProgress = runtime.turnoverItems.length - waiting;
  const recentReady = runtime.recentCompletedItems.length;
  const dateLabel = new Intl.DateTimeFormat("en-PH", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: runtime.attendanceData?.todayState.timezone ?? "Asia/Manila",
  }).format(new Date());

  return (
    <StaffScreen>
      {!runtime.queueError && !runtime.historyError ? (
        <StaffSnapshotRecorder
          snapshot={{
            screen: "utilityHome",
            label: "Utility home",
            counts: [
              { label: "Waiting", value: waiting },
              { label: "In progress", value: inProgress },
              { label: "Recent ready", value: recentReady },
            ],
          }}
        />
      ) : null}
      <header className="sp-topbar -mx-[18px] mb-5 rounded-none border-b border-[#DEDFD5]">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="sp-brand-mark" aria-hidden="true">C</span>
          <div className="min-w-0">
            <div className="font-display text-[17px] leading-none text-[#163A2B]">CradleHub</div>
            <div className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#8F733D]">
              Staff · Utility
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <StaffNoticesBellLink
            staffId={runtime.staff.id}
            workspace="utility"
            href="/staff/utility/notices"
            iconSize={18}
            className="grid size-10 place-items-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B] focus-visible:outline-2 focus-visible:outline-[#c8a96b]"
          />
          <UserAvatar
            name={name}
            imageUrl={runtime.staff.avatar_url}
            size="sm"
            className="size-9 border border-[#DEDFD5]"
            fallbackClassName="bg-[#163A2B] text-xs text-[#EEE3CA]"
          />
        </div>
      </header>

      <section className="mb-5">
        <p className="sp-kicker">{dateLabel}</p>
        <h1 className="font-display mt-1.5 break-words text-[clamp(24px,6.5vw,31px)] font-normal leading-[1.12] tracking-[-0.02em] text-[#163A2B]">
          Good day, {name}.
        </h1>
        <p className="mt-1.5 text-[13px] text-[#6B766E]">Room turnover at your branch</p>
      </section>

      <div className="mt-4 grid grid-cols-3 gap-2">
        <StaffStatTile value={runtime.queueError ? "—" : waiting} label="Waiting" />
        <StaffStatTile value={runtime.queueError ? "—" : inProgress} label="In progress" />
        <StaffStatTile value={runtime.historyError ? "—" : recentReady} label="Recent ready" />
      </div>

      {runtime.historyError ? (
        <StaffFeedback error className="mt-4">
          Recent ready rooms could not be loaded.
        </StaffFeedback>
      ) : null}

      {runtime.queueError ? (
        <StaffFeedback error className="mt-4">
          Room turnover data is unavailable. Refresh when your connection returns.
        </StaffFeedback>
      ) : (
        <>
          <Link
            href="/staff/utility/work"
            className="mt-4 flex min-h-13 items-center justify-center gap-2 rounded-full bg-[#163A2B] px-5 text-sm font-semibold text-[#FFFDF8] focus-visible:outline-2 focus-visible:outline-[#c8a96b]"
          >
            <ClipboardList size={18} aria-hidden="true" />
            View turnover tasks
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
          <div className="mt-6 mb-2.5 flex items-center justify-between gap-3">
            <h2 className="font-display text-[20px] font-normal text-[#163A2B]">Current rooms</h2>
            <Link
              href="/staff/utility/rooms"
              className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-[#8F733D]"
            >
              View rooms <ChevronRight size={15} />
            </Link>
          </div>
          {runtime.turnoverItems.length === 0 ? (
            <StaffEmptyState
              icon={<Sparkles size={20} />}
              title="No rooms waiting"
              description="New turnover tasks appear after an onsite service finishes."
            />
          ) : (
            <StaffCard className="overflow-hidden">
              {runtime.turnoverItems.slice(0, 4).map((item) => (
                <Link
                  key={item.taskId}
                  href={`/staff/utility/work/${item.taskId}`}
                  className="flex min-h-16 items-center gap-3 border-b border-[#DEDFD5]/75 px-4 py-3.5 last:border-0 focus-visible:outline-2 focus-visible:outline-[#c8a96b]"
                >
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#EEE3CA] text-[#8F733D]">
                    <DoorOpen size={19} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-[#163A2B]">{item.roomName}</span>
                    <span className="block truncate text-xs text-[#6B766E]">
                      {item.serviceName}
                    </span>
                  </span>
                  <StaffStatusChip tone={item.status === "open" ? "gold" : "green"}>
                    {statusLabel(item)}
                  </StaffStatusChip>
                </Link>
              ))}
            </StaffCard>
          )}
        </>
      )}

      <StaffCard className="mt-5 flex items-center gap-3 p-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#DFE8DF] text-[#163A2B]">
          <QrCode size={19} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-[#163A2B]">Attendance scan</div>
          <p className="text-xs text-[#6B766E]">
            Use the existing Staff QR scanner for attendance.
          </p>
        </div>
        <Link
          href="/staff/scan"
          className="inline-flex min-h-11 items-center rounded-full border border-[#DEDFD5] px-3.5 text-xs font-semibold text-[#163A2B]"
        >
          Open
        </Link>
      </StaffCard>
    </StaffScreen>
  );
}
