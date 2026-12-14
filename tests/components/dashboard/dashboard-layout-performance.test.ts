import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("dashboard startup boundary", () => {
  it("does not evaluate unused CRM readiness in the shared layout", () => {
    const source = readFileSync(new URL("../../../src/app/(dashboard)/layout.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("getCrmReadinessCached");
    expect(source).not.toContain("readiness={readiness}");
    expect(source).toContain("getLayoutStaffContext()");
    expect(source).toContain("getUserWorkspaceAccess(ctx.user.id)");
    expect(source).toContain('redirect(staffPwaRoute ? "/staff/login" : "/login")');
  });
});
