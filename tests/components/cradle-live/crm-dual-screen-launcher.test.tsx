/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CRADLE_LIVE_EXTERNAL_URL,
  CRADLE_LIVE_WINDOW_NAME,
  CrmDualScreenLauncher,
} from "@/components/features/cradle-live/crm-dual-screen-launcher";

const mocks = vi.hoisted(() => ({
  pathname: "/crm/today",
  toastInfo: vi.fn(),
  toastDismiss: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
}));

vi.mock("sonner", () => ({
  toast: {
    info: mocks.toastInfo,
    dismiss: mocks.toastDismiss,
  },
}));

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];
  private listeners = new Set<(event: MessageEvent) => void>();
  name: string;

  constructor(name: string) {
    this.name = name;
    FakeBroadcastChannel.instances.push(this);
  }

  addEventListener(_type: string, listener: (event: MessageEvent) => void) {
    this.listeners.add(listener);
  }

  removeEventListener(_type: string, listener: (event: MessageEvent) => void) {
    this.listeners.delete(listener);
  }

  postMessage(data: unknown) {
    for (const instance of FakeBroadcastChannel.instances) {
      if (instance === this) continue;
      for (const listener of instance.listeners) {
        listener({ data } as MessageEvent);
      }
    }
  }

  close() {
    this.listeners.clear();
  }
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

beforeEach(() => {
  FakeBroadcastChannel.instances = [];
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: createMemoryStorage(),
  });
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    value: createMemoryStorage(),
  });
  mocks.pathname = "/crm/today";
  document.body.innerHTML = '<div id="crm-dual-screen-dock"></div>';
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CrmDualScreenLauncher", () => {
  it("stays silent on single-screen setups", () => {
    Object.defineProperty(window.screen, "isExtended", {
      configurable: true,
      value: false,
    });
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

    render(<CrmDualScreenLauncher />);

    expect(screen.queryByTestId("crm-cradle-live-external-btn")).toBeNull();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("auto-opens Cradle Live onto the extended screen when dual display and permission are granted", async () => {
    Object.defineProperty(window.screen, "isExtended", {
      configurable: true,
      value: true,
    });
    const fakePopup = {
      closed: false,
      moveTo: vi.fn(),
      resizeTo: vi.fn(),
      focus: vi.fn(),
    } as unknown as Window;
    const openSpy = vi.spyOn(window, "open").mockReturnValue(fakePopup);
    Object.defineProperty(navigator, "permissions", {
      configurable: true,
      value: {
        query: vi.fn().mockResolvedValue({ state: "granted" }),
      },
    });
    Object.defineProperty(window, "getScreenDetails", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        screens: [
          { isPrimary: true, availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1080 },
          { isPrimary: false, availLeft: 1920, availTop: 0, availWidth: 1920, availHeight: 1080 },
        ],
      }),
    });

    render(<CrmDualScreenLauncher />);

    await waitFor(
      () => {
        expect(openSpy).toHaveBeenCalledWith(
          CRADLE_LIVE_EXTERNAL_URL,
          CRADLE_LIVE_WINDOW_NAME,
          "popup=yes,width=1600,height=960"
        );
      },
      { timeout: 2_000 }
    );
    await waitFor(() => {
      expect(fakePopup.moveTo).toHaveBeenCalledWith(1920, 0);
      expect(fakePopup.resizeTo).toHaveBeenCalledWith(1920, 1080);
    });
    expect(screen.getByTestId("crm-cradle-live-external-btn").textContent).toContain(
      "Cradle Live · 2nd Screen"
    );
  });

  it("skips opening a duplicate window when an external Cradle Live window answers ping", async () => {
    Object.defineProperty(window.screen, "isExtended", {
      configurable: true,
      value: true,
    });
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

    const externalChannel = new FakeBroadcastChannel("cradlehub:cradle-live-window");
    externalChannel.addEventListener("message", (event) => {
      if ((event.data as { type?: string })?.type === "ping") {
        externalChannel.postMessage({ type: "pong" });
      }
    });

    render(<CrmDualScreenLauncher />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });

    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("crm-cradle-live-external-btn").textContent).toContain(
      "Cradle Live · 2nd Screen"
    );
  });

  it("notifies and lets the operator launch in one click when popup blocker blocks auto-open", async () => {
    Object.defineProperty(window.screen, "isExtended", {
      configurable: true,
      value: true,
    });
    const fakePopup = {
      closed: false,
      moveTo: vi.fn(),
      resizeTo: vi.fn(),
      focus: vi.fn(),
    } as unknown as Window;
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(fakePopup);

    render(<CrmDualScreenLauncher />);

    await waitFor(
      () => {
        expect(mocks.toastInfo).toHaveBeenCalledWith(
          "Extended display detected",
          expect.objectContaining({ id: "cradle-live-dual-screen" })
        );
      },
      { timeout: 2_000 }
    );

    fireEvent.click(screen.getByTestId("crm-cradle-live-external-btn"));
    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledTimes(2);
    });
  });
});
