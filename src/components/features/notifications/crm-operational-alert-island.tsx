"use client";

import {
  isValidElement,
  useCallback,
  useEffect,
  useState,
  useTransition,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Activity,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Minus,
  Truck,
  X,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { assignBookingDriverAction } from "@/lib/actions/driver-actions";
import { CradleFlowFinancialEntry } from "@/components/features/crm/today/cradle-flow-financial-entry";
import { useRegisterOperationalAlerts } from "@/components/features/optimization/floating-operations-assistant";

type Presentation = {
  signature: string;
  open: boolean;
  selected: number;
};

type QuickActionState =
  | { kind: "driver"; bookingId: string; branchId?: string; summary: string }
  | { kind: "payment"; bookingId: string; branchId?: string; summary: string }
  | null;

type BranchDriverOption = {
  id: string;
  label: string;
};

function severityOf(event: unknown): string {
  if (
    typeof event === "object" &&
    event !== null &&
    "severity" in event &&
    typeof event.severity === "string"
  ) {
    return event.severity.toLowerCase();
  }

  return "unknown";
}

function extractEventMeta(event: unknown): {
  title: string;
  body: string;
  entityId: string | null;
  branchId: string | undefined;
} {
  if (typeof event !== "object" || event === null) {
    return { title: "", body: "", entityId: null, branchId: undefined };
  }
  const rec = event as Record<string, unknown>;
  const normalize12h = (s: string) => s.replace(/\b([01]?\d|2[0-3]):([0-5]\d)(?!:[0-5]\d|\s*(?:AM|PM|am|pm)\b)/g, (_m, h: string, m: string) => { const hr = Number(h); return `${hr % 12 || 12}:${m} ${hr >= 12 ? "PM" : "AM"}`; });
  const title = normalize12h(typeof rec.title === "string" ? rec.title : "");
  const body =
    typeof rec.body === "string"
      ? rec.body
      : typeof rec.explanation === "string"
        ? rec.explanation
        : "";
  const entityId = typeof rec.entityId === "string" ? rec.entityId : null;
  const branchId = typeof rec.branchId === "string" ? rec.branchId : undefined;
  return { title, body, entityId, branchId };
}

function PaymentIslandAction({ action, onClose, onCompleted }: {
  action: Extract<QuickActionState, { kind: "payment" }>;
  onClose: () => void;
  onCompleted: () => void;
}) {
  const router = useRouter();
  const [target, setTarget] = useState<{ id: string; branchId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const supabase = createClient();
    void (async () => {
      try {
        const { data, error } = await supabase.from("bookings")
          .select("id, order_id, branch_id").eq("id", action.bookingId).maybeSingle();
        if (!active) return;
        if (error || !data || (action.branchId && data.branch_id !== action.branchId)) {
          setError("Booking unavailable. Open Cash Flow to review the payment.");
          return;
        }
        setTarget({ id: data.order_id ?? data.id, branchId: data.branch_id });
      } catch {
        if (active) setError("Could not load the booking. Open Cash Flow to review the payment.");
      }
    })();
    return () => { active = false; };
  }, [action.bookingId, action.branchId]);
  if (target) return (
    <CradleFlowFinancialEntry
      request={{ mode: "customer_payment", orderId: target.id, branchId: target.branchId, allowLegacyCheckout: true }}
      onClose={onClose}
      onSuccess={onCompleted}
      onLegacyCheckout={() => { onClose(); router.push(`/crm/bookings?bookingId=${encodeURIComponent(action.bookingId)}`); }}
    />
  );
  return (
    <div role="dialog" aria-modal="true" aria-label="Payment review" style={{ position: "fixed", inset: 0, zIndex: 80, display: "grid", placeItems: "center", background: "rgba(15,28,22,.45)", pointerEvents: "auto" }}>
      <div style={{ background: "white", padding: 20, borderRadius: 16, maxWidth: 360 }}>
        <p>{error ?? "Loading authorized payment workflow..."}</p>
        {error && <button type="button" onClick={() => { onClose(); router.push("/crm/cash-flow?entry=payment"); }}>Open Cash Flow</button>}
        <button type="button" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

function QuickIslandActionModal({
  action,
  onClose,
  onCompleted,
}: {
  action: QuickActionState;
  onClose: () => void;
  onCompleted: () => void;
}) {
  const [drivers, setDrivers] = useState<BranchDriverOption[]>([]);
  const [selectedDriverId, setSelectedDriverId] = useState<string>("");
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    if (!action || action.kind !== "driver") return;
    let cancelled = false;
    const supabase = createClient();
    void (async () => {
      let query = supabase
        .from("staff")
        .select("id, full_name, nickname, staff_type, system_role, is_active")
        .eq("is_active", true)
        .or("system_role.eq.driver,staff_type.eq.driver")
        .order("full_name", { ascending: true })
        .limit(40);
      if (action.branchId) {
        query = query.eq("branch_id", action.branchId);
      }
      const { data } = await query;
      if (cancelled) return;
      const list = (data ?? []).map((s) => ({
        id: s.id,
        label: s.nickname ? `${s.nickname} (${s.full_name})` : s.full_name,
      }));
      setDrivers(list);
      const recMatch = action.summary.match(/assign driver\s+([a-z0-9_-]{1,24})/i);
      const recCode = recMatch?.[1]?.toLowerCase();
      const recommended = recCode
        ? list.find((d) => d.label.toLowerCase().startsWith(recCode) || d.label.toLowerCase().includes(`(${recCode}`))
        : undefined;
      if (recommended) {
        setSelectedDriverId(recommended.id);
      } else if (list[0]) {
        setSelectedDriverId(list[0].id);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [action]);

  if (!action) return null;
  if (action.kind === "payment") return <PaymentIslandAction key={`${action.bookingId}:${action.branchId ?? ""}`} action={action} onClose={onClose} onCompleted={onCompleted} />;

  function handleSaveDriver() {
    if (!action || action.kind !== "driver") return;
    if (!selectedDriverId) {
      toast.error("Select a driver first.");
      return;
    }
    startTransition(async () => {
      const res = await assignBookingDriverAction({
        bookingId: action.bookingId,
        driverId: selectedDriverId,
      });
      if (res?.success) {
        toast.success("Driver assigned in place.");
        onCompleted();
        onClose();
      } else {
        toast.error(res?.error || "Could not assign driver.");
      }
    });
  }


  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Assign driver"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 80,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
        background: "rgba(15, 28, 22, 0.45)",
        pointerEvents: "auto",
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 420,
          borderRadius: 18,
          background: "#fff",
          border: "1px solid #DCE5DF",
          boxShadow: "0 20px 50px rgba(15, 28, 22, 0.25)",
          overflow: "hidden",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 16px",
            borderBottom: "1px solid #E7ECE8",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Truck size={16} color="#155A33" />
            <strong style={{ fontSize: 14, color: "#1A241E" }}>
              Assign Driver
            </strong>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 28,
              height: 28,
              borderRadius: 8,
              border: "1px solid #E2E8E4",
              background: "#F8FAF9",
              cursor: "pointer",
            }}
          >
            <X size={14} />
          </button>
        </div>

        <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ fontSize: 12, color: "#4C5951", margin: 0 }}>{action.summary}</p>

            <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
              <span style={{ fontWeight: 600, color: "#1A241E" }}>Select Driver</span>
              <select
                value={selectedDriverId}
                onChange={(e) => setSelectedDriverId(e.target.value)}
                style={{
                  height: 38,
                  borderRadius: 10,
                  border: "1px solid #CFD9D2",
                  padding: "0 10px",
                  fontSize: 13,
                  background: "#fff",
                }}
              >
                {drivers.length === 0 ? (
                  <option value="">Loading branch staff/drivers...</option>
                ) : (
                  drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))
                )}
              </select>
            </label>

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: 8,
              marginTop: 4,
            }}
          >
            <button
              type="button"
              onClick={onClose}
              disabled={isPending}
              style={{
                height: 36,
                padding: "0 14px",
                borderRadius: 10,
                border: "1px solid #DCE4DF",
                background: "#fff",
                fontSize: 12,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveDriver}
              disabled={isPending}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                height: 36,
                padding: "0 16px",
                borderRadius: 10,
                border: "none",
                background: "#155A33",
                color: "#fff",
                fontSize: 12,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {isPending ? <Loader2 size={14} className="animate-spin" /> : null}
              <span>Assign driver</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function CrmOperationalAlertIsland({
  events,
  cards,
  fallback,
}: {
  events: readonly unknown[];
  cards: readonly ReactNode[];
  fallback: () => ReactNode;
}) {
  const registerAlerts = useRegisterOperationalAlerts();
  useEffect(() => {
    if (!registerAlerts) return;
    registerAlerts({ events, cards });
    return () => registerAlerts(null);
  }, [registerAlerts, events, cards]);
  if (registerAlerts) return null;
  const entries = cards.map((card, index) => ({
    card,
    key: isValidElement(card) && card.key !== null ? String(card.key) : null,
    severity: severityOf(events[index]),
    originalIndex: index,
  }));

  const valid =
    events.length === cards.length &&
    entries.every((entry) => entry.key !== null) &&
    new Set(entries.map((entry) => entry.key)).size === entries.length;

  const ordered = [...entries].sort(
    (a, b) =>
      Number(b.severity === "critical") - Number(a.severity === "critical") ||
      a.originalIndex - b.originalIndex
  );

  const signature = JSON.stringify(ordered.map((entry) => [entry.key, entry.severity]));

  const count = ordered.length;

  const criticalCount = ordered.filter((entry) => entry.severity === "critical").length;

  const canAutoMinimize =
    valid &&
    count > 0 &&
    ordered.every((entry) => ["info", "warning", "success"].includes(entry.severity));

  const [presentation, setPresentation] = useState<Presentation>({
    signature: "",
    open: true,
    selected: 0,
  });

  const router = useRouter();
  const [hovered, setHovered] = useState(false);
  const [quickAction, setQuickAction] = useState<QuickActionState>(null);
  const [focused, setFocused] = useState(false);

  const sameQueue = presentation.signature === signature;

  const open = sameQueue ? presentation.open : true;

  const selected = sameQueue ? Math.min(presentation.selected, Math.max(count - 1, 0)) : 0;

  const current = ordered[selected];

  const handleDetailCaptureClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      const actionEl = target?.closest?.("a, button") as HTMLElement | null;
      if (!actionEl) return;
      const label = (actionEl.textContent ?? "").trim().toLowerCase();
      const meta = extractEventMeta(current ? events[current.originalIndex] : null);
      const combined = `${meta.title} ${meta.body} ${label}`.toLowerCase();

      if (
        meta.entityId &&
        (label.includes("assign driver") ||
          label.includes("review record") ||
          label.includes("take action")) &&
        (combined.includes("needs a driver") || combined.includes("assign driver"))
      ) {
        event.preventDefault();
        event.stopPropagation();
        setQuickAction({
          kind: "driver",
          bookingId: meta.entityId,
          branchId: meta.branchId,
          summary: meta.body || meta.title,
        });
        return;
      }

      if (
        meta.entityId &&
        (label.includes("record payment") ||
          label.includes("review record") ||
          label.includes("take action")) &&
        (combined.includes("pending payment") ||
          combined.includes("payment overdue") ||
          combined.includes("unpaid"))
      ) {
        event.preventDefault();
        event.stopPropagation();
        setQuickAction({
          kind: "payment",
          bookingId: meta.entityId,
          branchId: meta.branchId,
          summary: meta.body || meta.title,
        });
      }
    },
    [current, events]
  );

  useEffect(() => {
    if (!open || !canAutoMinimize || hovered || focused) {
      return;
    }

    const timeout = window.setTimeout(() => {
      setPresentation({
        signature,
        open: false,
        selected: 0,
      });
    }, 10000);

    return () => window.clearTimeout(timeout);
  }, [signature, open, canAutoMinimize, hovered, focused]);

  function toggle() {
    setPresentation({
      signature,
      open: !open,
      selected,
    });
  }

  function navigate(direction: number) {
    if (!count) return;

    setPresentation({
      signature,
      open: true,
      selected: (selected + direction + count) % count,
    });
  }

  if (!count) return null;

  if (!valid) {
    return (
      <div
        style={{
          pointerEvents: "auto",
          maxHeight: "50dvh",
          overflowY: "auto",
        }}
      >
        {fallback()}
      </div>
    );
  }

  return (
    <section
      data-cradle-island
      aria-label="Active operational alerts"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocused(false);
        }
      }}
    >
      <style>{`
        @keyframes cradle-island-enter {
          from {
            opacity: 0;
            transform: translateY(-110%);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        @keyframes cradle-island-expand {
          from {
            opacity: 0;
            transform: translateY(-8px) scale(.98);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }

        [data-cradle-island] {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 5px;
          width: 100%;
          pointer-events: none;
          animation: cradle-island-enter 320ms
            cubic-bezier(.16,1,.3,1);
        }

        [data-cradle-island-capsule] {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 10px;
          min-height: 36px;
          padding: 7px 16px;
          border: 1px solid rgba(255,255,255,.12);
          border-radius: 999px;
          background: #173f32;
          color: #fff;
          font-size: 12px;
          font-weight: 600;
          box-shadow: 0 6px 20px rgba(16,48,35,.22);
          cursor: pointer;
          pointer-events: auto;
        }

        [data-cradle-island-capsule]:hover {
          background: #20513f;
        }

        [data-cradle-island-dot] {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #e6b85f;
        }

        [data-cradle-island-detail] {
          width: 100%;
          min-width: 0;
          padding: 5px;
          border: 1px solid #e2e4dc;
          border-radius: 20px;
          background: #fff;
          box-shadow:
            0 10px 35px rgba(25,42,31,.16),
            0 2px 6px rgba(25,42,31,.05);
          overflow: hidden;
          pointer-events: auto;
          animation: cradle-island-expand 200ms ease-out;
        }

        [data-cradle-island-card] {
          max-height: min(38dvh, 340px);
          overflow-y: auto;
          overflow-wrap: anywhere;
          scrollbar-width: thin;
          overscroll-behavior: contain;
        }

        [data-cradle-island-card] > * {
          margin: 0 !important;
          border-radius: 15px !important;
          min-width: 0;
        }

        [data-cradle-island-footer] {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-top: 4px;
          padding: 7px 10px 3px;
          color: #667269;
          font-size: 11px;
        }

        [data-cradle-island-nav] {
          display: flex;
          align-items: center;
          gap: 8px;
        }

        [data-cradle-island-button] {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          min-width: 28px;
          min-height: 28px;
          padding: 4px 8px;
          border: 1px solid #e7e9e2;
          border-radius: 8px;
          background: #f7f8f5;
          color: #355344;
          cursor: pointer;
          font-size: 11px;
          font-weight: 600;
        }

        [data-cradle-island-button]:hover {
          background: #eaf1eb;
        }

        [data-cradle-island-button]:disabled {
          opacity: .35;
          cursor: default;
        }

        [data-cradle-island] button:focus-visible {
          outline: 2px solid #16865d;
          outline-offset: 3px;
        }

        @media (prefers-reduced-motion: reduce) {
          [data-cradle-island],
          [data-cradle-island-detail] {
            animation: none;
          }
        }
      `}</style>

      <button
        type="button"
        data-cradle-island-capsule
        aria-expanded={open}
        onClick={toggle}
        style={{
          background: criticalCount ? "#7f2929" : undefined,
        }}
      >
        <Activity size={15} aria-hidden="true" />

        <span>
          {criticalCount
            ? `${criticalCount} critical / ${count} active`
            : `${count} operational ${count === 1 ? "alert" : "alerts"}`}
        </span>

        <span
          data-cradle-island-dot
          aria-hidden="true"
          style={{
            background: criticalCount ? "#ffaaaa" : undefined,
          }}
        />

        {open ? (
          <Minus size={14} aria-hidden="true" />
        ) : (
          <ChevronDown size={14} aria-hidden="true" />
        )}
      </button>

      {open && current && (
        <div data-cradle-island-detail>
          <div
            data-cradle-island-card
            key={current.key}
            onClickCapture={handleDetailCaptureClick}
          >
            {current.card}
          </div>

          <div data-cradle-island-footer>
            <div data-cradle-island-nav>
              <button
                type="button"
                data-cradle-island-button
                aria-label="Previous operational alert"
                disabled={count < 2}
                onClick={() => navigate(-1)}
              >
                <ChevronLeft size={14} />
              </button>

              <span aria-live="polite">
                {selected + 1} of {count}
              </span>

              <button
                type="button"
                data-cradle-island-button
                aria-label="Next operational alert"
                disabled={count < 2}
                onClick={() => navigate(1)}
              >
                <ChevronRight size={14} />
              </button>
            </div>

            <button type="button" data-cradle-island-button onClick={toggle}>
              <Minus size={13} />
              Minimize
            </button>
          </div>
        </div>
      )}

      <QuickIslandActionModal
        action={quickAction}
        onClose={() => setQuickAction(null)}
        onCompleted={() => router.refresh()}
      />
    </section>
  );
}

