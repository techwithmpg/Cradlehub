/** @vitest-environment jsdom */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FinancialEntryContext } from "@/lib/cash-flow/financial-entry-context";

const mocks = vi.hoisted(() => ({
  recordOrder: vi.fn(),
  recordOrderWithBoutique: vi.fn(),
  recordLegacy: vi.fn(),
  verifyPayment: vi.fn(),
  printReceipt: vi.fn(),
  quote: vi.fn(),
  recoverDiscount: vi.fn(),
  loadBoutiqueCatalog: vi.fn(),
  lookupPickupOrders: vi.fn(),
}));
vi.mock("@/lib/cash-flow/discount-actions", () => ({
  quoteOrderDiscountAction: mocks.quote,
  getCommittedDiscountReceiptAction: mocks.recoverDiscount,
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: React.ReactNode }) => (
    <div role="dialog">{children}</div>
  ),
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
}));

vi.mock("@/lib/cash-flow/cash-flow-actions", () => ({
  recordOrderPaymentAction: mocks.recordOrder,
  recordOrderPaymentWithBoutiqueAction: mocks.recordOrderWithBoutique,
  recordLegacyBookingPaymentAction: mocks.recordLegacy,
  verifyPaymentTransactionAction: mocks.verifyPayment,
}));

vi.mock("@/lib/boutique/boutique-actions", () => ({
  loadBoutiqueCheckoutCatalogAction: mocks.loadBoutiqueCatalog,
  lookupBoutiquePickupOrdersAction: mocks.lookupPickupOrders,
}));

vi.mock("@/lib/cash-flow/receipt-printer", () => ({
  printThermalReceipt: mocks.printReceipt,
}));

import { CradleFlowQuickPaymentModal } from "@/components/features/crm/today/cradle-flow-quick-payment-modal";

const data: FinancialEntryContext = {
  branchId: "branch-main",
  businessDate: "2026-10-26",
  accounts: [
    {
      id: "drawer",
      name: "Drawer",
      branchId: "branch-main",
      accountType: "cash_drawer",
      identifierMask: "***",
    },
    {
      id: "gcash",
      name: "GCash",
      branchId: "branch-main",
      accountType: "gcash",
      identifierMask: "***",
    },
    {
      id: "maya",
      name: "Maya",
      branchId: "branch-main",
      accountType: "maya",
      identifierMask: "***",
    },
    {
      id: "card",
      name: "Card Terminal",
      branchId: "branch-main",
      accountType: "card_terminal",
      identifierMask: "***",
    },
    {
      id: "bank",
      name: "Bank Account",
      branchId: "branch-main",
      accountType: "bank_transfer",
      identifierMask: "***",
    },
  ],
  expenseCategories: [],
  staffOptions: [],
  cashSessions: { activeSessions: [], availableDrawers: [] },
  payableOrders: [
    {
      id: "order-1",
      sourceKind: "booking_order",
      orderNumber: "ORDER-0001",
      customerName: "Maria Santos",
      serviceDescription: "Signature Massage",
      totalAmount: 1200,
      amountPaid: 0,
      remainingBalance: 1200,
      bookingDate: "2026-10-26",
      bookingStatus: "Active",
      paymentStatus: "unpaid",
      paymentEligible: true,
      readyForCheckout: true,
      payableItems: [{ id: "item-1", description: "Signature Massage", amount: 1200 }],
    },
    {
      id: "order-dawn",
      sourceKind: "booking_order",
      orderNumber: "ORDER-c5cc08fd",
      customerName: "DAWN NAVARRO",
      customerPhone: "09171234567",
      serviceDescription: "Post Natal Massage",
      totalAmount: 1086,
      amountPaid: 0,
      remainingBalance: 1086,
      bookingDate: "2026-10-30",
      serviceTime: "3:00 PM",
      visitType: "home_service",
      bookingStatus: "in_progress",
      paymentEligible: true,
      readyForCheckout: true,
      payableItems: [
        { id: "item-dawn-1", description: "Post Natal Massage", amount: 800 },
        { id: "item-dawn-2", description: "Home Service travel", amount: 286 },
      ],
    },
    {
      id: "order-partial",
      sourceKind: "booking_order",
      orderNumber: "ORDER-PARTIAL-01",
      customerName: "Juan Partial",
      serviceDescription: "Deep Tissue",
      totalAmount: 1000,
      amountPaid: 600,
      remainingBalance: 400,
      bookingDate: "2026-10-30",
      bookingStatus: "Active",
      paymentStatus: "partially_paid",
      paymentEligible: true,
      readyForCheckout: true,
      payableItems: [{ id: "item-partial-1", description: "Deep Tissue", amount: 1000 }],
    },
  ],
};

