import type { ArrangementWindow } from "./group-arrangement";
export type ResourceReservation = ArrangementWindow & { resourceId: string };

export function assignResourceWindows(input: {
  candidates: string[][];
  windows: ArrangementWindow[];
  capacities: ReadonlyMap<string, number>;
  existing: ResourceReservation[];
}): string[] | null {
  if (
    input.windows.length !== input.candidates.length ||
    input.windows.some((window) => window.end <= window.start)
  )
    return null;
  const assigned: string[] = [];
  const order = input.candidates
    .map((_, index) => index)
    .sort((a, b) => input.candidates[a]!.length - input.candidates[b]!.length);
  let attempts = 0;
  function visit(position: number): boolean {
    if (position === order.length) return true;
    if (++attempts > 100000) return false;
    const index = order[position]!,
      window = input.windows[index]!;
    for (const resourceId of new Set(input.candidates[index]!)) {
      const reservations = [
        ...input.existing.filter((entry) => entry.resourceId === resourceId),
        ...assigned.flatMap((id, other) => (id === resourceId ? [input.windows[other]!] : [])),
        window,
      ];
      const events = reservations
        .filter((entry) => entry.start < window.end && window.start < entry.end)
        .flatMap((entry) => [
          { at: Math.max(entry.start, window.start), delta: 1 },
          { at: Math.min(entry.end, window.end), delta: -1 },
        ])
        .sort((a, b) => a.at - b.at || a.delta - b.delta);
      let occupancy = 0,
        fits = true;
      for (const event of events) {
        occupancy += event.delta;
        if (occupancy > (input.capacities.get(resourceId) ?? 0)) {
          fits = false;
          break;
        }
      }
      if (!fits) continue;
      assigned[index] = resourceId;
      if (visit(position + 1)) return true;
      delete assigned[index];
    }
    return false;
  }
  return visit(0) ? assigned : null;
}
