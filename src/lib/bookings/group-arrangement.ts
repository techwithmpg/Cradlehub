export type ArrangementWindow = { start: number; end: number };

/** Backtracking reserves actual windows, allowing reuse only after the previous work ends. */
export function assignStaffToWindows(
  candidates: string[][],
  windows: ArrangementWindow[]
): string[] | null {
  if (
    candidates.length !== windows.length ||
    windows.some(
      (window) =>
        !Number.isFinite(window.start) || !Number.isFinite(window.end) || window.end <= window.start
    )
  )
    return null;
  const assignments: string[] = [];
  const order = candidates
    .map((_, index) => index)
    .sort((a, b) => candidates[a]!.length - candidates[b]!.length);
  let attempts = 0;
  function visit(position: number): boolean {
    if (position === order.length) return true;
    if (++attempts > 100000) return false;
    const index = order[position]!;
    const window = windows[index]!;
    for (const staffId of new Set(candidates[index]!)) {
      if (
        !staffId ||
        assignments.some(
          (assigned, other) =>
            assigned === staffId &&
            window.start < windows[other]!.end &&
            windows[other]!.start < window.end
        )
      )
        continue;
      assignments[index] = staffId;
      if (visit(position + 1)) return true;
      delete assignments[index];
    }
    return false;
  }
  return visit(0) ? assignments : null;
}
