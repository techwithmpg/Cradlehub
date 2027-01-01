// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePwaRuntime } from "@/components/features/pwa/workspace-pwa-runtime";

const toastMocks = vi.hoisted(() => ({
  info: vi.fn(),
  success: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastMocks,
}));

describe("WorkspacePwaRuntime", () => {
  const register = vi.fn();
  const addEventListener = vi.fn();
  const removeEventListener = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    register.mockResolvedValue({
      waiting: null,
      installing: null,
      update: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
    });
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        register,
        controller: {},
        addEventListener,
        removeEventListener,
      },
    });
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
  });

  it("registers crm-sw.js with /crm/ scope and exposes desktop install button when beforeinstallprompt fires", async () => {
    const dock = document.createElement("div");
    dock.id = "workspace-pwa-install-dock";
    document.body.appendChild(dock);

    render(<WorkspacePwaRuntime workspace="crm" />);

    await waitFor(() =>
      expect(register).toHaveBeenCalledWith("/crm-sw.js", {
        scope: "/crm/",
        updateViaCache: "none",
      })
    );

    const prompt = vi.fn().mockResolvedValue(undefined);
    const installEvent = Object.assign(new Event("beforeinstallprompt"), {
      prompt,
      userChoice: Promise.resolve({ outcome: "accepted" as const, platform: "desktop" }),
    });
    act(() => {
      window.dispatchEvent(installEvent);
    });

    const button = await screen.findByTestId("install-crm-pwa");
    expect(button.textContent).toContain("Install CRM App");

    fireEvent.click(button);
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByTestId("install-crm-pwa")).toBeNull());
  });

  it("registers owner-sw.js with /owner scope and surfaces a controlled update prompt for waiting workers", async () => {
    const waitingPostMessage = vi.fn();
    register.mockResolvedValue({
      waiting: { postMessage: waitingPostMessage },
      installing: null,
      update: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
    });

    render(<WorkspacePwaRuntime workspace="owner" showInstallControl={false} />);

    await waitFor(() =>
      expect(register).toHaveBeenCalledWith("/owner-sw.js", {
        scope: "/owner",
        updateViaCache: "none",
      })
    );

    await waitFor(() => expect(toastMocks.info).toHaveBeenCalledTimes(1));
    const [message, options] = toastMocks.info.mock.calls[0]!;
    expect(message).toBe("CradleHub Owner update ready");
    options.action.onClick();
    expect(waitingPostMessage).toHaveBeenCalledWith({ type: "CRADLEHUB_SKIP_WAITING" });
  });
});

describe("manifest placement", () => {
  const inHead = () =>
    [...document.head.querySelectorAll('link[rel="manifest"]')].map((link) => link.getAttribute("href"));

  it("puts the open workspace's manifest in the head, and removes it when the workspace closes", () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
    const streamed = document.createElement("link");
    streamed.rel = "manifest";
    streamed.href = "/manifest-crm.webmanifest";
    document.body.appendChild(streamed);
    const view = render(<WorkspacePwaRuntime workspace="crm" />);
    expect(inHead()).toEqual(["/manifest-crm.webmanifest"]);
    view.unmount();
    expect(inHead()).toEqual([]);
    vi.unstubAllGlobals();
    cleanup();
    document.body.innerHTML = "";
  });
});
