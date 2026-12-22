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
  RECEIPT_PRINTING_ENABLED: false,
  printThermalReceipt: mocks.printReceipt,
}));

import { CradleFlowQuickPaymentModal } from "@/components/features/crm/today/cradle-flow-quick-payment-modal";
import { BoutiqueCartProvider, useBoutiqueCart } from "@/components/public/boutique-cart-context";

const entryContext: FinancialEntryContext = {
  branchId: "11111111-1111-4111-8111-111111111111",
  businessDate: "2026-12-04",
  accounts: [
    {
      id: "acc-gcash",
      name: "GCash Counter",
      branchId: "11111111-1111-4111-8111-111111111111",
      accountType: "gcash",
      identifierMask: "0917-***-0001",
    },
    {
      id: "acc-cash",
      name: "Front Desk Drawer",
      branchId: "11111111-1111-4111-8111-111111111111",
      accountType: "cash_drawer",
      identifierMask: "Drawer #1",
    },
  ],
  expenseCategories: [],
  staffOptions: [],
  cashSessions: { activeSessions: [], availableDrawers: [] },
  payableOrders: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      sourceKind: "booking_order",
      orderNumber: "ORDER-2222",
      customerName: "Clarisse Mendoza",
      customerPhone: "0917 555 0199",
      serviceDescription: "Hilot Signature",
      totalAmount: 1200,
      amountPaid: 0,
      remainingBalance: 1200,
      bookingDate: "2026-12-04",
      bookingStatus: "Active",
      paymentStatus: "unpaid",
      paymentEligible: true,
      readyForCheckout: true,
      payableItems: [{ id: "svc-1", description: "Hilot Signature", amount: 1200, itemType: "service" }],
    },
  ],
};

function TestCartTrigger() {
  const { addItem } = useBoutiqueCart();
  return (
    <button
      type="button"
      onClick={() =>
        addItem({
          productId: "ginger-oil",
          name: "Ginger Oil",
          subtitle: "Warming Botanical Relief",
          price: 300,
          image: "/images/boutique/ginger-oil.webp",
          quantity: 2,
        })
      }
    >
      Seed Bag
    </button>
  );
}