const callbacks = {
  onClose: vi.fn(),
  onRetry: vi.fn(),
  onSuccess: vi.fn(),
  onLegacyCheckout: vi.fn(),
};

const storageMap = new Map<string, string>();
const memoryStorage: Storage = {
  getItem: (key: string) => storageMap.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storageMap.set(key, String(value));
  },
  removeItem: (key: string) => {
    storageMap.delete(key);
  },
  clear: () => {
    storageMap.clear();
  },
  key: (index: number) => Array.from(storageMap.keys())[index] ?? null,
  length: 0,
};
Object.defineProperty(memoryStorage, "length", {
  get: () => storageMap.size,
});
Object.defineProperty(window, "localStorage", {
  value: memoryStorage,
  writable: true,
  configurable: true,
});

afterEach(cleanup);
beforeEach(() => {
  storageMap.clear();
  vi.clearAllMocks();
  mocks.printReceipt.mockReturnValue(true);
  mocks.quote.mockResolvedValue({
    ok: false,
    error: "Discount checkout is awaiting backend release. No discount has been applied.",
  });
  mocks.recordOrder.mockResolvedValue({
    ok: true,
    data: {
      success: true,
      transaction_id: "c5cc08fd-9912-4f32-8ea3-289b41dc6801",
      order_id: "ORDER-c5cc08fd",
      branch_id: "branch-main",
      total_paid: 1086,
      total_payable: 1086,
      net_allocated: 1086,
      remaining_balance: 0,
      is_idempotent_replay: false,
      movements: [
        {
          amount: 1086,
          payment_method: "cash",
          account_id: "drawer",
          reference: null,
        },
      ],
      allocations: [],
    },
  });
});

