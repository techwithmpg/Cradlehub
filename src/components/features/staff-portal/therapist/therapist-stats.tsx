import Link from "next/link";
import { BarChart3 } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { StaffScreen, StaffScreenHeader } from "@/components/features/staff-pwa/native-foundation";

type TherapistStatsData = {
  total_assigned: number;
  completed: number;
  cancelled: number;
  no_show: number;
  revenue_generated: number;
};

type TherapistStatsProps = {
  stats: TherapistStatsData;
  monthLabel: string;
  prevHref: string;
  nextHref: string;
  isFuture: boolean;
};

type StatRow = { label: string; value: string; sub: string; accent?: boolean };

function StatCard({ label, value, sub, accent = false }: StatRow) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-[17px] border border-[#DEDFD5] bg-[#FFFDF8] px-4 py-3.5">
      <div>
        <div className="text-[13px] font-bold leading-snug text-[#1B2821]">{label}</div>
        <div className="mt-0.5 text-[11px] leading-snug text-[#6C746D]">{sub}</div>
      </div>
      <div
        className={`shrink-0 text-right text-[24px] font-medium tabular-nums ${
          accent ? "text-[#163A2B]" : "text-[#1B2821]"
        }`}
        style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
      >
        {value}
      </div>
    </div>
  );
}

export function TherapistStats({ stats, monthLabel, prevHref, nextHref, isFuture }: TherapistStatsProps) {
  const completionRate =
    stats.total_assigned > 0 ? Math.round((stats.completed / stats.total_assigned) * 100) : 0;
  const hasData = stats.total_assigned > 0;

  const statRows: StatRow[] = [
    { label: "Services Completed", value: String(stats.completed), sub: "This month", accent: true },
    {
      label: "Revenue Generated",
      value: formatCurrency(stats.revenue_generated),
      sub: "From completed sessions",
      accent: true,
    },
    { label: "Total Assigned", value: String(stats.total_assigned), sub: "Bookings" },
    {
      label: "Completion Rate",
      value: `${completionRate}%`,
      sub: "Completed / Assigned",
      accent: completionRate >= 80,
    },
    { label: "Cancellations", value: String(stats.cancelled), sub: "Cancelled bookings" },
    { label: "No Shows", value: String(stats.no_show), sub: "No show bookings" },
  ];

  return (
    <StaffScreen>
      <div className="sp-eyebrow mb-2">Performance</div>
      <StaffScreenHeader title="My Stats" subtitle={monthLabel} />

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <Link
            href={prevHref}
            className="inline-flex min-h-[40px] items-center rounded-[12px] border border-[#CBD2C7] bg-[#FFFDF8] px-3.5 text-xs font-bold text-[#163A2B] transition active:scale-95"
          >
            ← Prev
          </Link>
          <span className="flex-1 text-center text-xs font-bold text-[#1B2821]">{monthLabel}</span>
          {!isFuture ? (
            <Link
              href={nextHref}
              className="inline-flex min-h-[40px] items-center rounded-[12px] border border-[#CBD2C7] bg-[#FFFDF8] px-3.5 text-xs font-bold text-[#163A2B] transition active:scale-95"
            >
              Next →
            </Link>
          ) : (
            <div className="min-w-[68px]" />
          )}
        </div>

        {hasData ? (
          <div className="flex flex-col gap-2.5">
            {statRows.map((row) => (
              <StatCard key={row.label} {...row} />
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-center rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8]/70 px-6 py-11 text-center">
            <div className="mb-4 grid h-[54px] w-[54px] place-items-center rounded-full bg-[#E9EDE4] text-[#163A2B]">
              <BarChart3 size={24} aria-hidden="true" />
            </div>
            <h3
              className="mb-1.5 text-[22px] font-medium text-[#163A2B]"
              style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
            >
              No completed services yet
            </h3>
            <p className="max-w-[260px] text-xs leading-relaxed text-[#6C746D]">
              Your stats will appear after your assigned services are completed.
            </p>
          </div>
        )}
      </div>
    </StaffScreen>
  );
}
