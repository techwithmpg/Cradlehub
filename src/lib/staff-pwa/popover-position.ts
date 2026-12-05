export type PopoverRect = {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

export type PopoverViewport = {
  width: number;
  height: number;
  safeTop?: number;
  safeBottom?: number;
};

export type ComputedPopoverStyle = {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
};

const EDGE_MARGIN = 12;
const ANCHOR_GAP = 8;
const MAX_POPOVER_WIDTH = 360;
const MAX_POPOVER_HEIGHT = 460;
const MIN_POPOVER_HEIGHT = 220;

export function computeAnchoredPopoverPosition(
  anchor: PopoverRect,
  viewport: PopoverViewport
): ComputedPopoverStyle {
  const safeTop = Math.max(0, viewport.safeTop ?? 0);
  const safeBottom = Math.max(0, viewport.safeBottom ?? 0);

  const width = Math.max(
    240,
    Math.min(MAX_POPOVER_WIDTH, viewport.width - EDGE_MARGIN * 2)
  );

  const preferredLeft = anchor.right - width;
  const maxLeft = Math.max(EDGE_MARGIN, viewport.width - width - EDGE_MARGIN);
  const left = Math.round(Math.min(Math.max(preferredLeft, EDGE_MARGIN), maxLeft));

  const minTop = safeTop + EDGE_MARGIN;
  const bottomReserve = Math.max(safeBottom + EDGE_MARGIN, 16);
  const maxAllowedTop = Math.max(minTop, viewport.height - bottomReserve - MIN_POPOVER_HEIGHT);
  const top = Math.round(
    Math.min(Math.max(anchor.bottom + ANCHOR_GAP, minTop), maxAllowedTop)
  );

  const availableHeight = viewport.height - top - bottomReserve;
  const maxHeight = Math.round(
    Math.max(MIN_POPOVER_HEIGHT, Math.min(MAX_POPOVER_HEIGHT, availableHeight))
  );

  return {
    top,
    left,
    width: Math.round(width),
    maxHeight,
  };
}