describe("CRM quick payment modal", () => {
  function enableFixtureQuotes(recipientName = "Maria Santos") {
    mocks.quote.mockImplementation(async (_orderId, selections) => ({
      ok: true,
      data: {
        version: selections.length ? "discount-version" : "base-version",
        orderId: "order-1",
        subtotal: 1200,
        discountAmount: selections.length ? 120 : 0,
        totalPayable: selections.length ? 1080 : 1200,
        alreadyPaid: 0,
        remainingBalance: selections.length ? 1080 : 1200,
        selections,
        recipients: [
          {
            bookingId: "fixture-session",
            recipientName,
            serviceName: "Signature Massage",
          },
        ],
      },
    }));
  }
  it("uses an authoritative quote and preserves split methods, cash received and change", async () => {
    enableFixtureQuotes();
    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-1"
        {...callbacks}
      />
    );
    await screen.findByText(/Service recipient:/);
    fireEvent.change(screen.getByLabelText("Tender 1 amount"), { target: { value: "500" } });
    fireEvent.change(screen.getByLabelText("Tender 1 cash received"), {
      target: { value: "1000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Split +" }));
    fireEvent.click(screen.getByRole("button", { name: "VIP −10%" }));
    await waitFor(() =>
      expect((screen.getByLabelText("Tender 2 amount") as HTMLInputElement).value).toBe("580.00")
    );
    expect((screen.getByLabelText("Tender 1 amount") as HTMLInputElement).value).toBe("500.00");
    expect((screen.getByLabelText("Tender 1 cash received") as HTMLInputElement).value).toBe(
      "1000"
    );
    expect(mocks.quote).toHaveBeenLastCalledWith("order-1", [
      { bookingId: "fixture-session", category: "vip", attested: true },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "VIP −10%" }));
    await waitFor(() =>
      expect((screen.getByLabelText("Tender 2 amount") as HTMLInputElement).value).toBe("700.00")
    );
    expect(mocks.recordOrder).not.toHaveBeenCalled();
  });
  it("requires a new click after the actual single attendee is identified", async () => {
    let resolveCatalog: (value: unknown) => void = () => {};
    mocks.quote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCatalog = resolve;
        })
    );
    render(
      <CradleFlowQuickPaymentModal
        data={{
          ...data,
          payableOrders: [
            {
              ...data.payableOrders[0]!,
              payableItems: [
                {
                  id: "item",
                  bookingId: "fixture-session",
                  description: "Attendee service",
                  amount: 1200,
                },
              ],
            },
          ],
        }}
        loading={false}
        requestedOrderId="order-1"
        {...callbacks}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "VIP −10%" }));
    expect(screen.getByRole("button", { name: "VIP −10%" }).getAttribute("aria-pressed")).toBe(
      "false"
    );
    enableFixtureQuotes("Actual Attendee");
    resolveCatalog({
      ok: true,
      data: {
        version: "initial",
        orderId: "order-1",
        subtotal: 1200,
        discountAmount: 0,
        totalPayable: 1200,
        alreadyPaid: 0,
        remainingBalance: 1200,
        selections: [],
        recipients: [
          {
            bookingId: "fixture-session",
            recipientName: "Actual Attendee",
            serviceName: "Signature Massage",
          },
        ],
      },
    });
    await screen.findByText(/Service recipient: Actual Attendee/);
    expect((screen.getByLabelText("Tender 1 amount") as HTMLInputElement).value).toBe("1200.00");
    fireEvent.click(screen.getByRole("button", { name: "VIP −10%" }));
    await waitFor(() =>
      expect((screen.getByLabelText("Tender 1 amount") as HTMLInputElement).value).toBe("1080.00")
    );
    fireEvent.click(screen.getByRole("button", { name: "VIP −10%" }));
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Record Payment" }) as HTMLButtonElement).disabled
      ).toBe(false)
    );
  });
  it("waits for authoritative group recipient names before staff can attest a discount", async () => {
    let resolveCatalog: (value: unknown) => void = () => {};
    mocks.quote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCatalog = resolve;
        })
    );
    const grouped = {
      ...data,
      payableOrders: [
        {
          ...data.payableOrders[0]!,
          payableItems: [
            { id: "first", bookingId: "first-session", description: "First service", amount: 600 },
            {
              id: "second",
              bookingId: "second-session",
              description: "Second service",
              amount: 600,
            },
          ],
        },
      ],
    };
    render(
      <CradleFlowQuickPaymentModal
        data={grouped}
        loading={false}
        requestedOrderId="order-1"
        {...callbacks}
      />
    );
    const senior = screen.getByRole("button", { name: "Senior −20%" }) as HTMLButtonElement;
    expect(senior.disabled).toBe(true);
    fireEvent.click(senior);
    expect(senior.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByLabelText("Discount recipient")).toBeNull();
    resolveCatalog({
      ok: true,
      data: {
        version: "initial",
        orderId: "order-1",
        subtotal: 1200,
        discountAmount: 0,
        totalPayable: 1200,
        alreadyPaid: 0,
        remainingBalance: 1200,
        selections: [],
        recipients: [
          {
            bookingId: "first-session",
            recipientName: "Actual First Guest",
            serviceName: "First service",
          },
          {
            bookingId: "second-session",
            recipientName: "Actual Second Guest",
            serviceName: "Second service",
          },
        ],
      },
    });
    await waitFor(() => expect(senior.disabled).toBe(false));
    expect(
      screen.getByRole("option", { name: "Actual Second Guest · Second service" })
    ).toBeTruthy();
    expect(mocks.recordOrder).not.toHaveBeenCalled();
  });
  it("recovers a discounted timeout from committed receipt after context refresh clears current selection", async () => {
    enableFixtureQuotes();
    mocks.recordOrder.mockRejectedValueOnce(new Error("timeout"));
    mocks.verifyPayment.mockResolvedValue({
      ok: true,
      status: "committed",
      transaction: {
        id: "fixture-tx",
        occurredAt: "2026-11-02T10:00:00Z",
        movements: [{ amount: 1080, paymentMethod: "cash", externalReference: null }],
      },
    });
    mocks.recoverDiscount.mockResolvedValue({
      transaction_id: "fixture-tx",
      total_payable: 1080,
      total_paid: 1080,
      remaining_balance: 0,
      discount_receipt: {
        alreadyPaid: 0,
        items: [
          { description: "Service", amount: 1200 },
          { description: "VIP 10%", amount: -120 },
        ],
      },
    });
    const view = render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-1"
        {...callbacks}
      />
    );
    await screen.findByText(/Service recipient:/);
    fireEvent.click(screen.getByRole("button", { name: "VIP −10%" }));
    await waitFor(() =>
      expect((screen.getByLabelText("Tender 1 amount") as HTMLInputElement).value).toBe("1080.00")
    );
    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Verify Transaction/i })).toBeTruthy()
    );
    view.rerender(
      <CradleFlowQuickPaymentModal
        data={{
          ...data,
          payableOrders: data.payableOrders.map((order) =>
            order.id === "order-1"
              ? { ...order, totalAmount: 1080, amountPaid: 500, remainingBalance: 580 }
              : order
          ),
        }}
        loading={false}
        requestedOrderId="order-1"
        {...callbacks}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Verify Transaction/i }));
    await waitFor(() =>
      expect(mocks.printReceipt).toHaveBeenCalledWith(
        expect.objectContaining({
          totalPayable: 1080,
          alreadyPaid: 0,
          amountPaid: 1080,
          remainingBalance: 0,
          items: [
            { description: "Service", amount: 1200 },
            { description: "VIP 10%", amount: -120 },
          ],
        })
      )
    );
  });
  it.each(["Senior −20%", "PWD −20%", "VIP −10%"])(
    "keeps %s disabled and normal checkout intact while backend is unavailable",
    (label) => {
      render(
        <CradleFlowQuickPaymentModal
          data={data}
          loading={false}
          requestedOrderId="order-dawn"
          {...callbacks}
        />
      );
      const button = screen.getByRole("button", { name: label });
      fireEvent.click(button);
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect((screen.getByLabelText("Tender 1 amount") as HTMLInputElement).value).toBe("1086.00");
      const record = screen.getByRole("button", { name: "Record Payment" }) as HTMLButtonElement;
      expect(record.disabled).toBe(false);
      expect(mocks.recordOrder).not.toHaveBeenCalled();
      expect(mocks.recordLegacy).not.toHaveBeenCalled();
      expect(mocks.printReceipt).not.toHaveBeenCalled();
      fireEvent.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect(record.disabled).toBe(false);
    }
  );

  it("preserves ordinary partial/split cash math while discount checkout is unavailable", () => {
    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-partial"
        {...callbacks}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Senior −20%" }));
    fireEvent.click(screen.getByRole("button", { name: "PWD −20%" }));
    expect(screen.getByRole("button", { name: "Senior −20%" }).getAttribute("aria-pressed")).toBe(
      "false"
    );
    expect(screen.getByRole("button", { name: "PWD −20%" }).getAttribute("aria-pressed")).toBe(
      "false"
    );
    expect((screen.getByLabelText("Tender 1 amount") as HTMLInputElement).value).toBe("400.00");
    fireEvent.change(screen.getByLabelText("Tender 1 amount"), { target: { value: "250" } });
    fireEvent.click(screen.getByRole("button", { name: "Split +" }));
    expect((screen.getByLabelText("Tender 2 amount") as HTMLInputElement).value).toBe("150.00");
    expect(
      (screen.getByRole("button", { name: "Record Payment" }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("uses authorized VIP loyalty as a suggestion without auto selecting or trusting local eligibility", () => {
    localStorage.setItem(
      "cradlehub_verified_customer_discounts",
      JSON.stringify({ "09171234567": "pwd" })
    );
    const vipData = {
      ...data,
      payableOrders: data.payableOrders.map((order) => ({ ...order, customerLoyaltyTier: "vip" })),
    };
    render(
      <CradleFlowQuickPaymentModal
        data={vipData}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );
    expect(screen.getByText(/VIP loyalty status on file/)).toBeTruthy();
    for (const label of ["Senior −20%", "PWD −20%", "VIP −10%"]) {
      expect(screen.getByRole("button", { name: label }).getAttribute("aria-pressed")).toBe(
        "false"
      );
    }
    expect(localStorage.getItem("cradlehub_verified_customer_discounts")).toContain("pwd");
    localStorage.removeItem("cradlehub_verified_customer_discounts");
  });

  it("opens one payment modal immediately while data is pending", () => {
    render(<CradleFlowQuickPaymentModal data={null} loading {...callbacks} />);
    expect(screen.getByRole("heading", { name: "Record Payment" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Preparing current payable bookings");
    expect(
      (screen.getByRole("button", { name: "Record Payment" }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("displays the approved notice banner for automatic printing", () => {
    render(<CradleFlowQuickPaymentModal data={data} loading={false} {...callbacks} />);
    expect(
      screen.getByText("After you click Record Payment, the receipt will print automatically.")
    ).toBeTruthy();
  });

  it("calculates exact change for cash payments and updates summary", async () => {
    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() =>
      expect((screen.getByLabelText("Tender 1 amount") as HTMLInputElement).value).toBe("1086.00")
    );

    const cashReceivedInput = screen.getByLabelText("Tender 1 cash received");
    expect(cashReceivedInput).toBeTruthy();

    // Cashier enters 1500
    fireEvent.change(cashReceivedInput, { target: { value: "1500" } });

    // Change should be 1500 - 1086 = 414.00
    expect(screen.getByText("₱414.00")).toBeTruthy();
    expect(screen.getByText("Total to record")).toBeTruthy();
    expect(screen.getAllByText("₱1,086.00").length).toBeGreaterThan(0);
  });

  it("validates insufficient cash received and disables Record Payment", async () => {
    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 cash received")).toBeTruthy());

    // Enter less than 1086.00
    fireEvent.change(screen.getByLabelText("Tender 1 cash received"), {
      target: { value: "1000" },
    });

    expect(screen.getByRole("alert").textContent).toContain("Insufficient cash received");
    expect(
      (screen.getByRole("button", { name: "Record Payment" }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("automatically initiates receipt printing following confirmed payment posting", async () => {
    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 cash received")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("Tender 1 cash received"), {
      target: { value: "1500" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));

    const receiptCall = mocks.printReceipt.mock.calls[0]?.[0];
    expect(receiptCall.customerName).toBe("DAWN NAVARRO");
    expect(receiptCall.orderNumber).toBe("ORDER-c5cc08fd");
    expect(receiptCall.amountPaid).toBe(1086);
    expect(receiptCall.totalCashReceived).toBe(1500);
    expect(receiptCall.changeGiven).toBe(414);
    expect(receiptCall.transactionId).toBe("c5cc08fd-9912-4f32-8ea3-289b41dc6801");

    // Success banner should show
    expect(screen.getByText(/Payment of ₱1,086.00 recorded successfully!/i)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Print Again/i }).length).toBeGreaterThan(0);
  });

  it("reprints receipt on Print Again without creating a second payment", async () => {
    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 cash received")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));

    // Click Print Again
    fireEvent.click(screen.getAllByRole("button", { name: /Print Again/i })[0]!);

    expect(mocks.printReceipt).toHaveBeenCalledTimes(2);
    // Server action must strictly NOT be called again
    expect(mocks.recordOrder).toHaveBeenCalledTimes(1);
  });

  it("displays verification warning and suppresses printing when server response lacks a valid transaction ID", async () => {
    mocks.recordOrder.mockResolvedValueOnce({
      ok: true,
      data: {
        success: true,
        transaction_id: "",
        order_id: "ORDER-c5cc08fd",
        branch_id: "branch-main",
        total_paid: 1086,
        total_payable: 1086,
        net_allocated: 1086,
        remaining_balance: 0,
        movements: [{ amount: 1086, payment_method: "cash", account_id: "drawer" }],
      },
    });

    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 amount")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
    expect(callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(mocks.printReceipt).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Payment Verification Required");
    expect(screen.getByRole("alert").textContent).toContain("Check the Cash Flow ledger");
    expect(screen.getByRole("link", { name: "View Ledger" })).toBeTruthy();
  });

  it("handles network timeout / exception by entering unresolved state and enabling ledger verification", async () => {
    mocks.recordOrder.mockRejectedValueOnce(new Error("Network timeout: gateway closed"));

    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 amount")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    // Should enter unresolved state
    await waitFor(() => {
      expect(screen.getByText(/Payment Status Unresolved/i)).toBeTruthy();
      expect(screen.getByRole("button", { name: /Verify Transaction Status/i })).toBeTruthy();
    });

    // Submit button must be disabled / showing unresolved
    expect(
      (screen.getByRole("button", { name: "Payment Unresolved" }) as HTMLButtonElement).disabled
    ).toBe(true);

    // Now cashier clicks "Verify Transaction Status"
    mocks.verifyPayment.mockResolvedValueOnce({
      ok: true,
      status: "committed",
      transaction: {
        id: "c5cc08fd-9912-4f32-8ea3-289b41dc6801",
        branchId: "branch-main",
        transactionType: "customer_payment",
        status: "posted",
        businessDate: "2026-10-26",
        occurredAt: "2026-10-26T10:00:00Z",
        sourceType: "booking_order",
        sourceId: "order-dawn",
        externalReference: null,
        notes: null,
        movements: [
          {
            id: "mov-1",
            financialAccountId: "drawer",
            amount: 1086,
            paymentMethod: "cash",
            externalReference: null,
          },
        ],
      },
    });

    fireEvent.click(screen.getByRole("button", { name: /Verify Transaction Status/i }));

    await waitFor(() => expect(mocks.verifyPayment).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Payment of ₱1,086.00 recorded successfully!/i)).toBeTruthy();
  });

  it("calculates accurate Previously Paid math on partial payments (₱600 previously paid, ₱400 paid now)", async () => {
    mocks.recordOrder.mockResolvedValueOnce({
      ok: true,
      data: {
        success: true,
        transaction_id: "c5cc08fd-9912-4f32-8ea3-289b41dc6802",
        order_id: "order-partial",
        branch_id: "branch-main",
        total_paid: 400,
        total_payable: 1000,
        net_allocated: 1000, // Now 1000 cumulative allocated
        remaining_balance: 0,
        movements: [{ amount: 400, payment_method: "cash", account_id: "drawer" }],
      },
    });

    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-partial"
        {...callbacks}
      />
    );

    // Order total 1000, already paid 600 -> default tender amount is 400
    await waitFor(() =>
      expect((screen.getByLabelText("Tender 1 amount") as HTMLInputElement).value).toBe("400.00")
    );

    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));
    const receiptData = mocks.printReceipt.mock.calls[0]?.[0];
    expect(receiptData.totalPayable).toBe(1000);
    expect(receiptData.alreadyPaid).toBe(600); // 1000 net_allocated - 400 paid now = 600
    expect(receiptData.amountPaid).toBe(400);
    expect(receiptData.remainingBalance).toBe(0);
  });

  it("handles idempotent replay safely with replay indicators", async () => {
    mocks.recordOrder.mockResolvedValueOnce({
      ok: true,
      data: {
        success: true,
        transaction_id: "c5cc08fd-9912-4f32-8ea3-289b41dc6803",
        order_id: "ORDER-c5cc08fd",
        branch_id: "branch-main",
        total_paid: 1086,
        total_payable: 1086,
        net_allocated: 1086,
        remaining_balance: 0,
        is_idempotent_replay: true,
        movements: [{ amount: 1086, payment_method: "cash", account_id: "drawer" }],
      },
    });

    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 amount")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));
    const receiptData = mocks.printReceipt.mock.calls[0]?.[0];
    expect(receiptData.isIdempotentReplay).toBe(true);

    expect(screen.getByText("REPLAY")).toBeTruthy();
    expect(screen.getByText(/Idempotent Replay/i)).toBeTruthy();
  });

  it("records payment via GCash with manually entered reference", async () => {
    mocks.recordOrder.mockResolvedValueOnce({
      ok: true,
      data: {
        success: true,
        transaction_id: "c5cc08fd-9912-4f32-8ea3-289b41dc6804",
        order_id: "ORDER-c5cc08fd",
        branch_id: "branch-main",
        total_paid: 1086,
        total_payable: 1086,
        net_allocated: 1086,
        remaining_balance: 0,
        movements: [
          {
            amount: 1086,
            payment_method: "gcash",
            account_id: "gcash",
            external_reference: "GCASH-REF-9988",
          },
        ],
      },
    });

    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 amount")).toBeTruthy());

    // Switch tender 1 to GCash
    fireEvent.change(screen.getByLabelText("Tender 1 method"), { target: { value: "gcash" } });

    // Enter reference
    const refInput = screen.getByLabelText("Tender 1 reference");
    fireEvent.change(refInput, { target: { value: "GCASH-REF-9988" } });

    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
    const submittedPayload = mocks.recordOrder.mock.calls[0]?.[0];
    expect(submittedPayload.payments).toEqual([
      {
        financialAccountId: "gcash",
        paymentMethod: "gcash",
        amount: 1086,
        externalReference: "GCASH-REF-9988",
      },
    ]);

    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));
  });

  it("records payment via Maya with manually entered reference", async () => {
    mocks.recordOrder.mockResolvedValueOnce({
      ok: true,
      data: {
        success: true,
        transaction_id: "c5cc08fd-9912-4f32-8ea3-289b41dc6805",
        order_id: "ORDER-c5cc08fd",
        branch_id: "branch-main",
        total_paid: 1086,
        total_payable: 1086,
        net_allocated: 1086,
        remaining_balance: 0,
        movements: [
          {
            amount: 1086,
            payment_method: "maya",
            account_id: "maya",
            external_reference: "MAYA-REF-5544",
          },
        ],
      },
    });

    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 amount")).toBeTruthy());

    // Switch tender 1 to Maya
    fireEvent.change(screen.getByLabelText("Tender 1 method"), { target: { value: "maya" } });

    // Enter reference
    const refInput = screen.getByLabelText("Tender 1 reference");
    fireEvent.change(refInput, { target: { value: "MAYA-REF-5544" } });

    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
    const submittedPayload = mocks.recordOrder.mock.calls[0]?.[0];
    expect(submittedPayload.payments).toEqual([
      {
        financialAccountId: "maya",
        paymentMethod: "maya",
        amount: 1086,
        externalReference: "MAYA-REF-5544",
      },
    ]);

    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));
  });

  it("records payment via Card with card terminal reference", async () => {
    mocks.recordOrder.mockResolvedValueOnce({
      ok: true,
      data: {
        success: true,
        transaction_id: "c5cc08fd-9912-4f32-8ea3-289b41dc6806",
        order_id: "ORDER-c5cc08fd",
        branch_id: "branch-main",
        total_paid: 1086,
        total_payable: 1086,
        net_allocated: 1086,
        remaining_balance: 0,
        movements: [
          {
            amount: 1086,
            payment_method: "card",
            account_id: "card",
            external_reference: "AUTH-8822",
          },
        ],
      },
    });

    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 amount")).toBeTruthy());

    // Switch tender 1 to Card
    fireEvent.change(screen.getByLabelText("Tender 1 method"), { target: { value: "card" } });

    // Enter terminal authorization code
    const refInput = screen.getByLabelText("Tender 1 reference");
    fireEvent.change(refInput, { target: { value: "AUTH-8822" } });

    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
    const submittedPayload = mocks.recordOrder.mock.calls[0]?.[0];
    expect(submittedPayload.payments).toEqual([
      {
        financialAccountId: "card",
        paymentMethod: "card",
        amount: 1086,
        externalReference: "AUTH-8822",
      },
    ]);

    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));
  });

  it("records payment via Bank Transfer with bank reference", async () => {
    mocks.recordOrder.mockResolvedValueOnce({
      ok: true,
      data: {
        success: true,
        transaction_id: "c5cc08fd-9912-4f32-8ea3-289b41dc6807",
        order_id: "ORDER-c5cc08fd",
        branch_id: "branch-main",
        total_paid: 1086,
        total_payable: 1086,
        net_allocated: 1086,
        remaining_balance: 0,
        movements: [
          {
            amount: 1086,
            payment_method: "bank_transfer",
            account_id: "bank",
            external_reference: "BDO-DEP-1122",
          },
        ],
      },
    });

    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 amount")).toBeTruthy());

    // Switch tender 1 to Bank Transfer
    fireEvent.change(screen.getByLabelText("Tender 1 method"), {
      target: { value: "bank_transfer" },
    });

    // Enter bank reference
    const refInput = screen.getByLabelText("Tender 1 reference");
    fireEvent.change(refInput, { target: { value: "BDO-DEP-1122" } });

    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
    const submittedPayload = mocks.recordOrder.mock.calls[0]?.[0];
    expect(submittedPayload.payments).toEqual([
      {
        financialAccountId: "bank",
        paymentMethod: "bank_transfer",
        amount: 1086,
        externalReference: "BDO-DEP-1122",
      },
    ]);

    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));
  });

  it("records a split-tender payment combining Cash and GCash", async () => {
    mocks.recordOrder.mockResolvedValueOnce({
      ok: true,
      data: {
        success: true,
        transaction_id: "c5cc08fd-9912-4f32-8ea3-289b41dc6808",
        order_id: "ORDER-c5cc08fd",
        branch_id: "branch-main",
        total_paid: 1086,
        total_payable: 1086,
        net_allocated: 1086,
        remaining_balance: 0,
        movements: [
          { amount: 500, payment_method: "cash", account_id: "drawer" },
          {
            amount: 586,
            payment_method: "gcash",
            account_id: "gcash",
            external_reference: "GCASH-SPLIT-1",
          },
        ],
      },
    });

    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 amount")).toBeTruthy());

    // Tender 1: Cash ₱500
    fireEvent.change(screen.getByLabelText("Tender 1 amount"), { target: { value: "500" } });

    // Add another tender
    fireEvent.click(screen.getByRole("button", { name: /Add another payment method/i }));

    await waitFor(() => expect(screen.getByLabelText("Tender 2 method")).toBeTruthy());

    // Set Tender 2 to GCash, amount ₱586, with reference
    fireEvent.change(screen.getByLabelText("Tender 2 method"), { target: { value: "gcash" } });
    fireEvent.change(screen.getByLabelText("Tender 2 amount"), { target: { value: "586" } });
    fireEvent.change(screen.getByLabelText("Tender 2 reference"), {
      target: { value: "GCASH-SPLIT-1" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
    const submittedPayload = mocks.recordOrder.mock.calls[0]?.[0];
    expect(submittedPayload.payments).toEqual([
      {
        financialAccountId: "drawer",
        paymentMethod: "cash",
        amount: 500,
        externalReference: null,
      },
      {
        financialAccountId: "gcash",
        paymentMethod: "gcash",
        amount: 586,
        externalReference: "GCASH-SPLIT-1",
      },
    ]);

    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));
  });

  it("produces an honest, actionable error and blocks payment when a selected method lacks a configured account", async () => {
    // Context with only a Cash Drawer (no GCash, Maya, Card, or Bank accounts)
    const cashOnlyData: FinancialEntryContext = {
      ...data,
      accounts: [
        {
          id: "drawer",
          name: "Drawer",
          branchId: "branch-main",
          accountType: "cash_drawer",
          identifierMask: "***",
        },
      ],
    };

    render(
      <CradleFlowQuickPaymentModal
        data={cashOnlyData}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 amount")).toBeTruthy());

    // Switch tender 1 to GCash (which has no account configured)
    fireEvent.change(screen.getByLabelText("Tender 1 method"), { target: { value: "gcash" } });

    // Expect actionable error message
    expect(screen.getByRole("alert").textContent).toContain("No compatible account");

    // Submit button must be disabled
    expect(
      (screen.getByRole("button", { name: "Record Payment" }) as HTMLButtonElement).disabled
    ).toBe(true);

    // Clicking does not call server
    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));
    expect(mocks.recordOrder).not.toHaveBeenCalled();
  });

  it("does not render any download or save as PDF buttons in normal checkout", async () => {
    render(<CradleFlowQuickPaymentModal data={data} loading={false} {...callbacks} />);
    expect(screen.queryByText(/download/i)).toBeNull();
    expect(screen.queryByText(/save as pdf/i)).toBeNull();
    expect(screen.queryByText(/export pdf/i)).toBeNull();
  });

  it("keeps confirmed payment visible after print dispatch so the cashier can reprint", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(
        <CradleFlowQuickPaymentModal
          data={data}
          loading={false}
          requestedOrderId="order-dawn"
          {...callbacks}
        />
      );

      await waitFor(() => expect(screen.getByLabelText("Tender 1 cash received")).toBeTruthy());
      fireEvent.change(screen.getByLabelText("Tender 1 cash received"), {
        target: { value: "1500" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

      await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));

      expect(callbacks.onClose).not.toHaveBeenCalled();

      // Advance timers by 1300ms
      vi.advanceTimersByTime(1300);

      expect(callbacks.onClose).not.toHaveBeenCalled();
      expect(screen.getByText(/Payment confirmed\. If printing was canceled/i)).toBeTruthy();
      expect(screen.getAllByRole("button", { name: /Print Again/i }).length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("deduplicates automatic printing per transaction ID across re-renders", async () => {
    const { rerender } = render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 cash received")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Tender 1 cash received"), {
      target: { value: "1500" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));

    // Force re-render with new data reference
    rerender(
      <CradleFlowQuickPaymentModal
        data={{ ...data }}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    // printReceipt should still only have been called once
    expect(mocks.printReceipt).toHaveBeenCalledTimes(1);
  });

  it("keeps payment confirmed and modal open when print dialog fails, showing Print Again", async () => {
    mocks.printReceipt.mockReturnValue(false);

    render(
      <CradleFlowQuickPaymentModal
        data={data}
        loading={false}
        requestedOrderId="order-dawn"
        {...callbacks}
      />
    );

    await waitFor(() => expect(screen.getByLabelText("Tender 1 cash received")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Tender 1 cash received"), {
      target: { value: "1500" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));

    // Notice text that print was blocked
    expect(screen.getByText(/Payment recorded, but the receipt print dialog could not be opened/i)).toBeTruthy();

    // Modal is NOT closed
    expect(callbacks.onClose).not.toHaveBeenCalled();

    // User can manually click Print Again
    const printAgainButtons = screen.getAllByRole("button", { name: /Print Again/i });
    expect(printAgainButtons.length).toBeGreaterThan(0);

    mocks.printReceipt.mockReturnValue(true);
    fireEvent.click(printAgainButtons[0]!);
    expect(mocks.printReceipt).toHaveBeenCalledTimes(2);
  });

  it("does not report failed dispatch as successful or auto-close on a second automatic confirmation attempt", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.printReceipt.mockReturnValue(false);

      const { rerender } = render(
        <CradleFlowQuickPaymentModal
          data={data}
          loading={false}
          requestedOrderId="order-dawn"
          {...callbacks}
        />
      );

      await waitFor(() => expect(screen.getByLabelText("Tender 1 cash received")).toBeTruthy());
      fireEvent.change(screen.getByLabelText("Tender 1 cash received"), {
        target: { value: "1500" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

      await waitFor(() => expect(mocks.recordOrder).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(mocks.printReceipt).toHaveBeenCalledTimes(1));

      // First attempt failed: warning displayed and modal kept open
      expect(screen.getByText(/Payment recorded, but the receipt print dialog could not be opened/i)).toBeTruthy();
      expect(callbacks.onClose).not.toHaveBeenCalled();

      // Second automatic confirmation attempt / re-render for the same transaction
      rerender(
        <CradleFlowQuickPaymentModal
          data={{ ...data }}
          loading={false}
          requestedOrderId="order-dawn"
          {...callbacks}
        />
      );

      // Verify print was NOT called again (suppresses duplicate automatic attempts)
      expect(mocks.printReceipt).toHaveBeenCalledTimes(1);

      // Verify failure warning is STILL displayed and NOT cleared
      expect(screen.getByText(/Payment recorded, but the receipt print dialog could not be opened/i)).toBeTruthy();

      // Advance timers by 2000ms: modal must NOT auto-close
      vi.advanceTimersByTime(2000);
      expect(callbacks.onClose).not.toHaveBeenCalled();

      // Cashier can still manually click Print Again to recover
      mocks.printReceipt.mockReturnValue(true);
      const printAgainButtons = screen.getAllByRole("button", { name: /Print Again/i });
      fireEvent.click(printAgainButtons[0]!);
      expect(mocks.printReceipt).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(/Payment recorded, but the receipt print dialog could not be opened/i)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
