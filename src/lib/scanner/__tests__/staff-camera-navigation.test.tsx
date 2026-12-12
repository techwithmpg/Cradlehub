// @vitest-environment jsdom

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  cleanup,
  render,
  screen,
} from "@testing-library/react";

import type { ComponentPropsWithoutRef } from "react";

import {
  isStaffScannerHref,
  requiresScannerDocumentNavigation,
} from "@/lib/scanner/camera-navigation";

import StaffCameraBoundaryLink from "@/components/features/staff-pwa/camera-boundary-link";

vi.mock("next/link", () => ({
  default: (props: ComponentPropsWithoutRef<"a">) => (
    <a {...props} data-router-link="true" />
  ),
}));

afterEach(cleanup);

describe("Staff scanner camera navigation", () => {
  it.each([
    "/staff/scan",
    "/staff/scan/",
    "/staff/scan?source=attendance",
    "/staff/scan#camera",
    "/staff/scan/process/att_test",
    "/staff/scan/activate/act_test",
  ])("recognizes scanner destinations: %s", (href) => {
    expect(isStaffScannerHref(href)).toBe(true);
  });

  it.each([
    "/",
    "/staff",
    "/staff/driver",
    "/staff/attendance",
    "/staff/scanner",
    "/staff/scan-other",
    "/crm",
    "/scan/att_test",
    "https://external.example/staff/scan",
    "//external.example/staff/scan",
  ])("does not treat unrelated destinations as scanner routes: %s", (href) => {
    expect(isStaffScannerHref(href)).toBe(false);
  });

  it.each([
    ["/staff", "/staff/scan", true],
    ["/staff/driver", "/staff/scan", true],
    ["/staff/notices", "/staff/scan", true],
    ["/staff/scan", "/staff", true],
    ["/staff/scan/process/att_test", "/staff/attendance", true],
    ["/staff", "/staff/schedule", false],
    ["/staff/scan", "/staff/scan/process/att_test", false],
  ])(
    "requires the correct document navigation from %s to %s",
    (current, destination, expected) => {
      expect(
        requiresScannerDocumentNavigation(current, destination)
      ).toBe(expected);
    }
  );

  it("renders scanner links as document navigation anchors", () => {
    render(
      <StaffCameraBoundaryLink href="/staff/scan">
        Scan attendance
      </StaffCameraBoundaryLink>
    );

    const link = screen.getByRole("link", {
      name: "Scan attendance",
    });

    expect(link.getAttribute("href")).toBe("/staff/scan");
    expect(link.hasAttribute("data-router-link")).toBe(false);
  });

  it("retains Next.js navigation for ordinary Staff PWA pages", () => {
    render(
      <StaffCameraBoundaryLink href="/staff/schedule">
        Schedule
      </StaffCameraBoundaryLink>
    );

    const link = screen.getByRole("link", {
      name: "Schedule",
    });

    expect(link.getAttribute("href")).toBe("/staff/schedule");
    expect(link.getAttribute("data-router-link")).toBe("true");
  });
});
