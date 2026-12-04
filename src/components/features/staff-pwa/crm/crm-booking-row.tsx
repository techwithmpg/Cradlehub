import { CalendarDays } from "lucide-react";
import { StaffStatusChip } from "@/components/features/staff-pwa/native-foundation";
import { crmBookingStatusLabel, type CrmMobileBooking } from "@/lib/staff-pwa/crm-model";

export function CrmBookingRow({
  booking,
  showDate = false,
}: {
  booking: CrmMobileBooking;
  showDate?: boolean;
}) {
  const status = crmBookingStatusLabel(booking);
  return (
    <div className="flex min-h-20 min-w-0 items-center gap-3 border-b border-[#DEDFD5]/75 px-4 py-3.5 last:border-0">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#EEE3CA] text-[#8F733D]">
        <CalendarDays size={18} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-[#163A2B]">
          {booking.customerName}
        </span>
        <span className="mt-0.5 block truncate text-xs text-[#6B766E]">{booking.serviceName}</span>
        <span className="mt-1 block font-mono text-[11px] text-[#6B766E]">
          {showDate ? `${booking.date} · ` : ""}
          {booking.time.slice(0, 5)} ·{" "}
          {booking.deliveryType === "home_service"
            ? "Home Service"
            : booking.deliveryType === "in_spa"
              ? "In spa"
              : "Service"}
        </span>
      </span>
      <StaffStatusChip tone={status === "Needs review" ? "gold" : "green"}>
        {status}
      </StaffStatusChip>
    </div>
  );
}
