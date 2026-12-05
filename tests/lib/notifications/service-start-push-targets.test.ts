import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { candidatePushWorkspaces } from "@/lib/notifications/push/delivery";

describe("two-minute therapist reminder recipient isolation", () => {
  it("only queries staff subscriptions for a scheduled therapist reminder", () => {
    expect(candidatePushWorkspaces({
      target_workspace: "staff",
      metadata: { service_start_reminder: true },
    })).toEqual(["staff"]);
  });

  it("does not copy routine CRM or staff pushes to the Owner", () => {
    expect(candidatePushWorkspaces({ target_workspace: "staff", metadata: {} })).toEqual(["staff"]);
    expect(candidatePushWorkspaces({ target_workspace: "crm", metadata: {} })).toEqual(["crm"]);
    expect(candidatePushWorkspaces({ target_workspace: "owner", metadata: {} })).toEqual(["owner"]);
    expect(candidatePushWorkspaces({ target_workspace: "manager", metadata: {} })).toEqual(["manager"]);
  });

});
