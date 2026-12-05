"use client";

import { useState } from "react";
import Link from "next/link";
import { PaymentActionMenu } from "@/components/features/dashboard/payment-action-menu";
import { isCrmPendingBookingStatus } from "@/lib/bookings/crm-booking-status";

type BookingCardData = {
  id: string;
  order_id?: string | null;
  start_time: string;
  end_time: string;
  status: string;
  type: string;
  travel_buffer_mins: number | null;
  payment_status?: string;
  payment_method?: string;
  amount_paid?: number;
  price_paid?: number;
  customer_name: string | null;
  service_name: string | null;
  service_duration: number | null;
  staff_name: string | null;
  resource_name: string | null;
  // Home service location fields (from metadata)
  hs_zone?: string | null;
  hs_address?: string | null;
  hs_city?: string | null;
  hs_map_url?: string | null;
  dispatch_warning?: string | null;
  needs_location_review?: boolean;
  needs_staff_schedule_review?: boolean;
  staff_schedule_exception_label?: string | null;
  staff_schedule_exception_reason?: string | null;
};

type PaymentAction = (input: unknown) => Promise<{ success: boolean; error?: string }>;

type FilterTab = "pending" | "active" | "confirmed" | "in_progress" | "completed" | "cancelled";

const TAB_LABELS: Record<FilterTab, string> = {
  pending: "Pending",
  active: "Active",
  confirmed: "Confirmed",
  in_progress: "In Progress",
  completed: "Completed",
  cancelled: "Cancelled/No-show",
};

const ZONE_LABELS: Record<string, string> = {
  central_bacolod:       "Central Bacolod",
  north_bacolod_talisay: "North / Talisay",
  south_bacolod_alijis:  "South / Alijis",
  east_bacolod:          "East Bacolod",
  outside_bacolod:       "Outside Bacolod",
  unknown:               "Zone unconfirmed",
};

const PAYMENT_STATUS_COLORS: Record<string, { bg: string; color: string }> = {
  paid:       { bg: "#ECFDF5", color: "#065F46" },
  unpaid:     { bg: "#FEF2F2", color: "#991B1B" },
  pending:    { bg: "#FFF7ED", color: "#92400E" },
  waived:     { bg: "#F0FDF4", color: "#166534" },
  pay_on_site:{ bg: "var(--cs-surface-warm)", color: "var(--cs-text-muted)" },
};

function formatTime(t: string): string {
  const [h, m] = t.split(":").map(Number);
  const hr = h ?? 0;
  const ampm = hr >= 12 ? "PM" : "AM";
  const display = hr % 12 === 0 ? 12 : hr % 12;
  return `${display}:${String(m ?? 0).padStart(2, "0")}${ampm}`;
}

function PaymentBadge({ status, amount }: { status?: string; method?: string; amount?: number }) {
  if (!status) return null;
  const isPaid = status === "paid";
  const style = PAYMENT_STATUS_COLORS[status] ?? PAYMENT_STATUS_COLORS["pending"]!;

  return (
    <span
      style={{
        fontSize: "0.625rem",
        fontWeight: 700,
        padding: "2px 5px",
        borderRadius: 3,
        textTransform: "uppercase",
        letterSpacing: "0.04em",
        ...style,
      }}
    >
      {isPaid && amount ? `₱${amount.toLocaleString()}` : status.replace(/_/g, " ")}
    </span>
  );
}

