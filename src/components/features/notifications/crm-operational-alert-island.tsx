"use client";

import { isValidElement, useEffect, useState, type ReactNode } from "react";

import { Activity, ChevronDown, ChevronLeft, ChevronRight, Minus } from "lucide-react";

type Presentation = {
  signature: string;
  open: boolean;
  selected: number;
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

export function CrmOperationalAlertIsland({
  events,
  cards,
  fallback,
}: {
  events: readonly unknown[];
  cards: readonly ReactNode[];
  fallback: () => ReactNode;
}) {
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

  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);

  const sameQueue = presentation.signature === signature;

  const open = sameQueue ? presentation.open : true;

  const selected = sameQueue ? Math.min(presentation.selected, Math.max(count - 1, 0)) : 0;

  const current = ordered[selected];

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

  // Preserve the original presentation if the incoming
  // alert cards do not provide reliable unique identities.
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
          <div data-cradle-island-card key={current.key}>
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
    </section>
  );
}
