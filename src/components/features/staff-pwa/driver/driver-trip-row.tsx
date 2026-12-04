import { ChevronRight, MapPin } from "lucide-react";
import { StaffStatusChip } from "@/components/features/staff-pwa/native-foundation";
import { formatTime12h } from "@/lib/utils/time-format";
import { getDriverProgressLabel } from "@/lib/staff-pwa/driver-ui-model";
import type { RealDispatchItem } from "@/lib/queries/dispatch-queries";

export function DriverTripRow({
  item,
  showDate = false,
}: {
  item: RealDispatchItem;
  showDate?: boolean;
}) {
  const destination = item.formattedAddress ?? item.area;
  return (
    <a
      href={
        item.dispatchStatus === "completed" || item.dispatchStatus === "cancelled"
          ? `/staff/driver/trips/${item.id}`
          : `/staff/driver/map?bookingId=${encodeURIComponent(item.id)}&launch=native`
      }
      className="sp-list-row focus-visible:outline-2 focus-visible:outline-[#C8A96B]"
    >
      <div className="w-[54px] shrink-0 font-mono text-xs font-bold leading-tight text-[#163A2B]">
        {formatTime12h(item.startTime)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[14px] font-bold text-[#1B2821]">{item.customerName}</span>
          <StaffStatusChip tone={item.dispatchStatus === "completed" ? "green" : "gold"}>
            {getDriverProgressLabel(item)}
          </StaffStatusChip>
        </div>
        <p className="mt-0.5 truncate text-[11px] text-[#6C746D]">
          {showDate ? `${item.bookingDate} · ` : ""}
          {item.serviceName}
        </p>
        {destination ? (
          <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-[#6C746D]">
            <MapPin size={11} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{destination}</span>
          </p>
        ) : null}
      </div>
      <ChevronRight size={16} className="shrink-0 text-[#8B9189]" aria-hidden="true" />
    </a>
  );
}