function BookingCard({ booking, isNext, paymentAction }: { booking: BookingCardData; isNext: boolean; paymentAction?: PaymentAction }) {
  const payStatus = booking.payment_status ?? "pay_on_site";
  const isHomeService = booking.type === "home_service";
  const hasHsFooter = isHomeService && (booking.hs_zone || booking.hs_address);

  return (
    <Link
      href={`/crm/bookings?bookingId=${booking.id}`}
      className="cs-card"
      style={{
        padding: hasHsFooter ? "0.75rem 1rem 1.75rem" : "0.75rem 1rem",
        display: "flex",
        alignItems: "center",
        gap: "0.875rem",
        textDecoration: "none",
        color: "inherit",
        borderLeft: isNext ? "3px solid var(--cs-sand)" : "3px solid transparent",
        position: "relative",
      }}
    >
      <div style={{ minWidth: 56, textAlign: "center", flexShrink: 0 }}>
        <div
          style={{
            fontSize: "0.9375rem",
            fontWeight: 700,
            color: "var(--cs-text)",
            lineHeight: 1,
          }}
        >
          {formatTime(booking.start_time)}
        </div>
        <div style={{ fontSize: "0.6875rem", color: "var(--cs-text-muted)" }}>
          {booking.type === "home_service" && booking.travel_buffer_mins
            ? `+${booking.travel_buffer_mins}m`
            : `${booking.service_duration ?? "—"}m`}
        </div>
      </div>

      <div
        style={{
          width: 3,
          alignSelf: "stretch",
          borderRadius: 2,
          backgroundColor:
            booking.status === "in_progress"
              ? "var(--cs-sand)"
              : booking.status === "completed"
              ? "var(--cs-success)"
              : "var(--cs-border)",
        }}
      />

      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: "0.875rem",
            fontWeight: 500,
            color: "var(--cs-text)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            marginBottom: 2,
          }}
        >
          {booking.customer_name ?? "—"}
        </div>
        <div
          style={{
            fontSize: "0.8125rem",
            color: "var(--cs-text-muted)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {booking.service_name ?? "Service"}
          {booking.staff_name && <span style={{ marginLeft: 6 }}>· {booking.staff_name}</span>}
          {booking.resource_name && (
            <span style={{ marginLeft: 6, color: "var(--cs-sand)", fontWeight: 500 }}>
              · {booking.resource_name}
            </span>
          )}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, flexShrink: 0 }}>
        <div style={{ display: "flex", gap: 4 }}>
          <span
            style={{
              fontSize: "0.625rem",
              fontWeight: 700,
              padding: "2px 5px",
              borderRadius: 3,
              textTransform: "uppercase",
              letterSpacing: "0.04em",
              backgroundColor: booking.type === "home_service" ? "#FFF7ED" : "var(--cs-sand-mist)",
              color: booking.type === "home_service" ? "#92400E" : "var(--cs-sand)",
            }}
          >
            {booking.type === "home_service" ? "Home" : booking.type === "walk_in" ? "Walk-in" : "Online"}
          </span>
          <span
            style={{
              fontSize: "0.625rem",
              fontWeight: 700,
              padding: "2px 5px",
              borderRadius: 3,
              textTransform: "uppercase",
              letterSpacing: "0.04em",
              backgroundColor:
                booking.status === "completed" ? "#ECFDF5"
                : booking.status === "in_progress" ? "#FFF7ED"
                : booking.status === "confirmed" ? "var(--cs-sand-mist)"
                : isCrmPendingBookingStatus(booking.status) ? "#FFF7ED"
                : "#FEF2F2",
              color:
                booking.status === "completed" ? "#065F46"
                : booking.status === "in_progress" ? "#92400E"
                : booking.status === "confirmed" ? "var(--cs-sand)"
                : isCrmPendingBookingStatus(booking.status) ? "#92400E"
                : "#991B1B",
            }}
          >
            {booking.status.replace(/_/g, " ")}
          </span>
        </div>
        <PaymentBadge
          status={payStatus}
          method={booking.payment_method}
          amount={booking.amount_paid}
        />
        {paymentAction && (
          <div onClick={(e) => e.stopPropagation()}>
            <PaymentActionMenu
              bookingId={booking.id}
              orderId={booking.order_id}
              paymentStatus={booking.payment_status ?? "unpaid"}
              paymentMethod={booking.payment_method ?? "pay_on_site"}
              amountPaid={booking.amount_paid ?? 0}
              pricePaid={booking.price_paid ?? 0}
              paymentAction={paymentAction}
              triggerLabel="Pay"
              triggerVariant="default"
            />
          </div>
        )}
        {booking.needs_location_review && (
          <span
            style={{
              fontSize: "0.5625rem",
              fontWeight: 700,
              padding: "2px 5px",
              borderRadius: 3,
              textTransform: "uppercase",
              letterSpacing: "0.04em",
              backgroundColor: "#FEF2F2",
              color: "#991B1B",
            }}
          >
            Review Location
          </span>
        )}
        {booking.needs_staff_schedule_review && (
          <span
            style={{
              fontSize: "0.5625rem",
              fontWeight: 700,
              padding: "2px 5px",
              borderRadius: 3,
              textTransform: "uppercase",
              letterSpacing: "0.04em",
              backgroundColor: "#FFF7ED",
              color: "#92400E",
            }}
          >
            Staff review
          </span>
        )}
      </div>

      {/* Home service location row */}
      {hasHsFooter && (
        <div
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            borderTop: "1px solid var(--cs-border)",
            padding: "4px 1rem 6px",
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontSize: "0.6875rem",
            color: "var(--cs-text-muted)",
          }}
        >
          <span style={{ color: "#92400E", fontWeight: 600 }}>
            {ZONE_LABELS[booking.hs_zone ?? "unknown"] ?? booking.hs_zone ?? "Zone unknown"}
          </span>
          {booking.hs_address && (
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              · {booking.hs_address}{booking.hs_city ? `, ${booking.hs_city}` : ""}
            </span>
          )}
          {booking.hs_map_url && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                window.open(booking.hs_map_url!, "_blank", "noopener,noreferrer");
              }}
              style={{
                marginLeft: "auto",
                color: "var(--cs-sand)",
                fontWeight: 600,
                flexShrink: 0,
                background: "none",
                border: "none",
                padding: 0,
                cursor: "pointer",
                font: "inherit",
                fontSize: "0.6875rem",
              }}
            >
              Map ↗
            </button>
          )}
        </div>
      )}
    </Link>
  );
}

