"use client";

import { useState } from "react";
import { CheckCircle2, Stethoscope } from "lucide-react";
import { TherapistServiceProgressCard } from "./therapist-service-progress-card";
import type { StaffPortalBooking } from "@/components/features/staff-portal/types";
import {
  StaffEmptyState,
  StaffScreen,
  StaffScreenHeader,
  StaffSegmentedControl,
} from "@/components/features/staff-pwa/native-foundation";
import {
  StaffSnapshotRecorder,
  useStaffSafeMemory,
} from "@/components/features/staff-pwa/safe-memory";

type Tab = "active" | "completed";

export function TherapistServiceProgressPage({
  active,
  completed,
}: {
  active: StaffPortalBooking[];
  completed: StaffPortalBooking[];
}) {
  const memory = useStaffSafeMemory();
  const [tab, setTab] = useState<Tab>(() =>
    memory?.readPreference("progressTab") === "completed" ? "completed" : "active"
  );
  const homeServiceCount = [...active, ...completed].filter(
    (booking) => booking.delivery_type === "home_service"
  ).length;
  const inServiceCount = active.filter(
    (b) => b.booking_progress_status === "session_started"
  ).length;

  return (
    <StaffScreen>
      <StaffSnapshotRecorder
        snapshot={{
          screen: "progress",
          label: "Service Progress",
          counts: [
            { label: "Completed", value: completed.length },
            { label: "Active", value: active.length },
            { label: "Home Service", value: homeServiceCount },
          ],
        }}
      />
      <div className="sp-eyebrow mb-2">Service record</div>
      <StaffScreenHeader
        title="Service Progress"
        subtitle="Every timestamp comes back from the operational server."
      />
      <StaffSegmentedControl
        label="Service progress"
        value={tab}
        onChange={(next) => {
          setTab(next);
          memory?.writePreference("progressTab", next);
        }}
        options={[
          { value: "active", label: `Active${active.length ? ` (${active.length})` : ""}` },
          {
            value: "completed",
            label: `Completed${completed.length ? ` (${completed.length})` : ""}`,
          },
        ]}
      />

      <div className="sp-stat-row mt-5">
        <div className="sp-stat">
          <span className="sp-stat-value">{inServiceCount}</span>
          <span className="sp-stat-label">In service</span>
        </div>
        <div className="sp-stat">
          <span className="sp-stat-value">{completed.length}</span>
          <span className="sp-stat-label">Completed</span>
        </div>
        <div className="sp-stat">
          <span className="sp-stat-value">{homeServiceCount}</span>
          <span className="sp-stat-label">Home service</span>
        </div>
      </div>

      <div className="mt-5 space-y-3">
        {tab === "active" ? (
          active.length ? (
            active.map((booking) => (
              <TherapistServiceProgressCard key={booking.id} booking={booking} showControls />
            ))
          ) : (
            <StaffEmptyState
              icon={<Stethoscope size={22} />}
              title="No active services"
              description="New assignments will appear here after they are confirmed."
            />
          )
        ) : completed.length ? (
          completed.map((booking) => (
            <TherapistServiceProgressCard key={booking.id} booking={booking} showControls={false} />
          ))
        ) : (
          <StaffEmptyState
            icon={<CheckCircle2 size={22} />}
            title="No completed services"
            description="Completed services will collect here with their confirmed timestamps."
          />
        )}
      </div>
    </StaffScreen>
  );
}
