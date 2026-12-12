import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAttendanceQueueStatusAction,
  getAttendanceQueueSuggestionAction,
} from "@/lib/actions/attendance-queue";
import { getLayoutStaffContext } from "@/lib/queries/staff-context";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/queries/staff-context", () => ({ getLayoutStaffContext: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const input = { branchId: "branch-a", date: "2026-12-12" };
const user = { id: "user-a" };
const staff = {
  id: "staff-a",
  full_name: "Example Staff",
  nickname: null,
  system_role: "crm",
  staff_type: null,
  branch_id: input.branchId,
  avatar_url: null,
  branches: null,
};

describe.each([
  { name: "suggestion", action: getAttendanceQueueSuggestionAction, table: "staff" },
  { name: "status", action: getAttendanceQueueStatusAction, table: "staff_shift_checkins" },
])("attendance queue $name authorization", ({ action, table }) => {
  beforeEach(() => vi.resetAllMocks());

  it.each([
    { context: null, error: "Unauthorized" },
    { context: { user, me: null }, error: "Forbidden" },
    { context: { user, me: { ...staff, system_role: "driver" } }, error: "Forbidden" },
  ])("denies $error access before privileged reads", async ({ context, error }) => {
    vi.mocked(getLayoutStaffContext).mockResolvedValue(context);

    await expect(action(input)).resolves.toEqual({ success: false, error });
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("denies CRM staff outside the requested branch before privileged reads", async () => {
    vi.mocked(getLayoutStaffContext).mockResolvedValue({
      user,
      me: { ...staff, branch_id: "branch-b" },
    });

    await expect(action(input)).resolves.toMatchObject({ success: false });
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it.each([
    staff,
    { ...staff, system_role: "manager" },
    { ...staff, system_role: "owner", branch_id: "branch-b" },
  ])("reads the requested branch for authorized $system_role staff", async (actor) => {
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      data: [],
      error: null,
    };
    const from = vi.fn().mockReturnValue(query);
    vi.mocked(getLayoutStaffContext).mockResolvedValue({ user, me: actor });
    vi.mocked(createAdminClient).mockReturnValue(
      { from } as unknown as ReturnType<typeof createAdminClient>
    );

    await expect(action(input)).resolves.toMatchObject({ success: true });
    expect(from).toHaveBeenCalledWith(table);
    expect(query.eq).toHaveBeenCalledWith("branch_id", input.branchId);
  });
});
