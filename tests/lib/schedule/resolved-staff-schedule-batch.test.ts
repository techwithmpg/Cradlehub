import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import {
  getResolvedStaffSchedulesForDate,
  getResolvedStaffSchedulesForDates,
  type StaffScheduleResolutionMember,
} from "@/lib/queries/resolved-staff-schedules";

type Row = Record<string, unknown>;
type QueryResult = { data: Row[]; error: null };

function makeClient(rowsByTable: Record<string, Row[]>) {
  const from = vi.fn((table: string) => {
    const filters: Array<{ type: "eq" | "in"; field: string; value: unknown }> = [];
    const query = {
      select: vi.fn(() => query),
      eq: vi.fn((field: string, value: unknown) => {
        filters.push({ type: "eq", field, value });
        return query;
      }),
      in: vi.fn((field: string, value: unknown) => {
        filters.push({ type: "in", field, value });
        return query;
      }),
      then: (
        onFulfilled: ((value: QueryResult) => unknown) | null | undefined,
        onRejected: ((reason: unknown) => unknown) | null | undefined
      ) => {
        const data = (rowsByTable[table] ?? []).filter((row) =>
          filters.every((filter) => {
            if (filter.type === "eq") return row[filter.field] === filter.value;
            return (filter.value as unknown[]).includes(row[filter.field]);
          })
        );
        return Promise.resolve({ data, error: null }).then(onFulfilled, onRejected);
      },
    };
    return query;
  });
  return { from };
}

const staff: StaffScheduleResolutionMember[] = [
  { id: "staff-a", staff_type: "therapist", system_role: null },
  { id: "staff-b", staff_type: "therapist", system_role: null },
];

const rowsByTable: Record<string, Row[]> = {
  staff_schedules: [
    {
      id: "schedule-a-wednesday",
      staff_id: "staff-a",
      day_of_week: 3,
      shift_type: "single",
      start_time: "09:00:00",
      end_time: "17:00:00",
      is_active: true,
      window_order: 1,
      ends_next_day: false,
    },
    {
      id: "schedule-a-thursday",
      staff_id: "staff-a",
      day_of_week: 4,
      shift_type: "single",
      start_time: "10:00:00",
      end_time: "18:00:00",
      is_active: true,
      window_order: 1,
      ends_next_day: false,
    },
    {
      id: "schedule-b-thursday",
      staff_id: "staff-b",
      day_of_week: 4,
      shift_type: "single",
      start_time: "08:00:00",
      end_time: "16:00:00",
      is_active: true,
      window_order: 1,
      ends_next_day: false,
    },
  ],
  schedule_overrides: [
    {
      id: "override-a-thursday",
      staff_id: "staff-a",
      override_date: "2026-12-17",
      is_day_off: true,
      shift_type: null,
      start_time: null,
      end_time: null,
      ends_next_day: null,
    },
  ],
};

describe("getResolvedStaffSchedulesForDates", () => {
  it("matches independent single-date resolution with two requests for all dates", async () => {
    const dates = ["2026-12-16", "2026-12-17"];
    const batchClient = makeClient(rowsByTable);
    const batch = await getResolvedStaffSchedulesForDates({
      supabase: batchClient as never,
      branchId: "branch-1",
      dates,
      staff,
    });

    const expected = new Map();
    for (const date of dates) {
      expected.set(
        date,
        await getResolvedStaffSchedulesForDate({
          supabase: makeClient(rowsByTable) as never,
          branchId: "branch-1",
          date,
          staff,
        })
      );
    }

    expect(batch).toEqual(expected);
    expect(batchClient.from).toHaveBeenCalledTimes(2);
    expect(batch.get("2026-12-16")?.get("staff-a")?.source).toBe("individual");
    expect(batch.get("2026-12-17")?.get("staff-a")).toMatchObject({
      source: "override",
      isDayOff: true,
    });
    expect(batch.get("2026-12-16")?.get("staff-b")?.state).toBe("NO_SCHEDULE_CONFIGURED");
    expect(batch.get("2026-12-17")?.get("staff-b")?.source).toBe("individual");
  });

  it("deduplicates dates and returns no requests for empty input", async () => {
    const client = makeClient(rowsByTable);
    const result = await getResolvedStaffSchedulesForDates({
      supabase: client as never,
      branchId: "branch-1",
      dates: ["2026-12-16", "2026-12-16"],
      staff,
    });

    expect([...result.keys()]).toEqual(["2026-12-16"]);
    expect(client.from).toHaveBeenCalledTimes(2);

    const emptyClient = makeClient(rowsByTable);
    await expect(
      getResolvedStaffSchedulesForDates({
        supabase: emptyClient as never,
        branchId: "branch-1",
        dates: ["2026-12-16"],
        staff: [],
      })
    ).resolves.toEqual(new Map());
    expect(emptyClient.from).not.toHaveBeenCalled();
  });
});