export function CrmBookingQueuePanel({
  bookings,
  nextApptId,
  paymentAction,
}: {
  bookings: BookingCardData[];
  nextApptId?: string;
  paymentAction?: PaymentAction;
}) {
  const [activeTab, setActiveTab] = useState<FilterTab>(() =>
    bookings.some((b) => isCrmPendingBookingStatus(b.status)) ? "pending" : "active"
  );

  const filtered = bookings.filter((b) => {
    if (activeTab === "pending") return isCrmPendingBookingStatus(b.status);
    if (activeTab === "active") return b.status === "confirmed" || b.status === "in_progress";
    if (activeTab === "confirmed") return b.status === "confirmed";
    if (activeTab === "in_progress") return b.status === "in_progress";
    if (activeTab === "completed") return b.status === "completed";
    if (activeTab === "cancelled") return b.status === "cancelled" || b.status === "no_show";
    return true;
  });

  const tabCounts: Record<FilterTab, number> = {
    pending: bookings.filter((b) => isCrmPendingBookingStatus(b.status)).length,
    active: bookings.filter((b) => b.status === "confirmed" || b.status === "in_progress").length,
    confirmed: bookings.filter((b) => b.status === "confirmed").length,
    in_progress: bookings.filter((b) => b.status === "in_progress").length,
    completed: bookings.filter((b) => b.status === "completed").length,
    cancelled: bookings.filter((b) => b.status === "cancelled" || b.status === "no_show").length,
  };

  const tabs: FilterTab[] = ["pending", "active", "confirmed", "in_progress", "completed", "cancelled"];

  return (
    <div>
      {/* Tab bar */}
      <div
        style={{
          display: "flex",
          gap: 2,
          marginBottom: "0.875rem",
          flexWrap: "wrap",
        }}
      >
        {tabs.map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            style={{
              padding: "4px 10px",
              borderRadius: 20,
              border: "1px solid",
              fontSize: "0.75rem",
              fontWeight: 600,
              cursor: "pointer",
              transition: "all 0.15s",
              borderColor: activeTab === tab ? "var(--cs-sand)" : "var(--cs-border)",
              backgroundColor: activeTab === tab ? "var(--cs-sand-mist)" : "transparent",
              color: activeTab === tab ? "var(--cs-sand)" : "var(--cs-text-muted)",
            }}
          >
            {TAB_LABELS[tab]}
            {tabCounts[tab] > 0 && (
              <span
                style={{
                  marginLeft: 5,
                  fontSize: "0.6875rem",
                  fontWeight: 700,
                  opacity: 0.75,
                }}
              >
                {tabCounts[tab]}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* List */}
      {filtered.length === 0 ? (
        <div
          style={{
            padding: "2rem",
            textAlign: "center",
            color: "var(--cs-text-muted)",
            fontSize: "0.875rem",
            backgroundColor: "var(--cs-surface)",
            border: "1px solid var(--cs-border)",
            borderRadius: 10,
          }}
        >
          {activeTab === "active"
            ? "No active bookings right now. Use New Walk-in, New Home Service, or Online Requests to begin today's front-desk flow."
            : activeTab === "pending"
            ? "No incoming pending bookings right now."
            : `No ${TAB_LABELS[activeTab].toLowerCase()} bookings today.`}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
          {filtered.map((booking) => (
            <BookingCard
              key={booking.id}
              booking={booking}
              isNext={booking.id === nextApptId}
              paymentAction={paymentAction}
            />
          ))}
        </div>
      )}
    </div>
  );
}
