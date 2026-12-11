"use client";

import { useSyncExternalStore, type ReactNode, type CSSProperties } from "react";

import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";

const desktopQuery = "(min-width: 768px)";

function getDock() {
  if (!window.matchMedia(desktopQuery).matches) {
    return null;
  }

  return document.getElementById("crm-alert-dock");
}

function subscribe(onChange: () => void) {
  const media = window.matchMedia(desktopQuery);

  let previousDock = getDock();
  let observer: MutationObserver | null = null;

  function checkDock() {
    const nextDock = getDock();

    if (nextDock !== previousDock) {
      previousDock = nextDock;
      onChange();
    }

    // Stop observing document.body once the permanent header dock is attached.
    if (nextDock && observer) {
      observer.disconnect();
      observer = null;
    }
  }

  media.addEventListener("change", checkDock);

  if (!previousDock) {
    observer = new MutationObserver(checkDock);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  return () => {
    media.removeEventListener("change", checkDock);
    observer?.disconnect();
  };
}

const clientSnapshot = () => true;
const serverSnapshot = () => false;
const serverDock = () => null;

export function CrmOperationalAlertOverlay({ children }: { children: ReactNode }) {
  const mounted = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot);

  const headerDock = useSyncExternalStore(subscribe, getDock, serverDock);

  const pathname = usePathname();

  if (!mounted) return null;

  const liveOperations = pathname.startsWith("/crm/live-operations");

  const dock = liveOperations ? null : headerDock;

  const style: CSSProperties = dock
    ? {
        position: "relative",
        width: "100%",
        minWidth: 0,
        pointerEvents: "none",
      }
    : {
        position: "fixed",
        top: liveOperations ? "4px" : "58px",
        left: "50%",
        transform: "translateX(-50%)",
        width: "min(680px, calc(100vw - 24px))",
        maxHeight: "55dvh",
        zIndex: 45,
        pointerEvents: "none",
        boxSizing: "border-box",
      };

  return createPortal(
    <div data-cradle-operational-overlay data-docked={dock ? "true" : "false"} style={style}>
      <style>
        {
          '\n@media (min-width: 768px) {\n\n  header[data-testid="workspace-header"]\n  > #crm-alert-dock {\n    display: none;\n  }\n\n  header[data-testid="workspace-header"]:has(\n    > #crm-alert-dock\n    [data-cradle-operational-overlay] > :not(style)\n  ) {\n    display: grid !important;\n    grid-template-columns:\n      minmax(0, 1fr)\n      auto\n      minmax(max-content, 1fr);\n    align-items: center;\n    height: 54px !important;\n    min-height: 54px;\n    gap: 12px;\n    overflow: visible;\n  }\n\n  header[data-testid="workspace-header"]\n  > #crm-alert-dock:has(\n    [data-cradle-operational-overlay] > :not(style)\n  ) {\n    position: relative;\n    display: flex;\n    align-items: center;\n    justify-content: center;\n    width: 240px;\n    min-height: 36px;\n    min-width: 0;\n    overflow: visible;\n  }\n\n  [data-cradle-header-left] {\n    min-width: 0;\n  }\n\n  [data-cradle-header-utilities] {\n    justify-self: end;\n  }\n\n  #crm-alert-dock [data-cradle-operational-overlay] {\n    width: 100%;\n    position: relative;\n    min-width: 0;\n  }\n\n  #crm-alert-dock [data-cradle-island] {\n    position: relative;\n    width: 100%;\n    animation: none;\n  }\n\n  #crm-alert-dock [data-cradle-island-capsule] {\n    min-height: 34px;\n    max-width: 100%;\n    padding: 6px 12px;\n    white-space: nowrap;\n    font-size: 11px;\n    box-shadow: 0 3px 10px rgba(20,63,45,.12);\n  }\n\n  #crm-alert-dock [data-cradle-island-detail] {\n    position: absolute;\n    left: 50%;\n    top: calc(100% + 12px);\n    transform: translateX(-50%);\n    width: min(680px, calc(100vw - 48px));\n    max-width: none;\n    z-index: 2;\n    animation: cradle-compact-island-enter 200ms ease-out;\n  }\n\n  #crm-alert-dock\n  [data-cradle-operational-overlay]\n  > div:not([data-cradle-island]) {\n    position: absolute;\n    top: calc(100% + 12px);\n    left: 50%;\n    transform: translateX(-50%);\n    width: min(680px, calc(100vw - 48px));\n    max-height: 45dvh;\n    overflow-y: auto;\n    pointer-events: auto;\n  }\n}\n\n@media (min-width: 768px) and (max-width: 1199px) {\n\n  header[data-testid="workspace-header"]:has(\n    > #crm-alert-dock\n    [data-cradle-operational-overlay] > :not(style)\n  ) {\n    grid-template-columns: minmax(0, 1fr) auto;\n    grid-template-areas:\n      "workspace utilities"\n      "island island";\n    height: auto !important;\n    min-height: 54px;\n    gap: 4px 8px;\n    padding-top: 5px !important;\n    padding-bottom: 5px !important;\n  }\n\n  [data-cradle-header-left] {\n    grid-area: workspace;\n  }\n\n  [data-cradle-header-utilities] {\n    grid-area: utilities;\n  }\n\n  #crm-alert-dock {\n    grid-area: island;\n    justify-self: center;\n  }\n}\n\n@keyframes cradle-compact-island-enter {\n  from {\n    opacity: 0;\n    transform: translate(-50%, -8px);\n  }\n\n  to {\n    opacity: 1;\n    transform: translate(-50%, 0);\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  #crm-alert-dock [data-cradle-island-detail] {\n    animation: none;\n  }\n}\n'
        }
      </style>
      {children}
    </div>,
    dock ?? document.body
  );
}
