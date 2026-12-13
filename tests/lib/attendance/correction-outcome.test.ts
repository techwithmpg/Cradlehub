import { describe, expect, it } from "vitest";
import { runAttendanceCorrectionRpc } from "@/lib/attendance/correction-outcome";
describe("Attendance transaction outcomes", () => {
  it("recognizes a confirmed commit", async () => {
    await expect(
      runAttendanceCorrectionRpc(async () => ({ data: { success: true }, error: null }))
    ).resolves.toEqual({ success: true });
  });
  it.each(["P0001", "55P03", "57014", "40P01"])("recognizes server rollback %s", async (code) => {
    await expect(
      runAttendanceCorrectionRpc(async () => ({ data: null, error: { code } }))
    ).rejects.toMatchObject({ commitState: "rolled_back" });
  });
  it.each(["", "08006", "PGRST000"])(
    "does not infer rollback from transport failure %s",
    async (code) => {
      await expect(
        runAttendanceCorrectionRpc(async () => ({ data: null, error: { code } }))
      ).rejects.toMatchObject({
        commitState: "unknown",
        message: expect.stringMatching(/inspect.*before retrying/i),
      });
    }
  );
  it("preserves unknown outcome for rejected transport or missing receipt", async () => {
    await expect(
      runAttendanceCorrectionRpc(async () => {
        throw new Error("socket closed");
      })
    ).rejects.toMatchObject({ commitState: "unknown" });
    await expect(
      runAttendanceCorrectionRpc(async () => ({ data: null, error: null }))
    ).rejects.toMatchObject({ commitState: "unknown" });
  });
});
