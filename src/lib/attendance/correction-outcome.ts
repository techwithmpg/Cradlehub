export type AttendanceCommitState = "committed" | "rolled_back" | "not_applied" | "unknown";

export class AttendanceCorrectionError extends Error {
  constructor(
    public readonly commitState: Exclude<AttendanceCommitState, "committed">,
    message: string
  ) {
    super(message);
    this.name = "AttendanceCorrectionError";
  }
}

type RpcResponse = { data: unknown; error: { code?: string; message?: string } | null };

/** Transport errors cannot establish whether a write committed. Never silently retry. */
export async function runAttendanceCorrectionRpc<
  T extends { success?: boolean; message?: string | null },
>(request: () => PromiseLike<RpcResponse>): Promise<T> {
  let result: RpcResponse;
  try {
    result = await request();
  } catch {
    throw new AttendanceCorrectionError(
      "unknown",
      "Attendance commit outcome is unknown. Reload and inspect the saved record and audit before retrying."
    );
  }
  if (result.error) {
    const code = result.error.code ?? "";
    if (["PGRST202", "42883"].includes(code))
      throw new AttendanceCorrectionError(
        "not_applied",
        "The guarded Attendance migration requires separate database approval. This correction was not applied."
      );
    if (/^[0-9A-Z]{5}$/.test(code) && !code.startsWith("08"))
      throw new AttendanceCorrectionError(
        "rolled_back",
        "The database rejected and rolled back this correction. Reload the record before another attempt."
      );
    throw new AttendanceCorrectionError(
      "unknown",
      "Attendance commit outcome is unknown. Reload and inspect the saved record and audit before retrying."
    );
  }
  const row = result.data as T | null;
  if (row?.success === false)
    throw new AttendanceCorrectionError(
      "not_applied",
      row.message ?? "The database did not apply this correction. Review the saved evidence."
    );
  if (row?.success !== true)
    throw new AttendanceCorrectionError(
      "unknown",
      "The correction returned no verifiable commit receipt. Inspect the saved record and audit before retrying."
    );
  return row;
}

export function attendanceFailureState(
  error: unknown
): Exclude<AttendanceCommitState, "committed"> {
  return error instanceof AttendanceCorrectionError ? error.commitState : "not_applied";
}