describe("Boutique checkout & storefront pickup integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (typeof HTMLDialogElement !== "undefined") {
      HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute("open", "");
      };
      HTMLDialogElement.prototype.close = function () {
        this.removeAttribute("open");
      };
    }
    mocks.loadBoutiqueCatalog.mockResolvedValue({
      ok: true,
      items: [
        { sku: "ginger-oil", name: "Ginger Oil", category: "Oils", retailPrice: 300, availableQty: 4, isAvailable: true },
        { sku: "linen-spray", name: "Linen Spray", category: "Sprays", retailPrice: 250, availableQty: 2, isAvailable: true },
      ],
    });
    mocks.lookupPickupOrders.mockResolvedValue({
      ok: true,
      orders: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          orderNumber: "CRD-BTQ-20261204-UNPAID",
          branchId: "11111111-1111-4111-8111-111111111111",
          source: "public_web",
          customerName: "Clarisse Mendoza",
          customerPhone: "0917 555 0199",
          status: "pending_pickup",
          paymentStatus: "unpaid",
          totalAmount: 250,
          reservedUntil: null,
          createdAt: "2026-12-04T10:00:00Z",
          items: [{ sku: "linen-spray", productName: "Linen Spray", skuType: "retail", quantity: 1, unitPrice: 250, lineTotal: 250 }],
        },
        {
          id: "44444444-4444-4444-8444-444444444444",
          orderNumber: "CRD-BTQ-20261204-PAID99",
          branchId: "11111111-1111-4111-8111-111111111111",
          source: "public_web",
          customerName: "Clarisse Mendoza",
          customerPhone: "0917 555 0199",
          status: "completed",
          paymentStatus: "paid",
          totalAmount: 300,
          reservedUntil: null,
          createdAt: "2026-12-04T09:00:00Z",
          items: [{ sku: "ginger-oil", productName: "Ginger Oil", skuType: "retail", quantity: 1, unitPrice: 300, lineTotal: 300 }],
        },
      ],
    });
    mocks.recordOrderWithBoutique.mockResolvedValue({
      ok: true,
      data: {
        success: true,
        isIdempotentReplay: false,
        transactionId: "77777777-7777-4777-8777-777777777777",
        orderId: "22222222-2222-4222-8222-222222222222",
        branchId: "11111111-1111-4111-8111-111111111111",
        businessDate: "2026-12-04",
        totalPaid: 1750,
        totalPayable: 1750,
        netAllocated: 1750,
        remainingBalance: 0,
        paymentState: "paid",
        movements: [
          {
            id: "mov-1",
            financialAccountId: "acc-cash",
            amount: 1750,
            paymentMethod: "cash",
            externalReference: null,
          },
        ],
        allocations: [],
        payableItems: [
          { id: "svc-1", description: "Hilot Signature", amount: 1200, chargeType: "service" },
          { id: "ret-1", description: "Ginger Oil × 1", amount: 300, chargeType: "retail_product" },
          { id: "ret-2", description: "Linen Spray × 1 (CRD-BTQ-20261204-UNPAID)", amount: 250, chargeType: "retail_product" },
        ],
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("supports adding Boutique products, attaching an unpaid online order, blocking already-paid online orders, and atomic combined checkout", async () => {
    const onSuccess = vi.fn();

    render(
      <CradleFlowQuickPaymentModal
        data={entryContext}
        loading={false}
        requestedOrderId="22222222-2222-4222-8222-222222222222"
        onClose={vi.fn()}
        onRetry={vi.fn()}
        onSuccess={onSuccess}
        onLegacyCheckout={vi.fn()}
      />
    );

    // Wait for catalog load & open Boutique drawer
    await waitFor(() => expect(mocks.loadBoutiqueCatalog).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /\+ Add Products \/ Online Order/i }));

    // Add 1 Ginger Oil (₱300)
    fireEvent.click(screen.getByRole("button", { name: "Increase Ginger Oil quantity" }));

    // Search online pickup orders
    fireEvent.click(screen.getByRole("button", { name: "Find Order" }));
    await waitFor(() => expect(screen.getByText("CRD-BTQ-20261204-UNPAID")).toBeTruthy());

    // Already-paid online order cannot be attached (blocks double-charging)
    const alreadyPaidBtn = screen.getByRole("button", { name: "Already Paid" }) as HTMLButtonElement;
    expect(alreadyPaidBtn.disabled).toBe(true);

    // Attach the eligible unpaid online order (+₱250)
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));

    // Combined summary separates Services (₱1,200) and Boutique products (₱550) => ₱1,750
    expect(screen.getByText("Services subtotal")).toBeTruthy();
    expect(screen.getByText("Boutique products")).toBeTruthy();
    expect(screen.getAllByText(/1,750\.00/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));

    await waitFor(() => expect(mocks.recordOrderWithBoutique).toHaveBeenCalledTimes(1));
    expect(mocks.recordOrder).not.toHaveBeenCalled();
    expect(mocks.recordOrderWithBoutique).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: "22222222-2222-4222-8222-222222222222",
        retailItems: [{ sku: "ginger-oil", quantity: 1 }],
        attachedBoutiqueOrderId: "33333333-3333-4333-8333-333333333333",
        payments: [
          expect.objectContaining({
            amount: 1750,
            paymentMethod: "cash",
          }),
        ],
      })
    );
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("submits persistent storefront pickup orders via /api/public/boutique-orders when real branch UUIDs are provided", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        order: {
          id: "55555555-5555-4555-8555-555555555555",
          orderNumber: "CRD-BTQ-20261204-STORE9",
          branchId: "11111111-1111-4111-8111-111111111111",
          branchName: "Main Spa · Lacson",
          totalAmount: 600,
          reservedUntil: null,
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <BoutiqueCartProvider
        branches={[{ id: "11111111-1111-4111-8111-111111111111", name: "Main Spa · Lacson" }]}
      >
        <TestCartTrigger />
      </BoutiqueCartProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Seed Bag" }));
    fireEvent.click(screen.getByRole("button", { name: /Request In-Spa Pickup/i }));
    fireEvent.change(screen.getByPlaceholderText("Full name for pickup tag"), {
      target: { value: "Clarisse Mendoza" },
    });
    fireEvent.change(screen.getByPlaceholderText("09XX XXX XXXX"), {
      target: { value: "0917 555 0199" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm In-Spa Pickup Order" }));

    await waitFor(() =>
      expect(screen.getByText(/Pickup Order Confirmed · CRD-BTQ-20261204-STORE9/)).toBeTruthy()
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/public/boutique-orders",
      expect.objectContaining({ method: "POST" })
    );
  });
});
